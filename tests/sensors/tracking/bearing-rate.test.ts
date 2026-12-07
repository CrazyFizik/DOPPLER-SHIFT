import { describe, expect, onTestFinished, test } from 'vitest';
import { eBearingFilter, eBearingSensor, eBearingTracking, eEmitterKind, eTrackStatus } from '../../../src/sim/sensors/enums';
import type { BearingPlot } from '../../../src/sim/sensors/observation';
import { createTracker, updateTracker, type Tracker, type Track } from '../../../src/sim/sensors/tracker';
import type { Vec2 } from '../../../src/sim/vec';
import { SENSOR_TUNING } from '../../../src/sim/sensors/tuning';
import { createIrstMemory, stepEsm, stepInfrared } from '../../../src/sim/sensors/passive';
import { createRng } from '../../../src/sim/rng';
import { RADARS } from '../../../src/sim/sensors/radarBlueprints';
import { esmPowerOf } from '../../../src/sim/sensors/radarEquation';
import { at } from '../../fixtures/sensors';

/** A seeded Gaussian (Park–Miller, sum of twelve uniforms): the test owns its noise. */
function gaussian(seed: number): () => number {
  let state = seed;
  return () => {
    let sum = 0;
    for (let i = 0; i < 12; i++) {
      state = (state * 16807) % 2147483647;
      sum += state / 2147483647;
    }
    return sum - 6;
  };
}

interface Emitter { id: number; at: (time: number) => Vec2 }

/** ESM every second for `seconds`; returns the tracker and every track number it ever listed. */
function listen(emitters: Emitter[], observer: (time: number) => Vec2, seconds: number, errDeg: number, seed = 1): { tracker: Tracker; numbers: Set<number> } {
  const tracker = createTracker();
  const noise = gaussian(seed);
  const err = errDeg * Math.PI / 180;
  const numbers = new Set<number>();
  for (let time = 0; time <= seconds; time++) {
    const origin = observer(time);
    const plots: BearingPlot[] = emitters.map((emitter) => {
      const at = emitter.at(time);
      const truth = Math.atan2(at.y - origin.y, at.x - origin.x);
      return { kind: eBearingSensor.Esm, objectId: emitter.id, bearing: truth + err * noise(), err, radial: 0, origin, emitter: eEmitterKind.Radar, snr: 10 };
    });
    updateTracker(tracker, [], plots, time, origin);
    for (const track of tracker.tracks) if (track.status !== eTrackStatus.Tentative) numbers.add(track.number);
  }
  return { tracker, numbers };
}

const still = (at: Vec2) => () => at;

/** Run the rest of this test under one bearing filter, then restore the default. */
function underFilter(filter: eBearingFilter): void {
  const tuning = SENSOR_TUNING.tracker as { bearingFilter: eBearingFilter };
  const before = tuning.bearingFilter;
  tuning.bearingFilter = filter;
  onTestFinished(() => { tuning.bearingFilter = before; });
}
const held = (tracker: Tracker) => tracker.tracks.filter((track) => track.status === eTrackStatus.Confirmed);
const radiating = (id: number, x: number, y: number) => at(id, x, y, {
  ir: 1, transmissions: [{ kind: eEmitterKind.Radar, power: esmPowerOf(RADARS.mr25, false),
    params: { carrier_GHz: 9.4, prf_kHz: 1.2, pulse_us: 20 } }],
});

test.each(['ir', 'esm', 'both'])('two steady sources keep their independently resolved tracks with %s', (mode) => {
  const tracker = createTracker();
  const own = at(1, 0, 0);
  const angle = 1.8 * Math.PI / 180;
  const targets = [radiating(2, 10_000, 0), radiating(3, 10_000 * Math.cos(angle), 10_000 * Math.sin(angle))];
  const ir = createRng(71), esm = createRng(72), memory = createIrstMemory();
  const confirmed = new Set<Track>();
  for (let time = 1; time <= 900; time++) {
    const plots = [
      ...(mode !== 'ir' ? stepEsm(own, targets, 1, esm) : []),
      ...(mode !== 'esm' ? stepInfrared(own, targets, 1, ir, memory) : []),
    ];
    updateTracker(tracker, [], plots, time, own.pos);
    for (const track of held(tracker)) confirmed.add(track);
  }
  // Both receivers resolve this geometry at the current ESM sensitivity; combining them keeps two tracks.
  expect(confirmed.size).toBe(2);
  expect(held(tracker)).toHaveLength(2);
});

test.each(['ir', 'esm', 'both'])('the %s receiver holds a 100 km close pass without a fan of replacement contacts', (mode) => {
  const own = at(1, 0, 0), tracker = createTracker(), memory = createIrstMemory();
  const ir = createRng(71), esm = createRng(72);
  const confirmed = new Set<Track>();
  let peak = 0;
  for (let time = 1; time <= 900; time++) {
    const target = radiating(2, 100, -1500 + 3 * time);
    const plots = [
      ...(mode !== 'ir' ? stepEsm(own, [target], 1, esm) : []),
      ...(mode !== 'esm' ? stepInfrared(own, [target], 1, ir, memory) : []),
    ];
    updateTracker(tracker, [], plots, time, own.pos);
    peak = Math.max(peak, tracker.tracks.filter(track => track.status !== eTrackStatus.Lost).length);
    for (const track of held(tracker)) confirmed.add(track);
  }
  expect(confirmed.size).toBe(1);
  expect(peak).toBeLessThanOrEqual(2);
  expect(held(tracker)).toHaveLength(1);
});

test('adding ESM and then losing IR preserves one contact without bearing jumps', () => {
  const own = at(1, 0, 0), tracker = createTracker(), memory = createIrstMemory();
  const target = radiating(2, 10_000, 0);
  const ir = createRng(71), esm = createRng(72);
  const confirmed = new Set<Track>();
  let before: number | undefined;
  let largestStep = 0;
  let largestStepAt = 0;
  for (let time = 1; time <= 900; time++) {
    const plots = [
      ...(time >= 300 ? stepEsm(own, [target], 1, esm) : []),
      ...(time < 600 ? stepInfrared(own, [target], 1, ir, memory) : []),
    ];
    updateTracker(tracker, [], plots, time, own.pos);
    for (const track of held(tracker)) confirmed.add(track);
    const current = held(tracker)[0];
    if (current) {
      if (before !== undefined && Math.abs(current.bearing - before) > largestStep) {
        largestStep = Math.abs(current.bearing - before);
        largestStepAt = time;
      }
      before = current.bearing;
    }
  }
  expect(confirmed.size).toBe(1);
  expect(largestStep * 180 / Math.PI, `largest step at ${largestStepAt}s`).toBeLessThan(0.1);
});

describe('a bearing-only track follows a moving bearing (steady and turning models)', () => {
  test('a stationary emitter crossed at 2.9 km/s at 2,000 km stays one track', () => {
    const { tracker, numbers } = listen([{ id: 2, at: still({ x: 2000, y: 0 }) }], (t) => ({ x: 0, y: -1000 + 2.9 * t }), 1800, 0.2);
    expect(numbers.size).toBe(1);
    expect(held(tracker)).toHaveLength(1);
  });

  // The retained IMM is also checked independently of the default adaptive smoother.
  test('a close crossing at 300 km, sweeping some 160°, stays one track (the kept IMM)', () => {
    underFilter(eBearingFilter.Imm);
    const { tracker, numbers } = listen([{ id: 2, at: still({ x: 300, y: 0 }) }], (t) => ({ x: 0, y: -1500 + 2.9 * t }), 1000, 0.5);
    expect(numbers.size).toBe(1);
    expect(held(tracker)).toHaveLength(1);
  });

  test('a lateral burn by the observer (0.02 km/s² for 300 s) at 1,000 km stays one track (the kept IMM)', () => {
    underFilter(eBearingFilter.Imm);
    const observer = (t: number) => {
      const burn = Math.min(t, 300);
      return { x: 0, y: 0.01 * burn * burn + 6 * Math.max(0, t - 300) };
    };
    const { tracker, numbers } = listen([{ id: 2, at: still({ x: 1000, y: 0 }) }], observer, 900, 0.2);
    expect(numbers.size).toBe(1);
    expect(held(tracker)).toHaveLength(1);
  });

  test('two emitters 3° apart seen from a stationary observer stay two tracks', () => {
    const range = 5000;
    const apart = 3 * Math.PI / 180;
    const { tracker, numbers } = listen([
      { id: 2, at: still({ x: range, y: 0 }) },
      { id: 3, at: still({ x: range * Math.cos(apart), y: range * Math.sin(apart) }) },
    ], still({ x: 0, y: 0 }), 900, 0.5);
    expect(numbers.size).toBe(2);
    expect(held(tracker)).toHaveLength(2);
  });

  // Every bearing filter averages a steady bearing well below one intercept's error.
  test.each([[eBearingFilter.AlphaBetaGamma, 0.4], [eBearingFilter.Kalman, 0.4], [eBearingFilter.Imm, 0.4]])(
    'the bearing error of a steady bearing settles below one intercept\'s (%s)', (filter, ratio) => {
    const tuning = SENSOR_TUNING.tracker as { bearingFilter: eBearingFilter };
    const before = tuning.bearingFilter;
    tuning.bearingFilter = filter;
    onTestFinished(() => { tuning.bearingFilter = before; });
    const { tracker } = listen([{ id: 2, at: still({ x: 2000, y: 0 }) }], still({ x: 0, y: 0 }), 900, 0.5);
    expect(tracker.tracks[0].errCross).toBeLessThan(ratio * 0.5 * Math.PI / 180);
    expect(Math.abs(tracker.tracks[0].bearing)).toBeLessThan(3 * tracker.tracks[0].errCross);
  });

  test('a stale bearing whose uncertainty has grown does not starve a fresh track beside it', () => {
    // A transmits for 120 s, falls silent for 600 s and returns; B, 8° away, transmits throughout.
    const tracker = createTracker();
    const noise = gaussian(5);
    const err = 0.2 * Math.PI / 180;
    const apart = 8 * Math.PI / 180;
    const a = { x: 3000, y: 0 }, b = { x: 3000 * Math.cos(apart), y: 3000 * Math.sin(apart) };
    let bUpdates = 0;
    for (let time = 0; time <= 900; time++) {
      const origin = { x: 0, y: -0.5 * time };
      const plots: BearingPlot[] = [];
      for (const [id, at, on] of [[2, a, time < 120 || time > 720], [3, b, true]] as const) {
        if (!on) continue;
        const truth = Math.atan2(at.y - origin.y, at.x - origin.x);
        plots.push({ kind: eBearingSensor.Esm, objectId: id, bearing: truth + err * noise(), err, radial: 0, origin, emitter: eEmitterKind.Radar, snr: 10 });
      }
      updateTracker(tracker, [], plots, time, origin);
      const track = tracker.tracks.find((candidate) => candidate.key === 3);
      if (track?.lastBearing === time) bUpdates++;
    }
    expect(bUpdates).toBeGreaterThan(890);
    expect(held(tracker)).toHaveLength(2);
  });

  // The centroid method may first hold two faint sources as one group between them and split them
  // later, when they are farther apart than its gate: a group and its two tracks are three numbers.
  // The kept nearest-neighbour method takes one intercept per track and keeps two.
  test.each([[3, 1, 0.5, eBearingTracking.Centroid, 3], [5, 1.5, 0.4, eBearingTracking.Centroid, 3], [8, 1.5, 0.4, eBearingTracking.Centroid, 3],
    [3, 1, 0.5, eBearingTracking.NearestNeighbour, 2], [5, 1.5, 0.4, eBearingTracking.NearestNeighbour, 2], [8, 1.5, 0.4, eBearingTracking.NearestNeighbour, 2],
  ])('two faint IR sources %d° apart (σ %d°, Pd %d) rarely fragment (%s)', (apartDeg, errDeg, pd, method, numbersAllowed) => {
    const tuning = SENSOR_TUNING.tracker as { bearingTracking: eBearingTracking };
    const before = tuning.bearingTracking;
    tuning.bearingTracking = method;
    onTestFinished(() => { tuning.bearingTracking = before; });
    const counts: number[] = [];
    let fragmented = 0;
    for (let seed = 1; seed <= 20; seed++) {
      let state = seed;
      const uniform = () => (state = (state * 16807) % 2147483647) / 2147483647;
      const noise = () => { let sum = 0; for (let i = 0; i < 12; i++) sum += uniform(); return sum - 6; };
      const tracker = createTracker();
      const err = errDeg * Math.PI / 180;
      const origin = { x: 0, y: 0 };
      const numbers = new Set<number>();
      for (let time = 0; time <= 1800; time += 10) {
        const plots: BearingPlot[] = [0, apartDeg * Math.PI / 180].filter(() => uniform() < pd).map((bearing, id) => ({
          kind: eBearingSensor.Ir, objectId: id + 2, bearing: bearing + err * noise(), err, radial: 0, origin, emitter: 'plume', snr: 1,
        }));
        updateTracker(tracker, [], plots, time, origin);
        for (const track of tracker.tracks) if (track.status !== eTrackStatus.Tentative) numbers.add(track.number);
      }
      counts.push(numbers.size);
      if (numbers.size > numbersAllowed) fragmented++;
    }
    expect(fragmented, `numbers per run ${counts.join(' ')}`).toBeLessThanOrEqual(2);
  });

});
