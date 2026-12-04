import { expect, test } from 'vitest';
import { eBearingSensor, eEmitterKind } from '../src/sim/sensors/enums';
import type { BearingPlot } from '../src/sim/sensors/observation';
import { createTracker, updateTracker } from '../src/sim/sensors/tracker';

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

test('two equally noisy bearing observations cannot beat their independent two-sample error bound', () => {
  const tracker = createTracker();
  updateTracker(tracker, [], [bearing()], 0, origin);
  updateTracker(tracker, [], [bearing()], 1, origin);
  expect(tracker.tracks).toHaveLength(1);
  expect(tracker.tracks[0].errCross).toBeGreaterThanOrEqual(0.01 / Math.SQRT2);
  expect(tracker.tracks[0].errCross).toBeLessThan(0.01);
});
