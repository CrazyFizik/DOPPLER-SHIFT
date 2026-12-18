import { expect, test } from 'vitest';
import { bearingColor, CONTACT_COLORS, drawTracks, SOURCE_COLORS, SYMBOLS } from '../../src/render/tracks';
import { RWR_COLORS } from '../../src/render/receiverWarning';
import { MISSION_COLOR } from '../../src/render/missionMarks';
import { shipView, type TrackView } from '../../src/sim/ship/view';
import { contactRows } from '../../src/ui/hud';
import { duel } from '../fixtures/sensors';
import { SENSOR_TUNING } from '../../src/sim/sensors/tuning';
import { eShipTypeCode, eSide, eRelation, eShipType, eStandardIdentity } from '../../src/sim/ship/enums';
import { eAssessment, eCategory, eTrackMode, eTrackSource, eTrackStatus } from '../../src/sim/sensors/enums';



test.each([
  [eSide.Neutral, '#ffffff'], [eSide.Red, '#ff766d'], [eSide.Blue, '#78b5ff'], [undefined, '#a0a0a0'],
] as const)('the %s contact uses one affiliation colour on both instruments while Vr keeps its sign', (side, color) => {
  const view = shipView(duel().player, null);
  const camera = { center: { x: 0, y: 0 }, kmPerPx: 1, widthPx: 100, heightPx: 100, followOffset: null };
  for (const [radial, signed] of [[-0.75, '−0.75'], [0.75, '+0.75']] as const) {
    const track: TrackView = { number: 1, pos: { x: 10, y: 5 }, vel: { x: 0, y: 0 }, radial, radialSigma: 0.002, sources: [eTrackSource.Radar],
      status: eTrackStatus.Confirmed, errAlong: 0, errCross: 0, bearing: 0, origin: { x: 0, y: 0 }, age: 0,
      uncertainty: 0, mature: false, iff: side ? { side, name: 'Relay Tender', shipType: eShipType.Corvette, prefix: eShipTypeCode.FS, pennant: 'F31' } : null };
    const observed = { ...view, tracks: [track] };
    const strokes: string[] = [];
    const ctx = { strokeStyle: '', save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, rect() {},
      arc() {}, closePath() {}, setLineDash() {}, fillText() {}, stroke() { strokes.push(this.strokeStyle); } };
    drawTracks(ctx as unknown as CanvasRenderingContext2D, camera, observed);
    expect(strokes).toEqual([color]);
    const [row] = contactRows(observed);
    expect(row.color).toBe(color);
    expect(row.cells[3]).toBe(signed);
  }
});

function symbolInk(observed: Partial<TrackView>, selected = false)
{
  const view = shipView(duel().player, null);
  const camera = { center: { x: 0, y: 0 }, kmPerPx: 1, widthPx: 400, heightPx: 200, followOffset: null };
  const track: TrackView = {
    number: 21, pos: { x: 20, y: 5 }, vel: { x: 0, y: 0 }, radial: 0, sources: [eTrackSource.Radar],
    status: eTrackStatus.Confirmed, mode: eTrackMode.Tracking, errAlong: 0, errCross: 0, bearing: 0,
    origin: { x: 0, y: 0 }, age: 0, uncertainty: 0, mature: false, category: eCategory.Vessel, ...observed,
  };
  const lines: { color: string; alpha: number; broken: boolean }[] = [];
  const labels: { color: string; alpha: number }[] = [];
  let broken = false;
  const ctx = {
    strokeStyle: '', fillStyle: '', globalAlpha: 1, save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {},
    rect() {}, arc() {}, closePath() {}, setLineDash(dash: number[]) { broken = dash.length > 0; },
    stroke() { lines.push({ color: this.strokeStyle, alpha: this.globalAlpha, broken }); },
    fillText() { labels.push({ color: this.fillStyle, alpha: this.globalAlpha }); },
  };
  drawTracks(ctx as unknown as CanvasRenderingContext2D, camera, { ...view, tracks: [track] },
    selected ? { kind: 'track', number: 21 } : null, { echoes: false, vectors: false });
  return { lines, label: labels[0] };
}

test.each([
  [eSide.Red, eStandardIdentity.Suspect, eStandardIdentity.Hostile, '#ff766d'],
  [eSide.Blue, eStandardIdentity.AssumedFriend, eStandardIdentity.Friend, '#78b5ff'],
  [eSide.Neutral, eStandardIdentity.Unknown, eStandardIdentity.Neutral, '#ffffff'],
] as const)('the %s estimate keeps the same solid outline, caption and brackets as a firm IFF', (idSide, estimate, firm, color) =>
{
  for (const [identity, sure] of [[estimate, false], [firm, true]] as const)
  {
    const { lines, label } = symbolInk({ identity, idSide, sideSure: sure }, true);
    expect(label).toEqual({ color, alpha: 1 });
    expect(lines.at(-5)).toEqual({ color, alpha: 1, broken: false });
    for (const corner of lines.slice(-4)) expect(corner).toMatchObject({ color, broken: false });
  }
});

test('only a live tracked vessel with an IFF assessment gets full intensity', () =>
{
  const known = { identity: eStandardIdentity.AssumedFriend };
  const full = symbolInk(known).lines.at(-1)!.alpha;
  expect(full).toBe(1);
  for (const other of [
    {}, { ...known, mode: eTrackMode.Acquiring }, { ...known, category: eCategory.Ordnance },
    { ...known, category: eCategory.Decoy }, { ...known, category: undefined }, { ...known, assessment: eAssessment.Mia },
  ])
  {
    const { lines, label } = symbolInk(other);
    expect(lines.at(-1)!.alpha).toBeLessThan(full);
    expect(label.alpha).toBeLessThan(full);
  }
});

test('live outlines cover the chart in ACQ then TRK order while the selected label wins a collision', () => {
  const view = shipView(duel().player, null);
  const camera = { center: { x: 0, y: 0 }, kmPerPx: 1, widthPx: 800, heightPx: 600, followOffset: null };
  const trk: TrackView = {
    number: 1, pos: { x: 10, y: 5 }, vel: { x: 0, y: 0 }, radial: 0, sources: [eTrackSource.Radar],
    status: eTrackStatus.Confirmed, mode: eTrackMode.Tracking, errAlong: 0, errCross: 0, bearing: 0,
    origin: { x: 0, y: 0 }, age: 0, uncertainty: 0, mature: false,
  };
  const acq = { ...trk, number: 2, mode: eTrackMode.Acquiring, pos: { x: 11, y: 5 } };
  const passive = { ...trk, number: 3, mode: eTrackMode.Passive, pos: { x: 12, y: 5 } };
  const offscreen = { ...trk, number: 4, pos: { x: 1e6, y: 0 } };
  const plots = [{ pos: trk.pos!, age: 0 }, { pos: offscreen.pos, age: 0 }];
  for (const tracks of [[trk, acq, passive, offscreen], [passive, offscreen, acq, trk]]) {
    for (const selected of [null, { kind: 'track' as const, number: 2 }]) {
      const paints: { x: number; width: number; alpha: number }[] = [];
      const labels: string[] = [], echoes: number[] = [];
      let x = 0;
      const ctx = {
        lineWidth: 1, globalAlpha: 1, save() {}, restore() {}, setLineDash() {}, moveTo() {}, lineTo() {},
        beginPath() { x = 0; }, rect(left: number) { x = left; },
        createRadialGradient() { return { addColorStop() {} }; }, translate() {},
        fillRect() { echoes.push(this.globalAlpha); },
        fillText(text: string) { labels.push(text); },
        stroke() { if (x) paints.push({ x, width: this.lineWidth, alpha: this.globalAlpha }); },
      };
      drawTracks(ctx as unknown as CanvasRenderingContext2D, camera, { ...view, plots, tracks }, selected,
        { echoes: true, vectors: false }, () => {
          expect(echoes).toHaveLength(2);
          expect(echoes[0]).toBeLessThan(echoes[1]);
          expect(echoes[1]).toBeLessThan(0.55);
          expect(paints.map(p => p.x)).toEqual([403]);
        });
      expect(labels).toEqual([selected ? 'T02' : 'T01']);
      expect(paints.map(p => p.x)).toEqual([403, 402, 401.5]);
      for (const stroke of paints.slice(1)) {
        expect(Number.isInteger(stroke.x - stroke.width / 2)).toBe(true);
        expect(stroke.alpha).toBeLessThan(1);
      }
      expect(paints[1].alpha).toBeGreaterThan(paints[0].alpha);
      expect(paints[2].alpha).toBeGreaterThan(paints[1].alpha);
      expect(paints[2].width).toBeGreaterThan(paints[1].width);
    }
  }
});

test('RAW keeps isolated echoes legible and limits the combined glow of a dense trail', () =>
{
  const view = shipView(duel().player, null);
  function Paint(ages: number[], center = 0)
  {
    const camera = { center: { x: center, y: 0 }, kmPerPx: 1, widthPx: 400, heightPx: 200, followOffset: null };
    const plots = ages.map(age => ({ pos: { x: 3, y: 1 }, age }));
    let opacity = 0;
    const ctx = {
      save() {}, restore() {}, translate() {}, globalAlpha: 1,
      createRadialGradient() { return { addColorStop() {} }; },
      fillRect() { opacity += this.globalAlpha * (1 - opacity); },
    };
    drawTracks(ctx as unknown as CanvasRenderingContext2D, camera, { ...view, tracks: [], plots });
    return opacity;
  }
  const lone = Paint([0]);
  const group = Array(25).fill(0);
  expect(lone).toBeGreaterThan(0.5);
  expect(Paint(group)).toBeGreaterThan(lone);
  expect(Paint(group)).toBeLessThan(0.8);
  expect(Paint(group, 40.5)).toBe(Paint(group));
  expect(Paint([0, SENSOR_TUNING.radar.afterglow_s])).toBe(lone);
  expect(Paint([SENSOR_TUNING.radar.afterglow_s / 2])).toBeLessThan(lone);
});

test('missing and destroyed symbols never imply motion even when the last velocity survives', () => {
  const view = shipView(duel().player, null);
  const camera = { center: { x: 0, y: 0 }, kmPerPx: 1, widthPx: 800, heightPx: 600, followOffset: null };
  function draw(mode: eTrackMode, assessment?: eAssessment) {
    const track: TrackView = { number: 1, pos: { x: 0, y: 0 }, vel: { x: 0.3, y: 0 }, radial: 0,
      sources: [eTrackSource.Radar], status: mode === eTrackMode.Tracking ? eTrackStatus.Confirmed : eTrackStatus.Coasting,
      mode, assessment, errAlong: 0, errCross: 0, bearing: 0, origin: { x: 0, y: 0 }, age: 0, uncertainty: 0, mature: true };
    const ends: number[] = [];
    let dots = 0;
    const ctx = { save() {}, restore() {}, beginPath() {}, moveTo() {}, rect() {}, setLineDash() {},
      lineTo(x: number) { ends.push(x); }, fillRect() { dots++; }, stroke() {}, fillText() {} };
    drawTracks(ctx as unknown as CanvasRenderingContext2D, camera, { ...view, plots: [], tracks: [track] });
    return { ends, dots };
  }
  expect(draw(eTrackMode.Tracking).ends).toContain(580);
  expect(draw(eTrackMode.DeadReckoning).dots).toBeGreaterThan(0);
  for (const status of [eAssessment.Mia, eAssessment.Kia]) {
    for (const mode of [eTrackMode.Tracking, eTrackMode.DeadReckoning]) {
      const { ends, dots } = draw(mode, status);
      expect(dots).toBe(0);
      expect(ends).toHaveLength(status === eAssessment.Mia ? 1 : 2);
      expect(ends.every(x => Math.abs(x - 400) <= 12)).toBe(true);
    }
  }
});

test('undated LOST records cannot invent history or draw a selected-contact overlay', () => {
  const view = shipView(duel().player, null);
  const camera = { center: { x: 0, y: 0 }, kmPerPx: 10, widthPx: 800, heightPx: 600, followOffset: null };
  const track: TrackView = {
    number: 1, pos: null, vel: { x: 0, y: 0 }, radial: 0, sources: [eTrackSource.Infrared],
    status: eTrackStatus.Lost, errAlong: 0, errCross: 0.01, bearing: 0, origin: { x: 0, y: 0 },
    age: 100, uncertainty: 0, mature: false,
  };
  let strokes = 0;
  const ctx: Partial<CanvasRenderingContext2D> = {
    save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {},
    fill() {}, setLineDash() {}, fillText() { throw new Error('Unexpected LOST label'); }, stroke() { strokes++; },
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

test('a firm rock is drawn dim with no vector, and its list row is marked for the vessel filter', () => {
  const view = shipView(duel().player, null);
  const camera = { center: { x: 0, y: 0 }, kmPerPx: 1, widthPx: 100, heightPx: 100, followOffset: null };
  const track: TrackView = { number: 1, pos: { x: 10, y: 5 }, vel: { x: 0.5, y: 0 }, radial: 0, radialSigma: 0.002, sources: [eTrackSource.Radar],
    status: eTrackStatus.Confirmed, mode: eTrackMode.Tracking, errAlong: 0, errCross: 0, bearing: 0, origin: { x: 0, y: 0 }, age: 0,
    uncertainty: 0, mature: true, inert: true };
  const observed = { ...view, tracks: [track] };
  const alphas: number[] = [];
  const lines: number[] = [];
  const ctx = { strokeStyle: '', globalAlpha: 1, save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() { lines.push(1); }, rect() {},
    arc() {}, closePath() {}, setLineDash() {}, fillText() {}, stroke() { alphas.push(this.globalAlpha); } };
  drawTracks(ctx as unknown as CanvasRenderingContext2D, camera, observed);
  expect(alphas.length).toBeGreaterThan(0);
  expect(Math.max(...alphas)).toBeLessThanOrEqual(SYMBOLS.dim);
  const [row] = contactRows(observed);
  expect(row.inert).toBe(true);
});
