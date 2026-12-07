// The sensor accuracy floor remains a fast direct-tracker contract.
import { expect, test } from 'vitest';
import { createTracker, trackUncertainty, updateTracker, type Track } from '../../../src/sim/sensors/tracker';
import { eRangeSensor } from '../../../src/sim/sensors/enums';


test('no number of perfect plots refines a track below its sensor accuracy', () => {
  const tracker = createTracker();
  for (let k = 0; k < 2_000; k++) {
    updateTracker(tracker, [{
      kind: eRangeSensor.Radar, objectId: 2, pos: { x: 5_000, y: 0 }, radial: 0, errRadial: 0.01, amplitude: 11, perRcs: 1, bearing: 0, range: 5_000,
      errAlong: 0.01, errCross: 0.01, snr: 1e6, accuracy_km: 10, refinement: 1,
    }], [], k * 10, { x: 0, y: 0 });
  }
  const track = tracker.tracks.find((t: Track) => t.key === 2)!;
  expect(track.bias!.sigma).toBeCloseTo(10, 6);
  expect(trackUncertainty(track, 2_000 * 10)).toBeGreaterThanOrEqual(10);
});
