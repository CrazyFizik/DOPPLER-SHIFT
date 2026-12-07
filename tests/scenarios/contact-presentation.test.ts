import { expect, test } from 'vitest';
import { bearingColor, CONTACT_COLORS, drawTracks, SOURCE_COLORS } from '../../src/render/tracks';
import { RWR_COLORS } from '../../src/render/receiverWarning';
import { MISSION_COLOR } from '../../src/render/missionMarks';
import { shipView, type TrackView } from '../../src/sim/ship/view';
import { contactRows } from '../../src/ui/hud';
import { duel } from '../fixtures/sensors';
import { eShipTypeCode, eSide, eRelation, eFleetClass } from '../../src/sim/ship/enums';
import { eTrackSource, eTrackStatus } from '../../src/sim/sensors/enums';



test.each([
  [eSide.Neutral, '#d8dadd'], [eSide.Red, '#ff766d'], [eSide.Blue, '#78b5ff'], [undefined, '#83a48b'],
] as const)('the %s contact uses one affiliation colour on both instruments while Vr keeps its sign', (side, color) => {
  const view = shipView(duel().player, null);
  const camera = { center: { x: 0, y: 0 }, kmPerPx: 1, widthPx: 100, heightPx: 100, followOffset: null };
  for (const [radial, signed] of [[-0.75, '−0.75'], [0.75, '+0.75']] as const) {
    const track: TrackView = { number: 1, pos: { x: 10, y: 5 }, vel: { x: 0, y: 0 }, radial, sources: [eTrackSource.Radar],
      status: eTrackStatus.Confirmed, errAlong: 0, errCross: 0, bearing: 0, origin: { x: 0, y: 0 }, age: 0,
      uncertainty: 0, mature: false, iff: side ? { side, name: 'Relay Tender', fleetClass: eFleetClass.Corvette, prefix: eShipTypeCode.FS, pennant: 'F31' } : null };
    const observed = { ...view, tracks: [track] };
    const strokes: string[] = [];
    const ctx = { strokeStyle: '', save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, rect() {},
      arc() {}, closePath() {}, setLineDash() {}, fillText() {}, stroke() { strokes.push(this.strokeStyle); } };
    drawTracks(ctx as unknown as CanvasRenderingContext2D, camera, observed);
    expect(strokes).toEqual([color, color]);
    const [row] = contactRows(observed);
    expect(row.color).toBe(color);
    expect(row.cells[3]).toBe(signed);
  }
});

test('LOST contacts draw neither a bearing nor a selected-contact overlay', () => {
  const view = shipView(duel().player, null);
  const camera = { center: { x: 0, y: 0 }, kmPerPx: 10, widthPx: 800, heightPx: 600, followOffset: null };
  const track: TrackView = {
    number: 1, pos: null, vel: { x: 0, y: 0 }, radial: 0, sources: [eTrackSource.Infrared],
    status: eTrackStatus.Lost, errAlong: 0, errCross: 0.01, bearing: 0, origin: { x: 0, y: 0 },
    age: 100, uncertainty: 0, mature: false, glow: 0.098,
  };
  let strokes = 0;
  const ctx: Partial<CanvasRenderingContext2D> = {
    save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {},
    fill() {}, setLineDash() {}, fillText() {}, stroke() { strokes++; },
    measureText() { throw new Error('A lost contact must not draw a label'); },
  };
  for (const pos of [null, { x: 100, y: 0 }]) {
    drawTracks(ctx as CanvasRenderingContext2D, camera, { ...view, tracks: [{ ...track, pos }] });
    drawTracks(ctx as CanvasRenderingContext2D, camera, { ...view, tracks: [{ ...track, pos }] }, { kind: 'track', number: 1 });
  }
  expect(strokes).toBe(0);
});

test('a bearing takes the colour of the sensor that gives it, never an affiliation, RWR or task colour', () => {
  expect(bearingColor({ sources: [eTrackSource.Infrared] }, eRelation.Hostile)).toBe(SOURCE_COLORS.I);
  expect(bearingColor({ sources: [eTrackSource.Infrared, eTrackSource.Esm] }, eRelation.Hostile)).toBe(SOURCE_COLORS.E);
  expect(bearingColor({ sources: [eTrackSource.Radar, eTrackSource.Infrared] }, eRelation.Hostile)).toBe(SOURCE_COLORS.I);
  // Radar and passive radar draw no line of their own: the affiliation colour stands in.
  expect(bearingColor({ sources: [eTrackSource.Radar] }, eRelation.Hostile)).toBe(CONTACT_COLORS.hostile);
  const taken = new Set<string>([...Object.values(CONTACT_COLORS), ...Object.values(RWR_COLORS), MISSION_COLOR]);
  for (const colour of Object.values(SOURCE_COLORS)) expect(taken.has(colour)).toBe(false);
  expect(new Set(Object.values(SOURCE_COLORS)).size).toBe(2);
});
