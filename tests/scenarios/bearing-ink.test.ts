// A coasting bearing line is drawn with the ink it holds: full while sharp, none where its gate
// covers the circle and the contact is lost.
import { CmsTuning } from '../../src/sim/sensors/units/CmsTuning';
import { expect, test } from 'vitest';
import { plottableTrack } from '../../src/game/contactSelection';
import { eTrackMode, eTrackStatus, eTrackSource } from '../../src/sim/sensors/enums';
import { eSide } from '../../src/sim/ship/enums';
import type { ShipView, TrackView } from '../../src/sim/ship/view';
import { drawTracks, SYMBOLS } from '../../src/render/tracks';
import { BearingInk } from '../../src/game/BearingInk';
import { SensorTuning } from '../../src/sim/sensors/SensorTuning';

test('a bearing line fades as its sector widens, to nothing where the contact is lost', () => {
  const lost = Math.PI / Math.sqrt(SensorTuning.esm.bearingGate);
  expect(BearingInk.Information(0)).toBe(1);
  expect(BearingInk.Information(lost / 2)).toBeCloseTo(0.5, 10);
  expect(BearingInk.Information(lost)).toBe(0);
  expect(BearingInk.Information(Math.PI)).toBe(0);
});

test('a live coasting line has the same ink at equal precision regardless of age', () => {
  const line = { pos: null, sources: [], errCross: 0.1, quality: 0.1, age: 1 } as unknown as TrackView;
  const dim = BearingInk.Live(line);
  expect(dim).toBeGreaterThan(0);
  expect(BearingInk.Live({ ...line, age: 1200 })).toBe(dim);
  expect(BearingInk.Live({ ...line, quality: 0.05 })).toBeCloseTo(dim / 2);
  expect(BearingInk.Live({ ...line, quality: 0 })).toBe(0);
});

test('a weak signal draws a faint line, a strong one a full line, and an unknown one is not dimmed', () => {
  const of = (bearingSignal?: number) => BearingInk.Signal({ bearingSignal });
  expect(of(1)).toBeCloseTo(0.2, 12);
  expect(of(0.5)).toBe(of(1));
  expect(of(Math.sqrt(20))).toBeCloseTo(0.6, 12);
  expect(of(20)).toBeCloseTo(1, 12);
  expect(of(1_000)).toBe(1);
  expect(of()).toBe(1);
});

function ink(status: eTrackStatus, sigma: number, lostAge?: number, selected = false) {
  const arcs: number[][] = [];
  const labels: string[] = [];
  const starts: number[][] = [];
  const ends: number[][] = [];
  const strokes: number[] = [];
  const dashes: number[][] = [];
  const ctx = new Proxy({
    moveTo: (...args: number[]) => starts.push(args),
    lineTo: (...args: number[]) => ends.push(args),
    setLineDash: (pattern: number[]) => dashes.push(pattern),
    stroke: () => strokes.push(ctx.globalAlpha),
    arc: (...args: number[]) => arcs.push(args),
    fillText: (text: string) => labels.push(text),
    measureText: () => ({ width: 80 }),
  }, { get: (target, key) => Reflect.get(target, key) ?? (() => {}) }) as unknown as CanvasRenderingContext2D;
  const center = { x: 0, y: 0 };
  const view = { own: { pos: center }, identity: { side: eSide.Blue }, radar: { on: false }, torpedoes: [],
    tracks: [{ number: 9, pos: null, origin: { x: -100, y: 40 }, bearing: 0.25, status, age: 900, lostAge,
      mode: status === eTrackStatus.Lost ? eTrackMode.Lost : eTrackMode.Bearing, hasBearingHistory: true,
      sources: [eTrackSource.Infrared], errCross: sigma }] } as unknown as ShipView;
  drawTracks(ctx, { center, kmPerPx: 2, widthPx: 800, heightPx: 600, followOffset: null }, view,
    selected ? { kind: 'track', number: 9 } : null, { vectors: false, echoes: false });
  return { arcs, labels, starts, ends, strokes, dashes };
}

test('a wide uncertainty sector wraps around the forward axis and never winds twice', () => {
  for (const sigma of [0.1, 1, 2]) {
    const { arcs } = ink(eTrackStatus.Confirmed, sigma);
    expect(arcs).toHaveLength(1);
    const [, , radius, start, end] = arcs[0];
    expect(radius).toBeGreaterThan(500);
    expect((start + end) / 2).toBeCloseTo(-0.25);
    expect(end - start).toBeCloseTo(Math.min(Math.PI * 2, 4 * sigma));
  }
});

test('selection highlights the same fading history without a sector or edge caption', () => {
  expect(plottableTrack({ status: eTrackStatus.Lost })).toBe(false);
  const duration = CmsTuning.BearingLost_s;
  const fresh = ink(eTrackStatus.Lost, 1, 0);
  expect(fresh).toMatchObject({ arcs: [], labels: [], starts: [[350, 280]], strokes: [SYMBOLS.dim] });
  expect(fresh.ends).toHaveLength(1);
  expect(fresh.ends[0][0]).toBeCloseTo(800);
  expect(fresh.ends[0][1]).toBeCloseTo(280 - 450 * Math.tan(0.25));
  expect(fresh.dashes[0]).toHaveLength(2);
  expect(ink(eTrackStatus.Lost, 1, 0, true)).toEqual({ ...fresh, strokes: [1] });
  expect(ink(eTrackStatus.Lost, 1, duration / 2, true).strokes).toEqual([0.75]);
  expect(ink(eTrackStatus.Lost, 1, duration / 2).strokes).toEqual([SYMBOLS.dim * 0.75]);
  expect(ink(eTrackStatus.Lost, 1, duration * 0.7).strokes[0]).toBeCloseTo(SYMBOLS.dim * 0.51);
  for (const age of [duration, duration + 1, 56 * 60, undefined]) {
    expect(ink(eTrackStatus.Lost, 1, age, true).strokes).toEqual([]);
  }
  const live = ink(eTrackStatus.Confirmed, 0.1, 0);
  expect(live.arcs).toHaveLength(1);
  expect(live.strokes).toHaveLength(1);
  expect(live.starts).toEqual([[400, 300], [400, 300]]);
});
