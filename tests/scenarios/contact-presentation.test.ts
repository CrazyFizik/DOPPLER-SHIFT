import { CmsTuning } from '../../src/sim/sensors/units/CmsTuning';
import { expect, test } from 'vitest';
import { bearingColor, CONTACT_COLORS, drawTracks, SOURCE_COLORS } from '../../src/render/tracks';
import { RWR_COLORS } from '../../src/render/receiverWarning';
import { Palette } from '../../src/game/Palette';
import { shipView, type TrackView } from '../../src/sim/ship/view';
import { ContactRows } from '../../src/ui/models/ContactRows';
import { eBridgeStation } from '../../src/ui/enums';
import { duel } from '../fixtures/sensors';
import { SensorTuning } from '../../src/sim/sensors/SensorTuning';
import { eShipTypeCode, eSide, eShipType } from '../../src/sim/ship/enums';
import { eStandardIdentity, eAssessment, eCategory, eTrackMode, eTrackSource, eTrackStatus } from '../../src/sim/sensors/enums';



test.each([
  [eSide.Neutral, Palette.White], [eSide.Red, Palette.Red], [eSide.Blue, Palette.Blue], [undefined, Palette.Grey],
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
    const [row] = ContactRows.Read(observed);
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
  const fills: { color: string; alpha: number }[] = [];
  let broken = false;
  const ctx = {
    strokeStyle: '', fillStyle: '', globalAlpha: 1, save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {},
    rect() {}, arc() {}, closePath() {}, fill() { fills.push({ color: this.fillStyle, alpha: this.globalAlpha }); }, fillRect() {}, setLineDash(dash: number[]) { broken = dash.length > 0; },
    stroke() { lines.push({ color: this.strokeStyle, alpha: this.globalAlpha, broken }); },
    fillText() { labels.push({ color: this.fillStyle, alpha: this.globalAlpha }); },
  };
  drawTracks(ctx as unknown as CanvasRenderingContext2D, camera, { ...view, tracks: [track] },
    selected ? { kind: 'track', number: 21 } : null, { echoes: false, vectors: false });
  return { lines, fills, label: labels[0] };
}

test.each([
  [eSide.Red, eStandardIdentity.Suspect, eStandardIdentity.Hostile, Palette.Red, Palette.Red],
  [eSide.Blue, eStandardIdentity.AssumedFriend, eStandardIdentity.Friend, Palette.Blue, Palette.Blue],
  [eSide.Neutral, eStandardIdentity.Unknown, eStandardIdentity.Neutral, Palette.Grey, Palette.White],
] as const)('the %s estimate and verdict each use one colour for outline, caption and brackets', (idSide, estimate, firm, tentative, confirmed) =>
{
  for (const [identity, sure] of [[estimate, false], [firm, true]] as const)
  {
    const color = sure ? confirmed : tentative;
    const { lines, label } = symbolInk({ identity, idSide, sideSure: sure }, true);
    const alpha = 1;
    const unselected = symbolInk({ identity, idSide, sideSure: sure });
    expect(label).toEqual({ color, alpha });
    expect(unselected.label).toEqual({ color, alpha });
    expect(unselected.lines.at(-1)).toMatchObject({ color, alpha });
    expect(lines.at(-5)).toEqual({ color, alpha, broken: false });
    for (const corner of lines.slice(-4)) expect(corner).toMatchObject({ color, broken: false });
  }
});

test('a contact keeps full symbol and caption intensity across reacquisition until DATUM', () => {
  for (const identity of [eStandardIdentity.Unknown, eStandardIdentity.Friend, eStandardIdentity.Suspect]) {
    for (const mode of [eTrackMode.Acquiring, eTrackMode.Tracking, eTrackMode.Passive,
      eTrackMode.DeadReckoning, eTrackMode.Acquiring, eTrackMode.Tracking, eTrackMode.Datum]) {
      const { lines, label } = symbolInk({ mode, identity });
      const alpha = mode === eTrackMode.Datum ? 0.75 : 1;
      expect(label.alpha).toBe(alpha);
      expect(lines.at(-1)!.alpha).toBe(alpha);
    }
  }
  const fading = symbolInk({ mode: eTrackMode.Datum, age: CmsTuning.Lost_s / 2 });
  expect(fading.label.alpha).toBeCloseTo(0.75 / 2);
  expect(fading.lines.at(-1)!.alpha).toBe(fading.label.alpha);
});

test('a disabled ship is its own symbol with one slash, a destroyed one with two, whatever holds the contact', () => {
  const red = Palette.Red;
  const enemy = { identity: eStandardIdentity.Hostile, idSide: eSide.Red, sideSure: true };
  for (const mode of [eTrackMode.Tracking, eTrackMode.Passive, eTrackMode.DeadReckoning, eTrackMode.Datum]) {
    // Outline, then a slash for each degree of loss.
    for (const [evidence, strokes] of [[{ assessment: eAssessment.Mia }, 2], [{ assessment: eAssessment.Kia }, 3],
      [{ category: eCategory.Debris, categorySure: true, inert: true, wreck: true }, 2]] as const) {
      const { lines, label } = symbolInk({ ...enemy, ...evidence, mode });
      expect(lines.map(line => line.color)).toEqual(Array(strokes).fill(red));
      expect(lines.every(line => line.alpha === 1)).toBe(true);
      expect(label).toEqual({ color: red, alpha: 1 });
    }
  }
  // A bare cross still means that nobody holds the contact.
  expect(symbolInk({ ...enemy, mode: eTrackMode.DeadReckoning }).lines).toHaveLength(1);
});

test('a decoy and a nameless fragment are a small grey mark with a caption only when selected', () => {
  for (const category of [eCategory.Decoy, eCategory.Debris, eCategory.Rock]) {
    const quiet = symbolInk({ category, categorySure: true, inert: true });
    expect(quiet.lines.map(line => line.color)).toEqual([Palette.Grey]);
    expect(quiet.label).toBeUndefined();
    expect(symbolInk({ category, categorySure: true, inert: true }, true).label).toBeDefined();
  }
});

test('the list keeps the wreck of a known ship under VE and hides nameless debris', () => {
  const view = shipView(duel().player, null);
  const base: TrackView = { number: 1, pos: { x: 10, y: 5 }, vel: { x: 0, y: 0 }, radial: 0, sources: [eTrackSource.Radar], status: eTrackStatus.Confirmed,
    mode: eTrackMode.Tracking, errAlong: 0, errCross: 0, bearing: 0, origin: { x: 0, y: 0 }, age: 0, uncertainty: 0, mature: false,
    category: eCategory.Debris, categorySure: true, inert: true };
  const wreck = { ...base, number: 2, wreck: true, idSide: eSide.Red, sideSure: true, identity: eStandardIdentity.Hostile,
    hull: { side: eSide.Red, name: 'Bug', shipType: eShipType.PatrolShip, prefix: eShipTypeCode.PG, pennant: 'P20' }, hullSure: true };
  const rows = ContactRows.Read({ ...view, tracks: [base, wreck] }, eBridgeStation.Navigation, true);
  expect(rows).toHaveLength(1);
  expect(rows[0].color).toBe(Palette.Red);
  expect(rows[0].cells[1]).toBe('◇P20');
});

test('classification and damage reports change the mark without dimming the contact', () => {
  for (const evidence of [
    { category: eCategory.Ordnance }, { category: eCategory.Decoy }, { category: undefined },
    { assessment: eAssessment.Mia }, { assessment: eAssessment.Kia },
  ]) {
    const { lines, fills, label } = symbolInk(evidence);
    // A weapon is a filled arrowhead with no outline.
    expect((lines.at(-1) ?? fills.at(-1))!.alpha).toBe(1);
    expect(label.alpha).toBe(1);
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
      }
      expect(paints.map(stroke => stroke.alpha)).toEqual([1, 1, 1]);
      expect(paints[2].width).toBeGreaterThan(paints[1].width);
    }
  }
});

test('RAW keeps isolated echoes legible and limits the combined glow of a dense trail', () =>
{
  const view = shipView(duel().player, null);
  function Paint(ages: number[], center = 0, kmPerPx = 1)
  {
    const camera = { center: { x: center, y: 0 }, kmPerPx, widthPx: 400, heightPx: 200, followOffset: null };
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
  // Composite core and halo on an empty pixel. Keep a fresh return below half opacity.
  expect(lone).toBeGreaterThan(0.45);
  expect(lone).toBeLessThan(0.5);
  expect(Paint([0], 0, 10)).toBeLessThan(0.5);
  expect(Paint(group)).toBeGreaterThan(lone);
  expect(Paint(group)).toBeLessThan(0.75);
  expect(Paint(group, 40.5)).toBe(Paint(group));
  expect(Paint([0, SensorTuning.radar.afterglow_s])).toBe(lone);
  expect(Paint([SensorTuning.radar.afterglow_s / 2])).toBeLessThan(lone);
});

test('only a resolved course can leave a DR trail and only since the last fix', () => {
  const view = shipView(duel().player, null);
  const camera = { center: { x: 0, y: 0 }, kmPerPx: 1, widthPx: 800, heightPx: 600, followOffset: null };
  function draw(mode: eTrackMode, assessment?: eAssessment, sinceRange?: number, mature = true, velocitySigma = 0.01) {
    const track: TrackView = { number: 1, pos: { x: 0, y: 0 }, vel: { x: 0.3, y: 0 }, radial: 0,
      sources: [eTrackSource.Radar], status: mode === eTrackMode.Tracking ? eTrackStatus.Confirmed : eTrackStatus.Coasting,
      mode, assessment, errAlong: 0, errCross: 0, bearing: 0, origin: { x: 0, y: 0 }, age: 0, uncertainty: 0, mature, sinceRange, velocitySigma };
    const ends: number[] = [];
    let dots = 0;
    const ctx = { save() {}, restore() {}, beginPath() {}, moveTo() {}, rect() {}, setLineDash() {},
      lineTo(x: number) { ends.push(x); }, fillRect() { dots++; }, stroke() {}, fillText() {} };
    drawTracks(ctx as unknown as CanvasRenderingContext2D, camera, { ...view, plots: [], tracks: [track] });
    return { ends, dots };
  }
  expect(draw(eTrackMode.Tracking).ends).toContain(580);
  expect(draw(eTrackMode.Tracking, undefined, 0, true, 1).ends).not.toContain(580);
  const coast = eTrackMode.DeadReckoning;
  expect(draw(coast).dots).toBe(0);
  expect(draw(coast, undefined, 0).dots).toBe(0);
  expect(draw(coast, undefined, 199).dots).toBe(0);
  expect(draw(coast, undefined, 200).dots).toBe(1);
  expect(draw(coast, undefined, 450).dots).toBe(2);
  expect(draw(coast, undefined, 1000).dots).toBe(3);
  expect(draw(coast, undefined, 1000, false).dots).toBe(0);
  expect(draw(coast, undefined, 1000, true, 1).dots).toBe(0);
  for (const status of [eAssessment.Mia, eAssessment.Kia]) {
    for (const mode of [eTrackMode.Tracking, eTrackMode.DeadReckoning]) {
      const { ends, dots } = draw(mode, status, 1000);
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
  expect(bearingColor({ sources: [eTrackSource.Infrared] }, eStandardIdentity.Hostile)).toBe(SOURCE_COLORS.I);
  expect(bearingColor({ sources: [eTrackSource.Infrared, eTrackSource.Esm] }, eStandardIdentity.Hostile)).toBe(SOURCE_COLORS.E);
  expect(bearingColor({ sources: [eTrackSource.Radar, eTrackSource.Infrared] }, eStandardIdentity.Hostile)).toBe(SOURCE_COLORS.I);
  // Radar and passive radar draw no line of their own: the affiliation colour stands in.
  expect(bearingColor({ sources: [eTrackSource.Radar] }, eStandardIdentity.Hostile)).toBe(CONTACT_COLORS[eStandardIdentity.Hostile]);
  const taken = new Set<string>([...Object.values(CONTACT_COLORS), ...Object.values(RWR_COLORS), Palette.Teal]);
  for (const colour of Object.values(SOURCE_COLORS)) expect(taken.has(colour)).toBe(false);
  expect(new Set(Object.values(SOURCE_COLORS)).size).toBe(2);
});

test('a firm rock keeps its intensity but has no vector and its row respects the vessel filter', () => {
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
  expect(alphas.every(alpha => alpha === 1)).toBe(true);
  expect(lines).toHaveLength(0);
  const [row] = ContactRows.Read(observed);
  expect(row.inert).toBe(true);
});
