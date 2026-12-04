import { describe, expect, test } from 'vitest';
import { eBearingSensor, eEmitterKind, eTrackStatus } from '../src/sim/sensors/enums';
import type { BearingPlot } from '../src/sim/sensors/observation';
import { createTracker, updateTracker, type Tracker } from '../src/sim/sensors/tracker';
import type { Vec2 } from '../src/sim/vec';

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
const held = (tracker: Tracker) => tracker.tracks.filter((track) => track.status === eTrackStatus.Confirmed);

describe('a bearing-only track follows a moving bearing (steady and turning models)', () => {
  test('a stationary emitter crossed at 2.9 km/s at 2,000 km stays one track', () => {
    const { tracker, numbers } = listen([{ id: 2, at: still({ x: 2000, y: 0 }) }], (t) => ({ x: 0, y: -1000 + 2.9 * t }), 1800, 0.2);
    expect(numbers.size).toBe(1);
    expect(held(tracker)).toHaveLength(1);
  });

  test('a close crossing at 300 km, sweeping some 160°, stays one track', () => {
    const { tracker, numbers } = listen([{ id: 2, at: still({ x: 300, y: 0 }) }], (t) => ({ x: 0, y: -1500 + 2.9 * t }), 1000, 0.5);
    expect(numbers.size).toBe(1);
    expect(held(tracker)).toHaveLength(1);
  });

  test('a lateral burn by the observer (0.02 km/s² for 300 s) at 1,000 km stays one track', () => {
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

  test('the bearing error of a steady bearing settles well below one intercept\'s', () => {
    const { tracker } = listen([{ id: 2, at: still({ x: 2000, y: 0 }) }], still({ x: 0, y: 0 }), 900, 0.5);
    expect(tracker.tracks[0].errCross).toBeLessThan(0.4 * 0.5 * Math.PI / 180);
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

  test.each([[3, 1, 0.5], [5, 1.5, 0.4], [8, 1.5, 0.4]])('two faint IR sources %d° apart (σ %d°, Pd %d) rarely fragment', (apartDeg, errDeg, pd) => {
    // Sparse noisy looks barely show a bearing rate: the steady model keeps such a track in place.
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
      if (numbers.size > 2) fragmented++;
    }
    expect(fragmented).toBeLessThanOrEqual(2);
  });

});
