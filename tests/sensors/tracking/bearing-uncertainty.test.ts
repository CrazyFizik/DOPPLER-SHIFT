import { expect, onTestFinished, test } from 'vitest';
import { eBearingFilter, eBearingSensor, eEmitterKind, eTrackStatus } from '../../../src/sim/sensors/enums';
import { createIrstMemory, stepInfrared } from '../../../src/sim/sensors/passive';
import { createRng } from '../../../src/sim/rng';
import { SENSOR_TUNING } from '../../../src/sim/sensors/tuning';
import { at } from '../../fixtures/sensors';
import type { BearingPlot } from '../../../src/sim/sensors/observation';
import { createTracker, updateTracker } from '../../../src/sim/sensors/tracker';

const origin = { x: 0, y: 0 };
const bearing = (emitter = eEmitterKind.Radar): BearingPlot => ({
  kind: eBearingSensor.Esm, objectId: 2, bearing: 0, err: 0.01, radial: 0, origin, emitter, snr: 10,
});

test('two emitter observations on one tick do not give a bearing zero uncertainty', () => {
  const tracker = createTracker();
  updateTracker(tracker, [], [bearing(), bearing(eEmitterKind.Iff)], 0, origin);
  expect(tracker.tracks).toHaveLength(1);
  expect(tracker.tracks[0].errCross).toBe(0.01);
});

// The filter measures the bearing rate too: two looks fix a line, no better than one look at its
// end; a third begins to average.
test('equally noisy bearing looks cannot beat their independent error bound', () => {
  const tracker = createTracker();
  updateTracker(tracker, [], [bearing()], 0, origin);
  updateTracker(tracker, [], [bearing()], 1, origin);
  expect(tracker.tracks).toHaveLength(1);
  expect(tracker.tracks[0].errCross).toBeGreaterThanOrEqual(0.01 / Math.SQRT2);
  expect(tracker.tracks[0].errCross).toBeLessThanOrEqual(0.01);
  updateTracker(tracker, [], [bearing()], 2, origin);
  expect(tracker.tracks[0].errCross).toBeGreaterThanOrEqual(0.01 / Math.sqrt(3));
  expect(tracker.tracks[0].errCross).toBeLessThan(0.01);
});

test.each([eBearingFilter.AlphaBetaGamma, eBearingFilter.Kalman])('an IR bearing\'s shown error matches its real error, its looks correlated by the IRST\'s average (%s)', (filter) => {
  const tuning = SENSOR_TUNING.tracker as { bearingFilter: eBearingFilter };
  const before = tuning.bearingFilter;
  tuning.bearingFilter = filter;
  onTestFinished(() => { tuning.bearingFilter = before; });
  // A plume at 30,000 km (SNR about 30, σ about 0.06°), a still observer facing away.
  const own = at(1, 0, 0, { heading: Math.PI / 2 });
  const plume = at(2, 30_000, 0, { ir: 1 });
  const z: number[] = [];
  for (let seed = 1; seed <= 20; seed++) {
    const tracker = createTracker();
    const random = createRng(seed);
    const memory = createIrstMemory();
    for (let time = 0; time <= 900; time++) {
      updateTracker(tracker, [], stepInfrared(own, [plume], 1, random, memory), time, own.pos, { irLook: { effectiveness: 1, heading: own.heading, throttle: 0 } });
      const track = tracker.tracks.find((candidate) => candidate.status === eTrackStatus.Confirmed);
      if (time >= 300 && time % 30 === 0 && track) z.push(track.bearing / track.errCross);
    }
  }
  const rms = Math.sqrt(z.reduce((sum, x) => sum + x * x, 0) / z.length);
  expect(z.length).toBeGreaterThan(300);
  expect(rms).toBeGreaterThan(0.6);
  expect(rms).toBeLessThan(1.6);
});
