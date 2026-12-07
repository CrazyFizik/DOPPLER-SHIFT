import { expect, test } from 'vitest';
import { eRangeSensor } from '../../../src/sim/sensors/enums';
import type { RadarPlot } from '../../../src/sim/sensors/radar';
import { updateTracker } from '../../../src/sim/sensors/tracker';
import { createTracker } from '../../../src/sim/sensors/tracker';
import { thresholdFor } from '../../../src/sim/sensors/signature';
import { SENSOR_TUNING } from '../../../src/sim/sensors/tuning';



test.each([eRangeSensor.Radar, eRangeSensor.Passive])('a strong %s look cannot amplify later SEARCH miss penalties', kind => {
  const origin = { x: 0, y: 0 };
  const threshold = thresholdFor(SENSOR_TUNING.radar.pfa);
  const weak: RadarPlot = {
    kind: eRangeSensor.Radar, objectId: 2, pos: { x: 5_000, y: 0 }, bearing: 0, range: 5_000,
    radial: 0, errRadial: 0.01, errAlong: 1, errCross: 1,
    snr: 5, amplitude: threshold + 6, perRcs: 1, accuracy_km: 1, refinement: 1,
  };
  const run = (extra: boolean) => {
    const tracker = createTracker();
    for (let time = 0; time <= 240; time += 10) updateTracker(tracker, [weak], [], time, origin);
    const track = tracker.tracks[0];
    if (extra) updateTracker(tracker, [{ ...weak, kind, lock: kind === eRangeSensor.Radar ? true : undefined,
      snr: 50_000, amplitude: threshold + 50_001, perRcs: 10_000 }], [], 241, origin);
    for (let time = 300; time <= 720; time += 60) updateTracker(tracker, [], [], time, origin, {
      sweep: { origin, from: -Math.PI, swept: 2 * Math.PI, blind_km: 0, range_km: 10_000, frame_s: 60, beam: 0.02 },
    });
    return track;
  };
  const control = run(false), bright = run(true);
  expect(bright.rcs).toBeCloseTo(control.rcs!, 8);
  expect(bright.score).toBeCloseTo(control.score!, 8);
  expect(bright.missed).toBe(0);
});

test('SEARCH judges its own current sensitivity even when FC supplies a fresh fix', () => {
  const origin = { x: 0, y: 0 };
  const plot: RadarPlot = {
    kind: eRangeSensor.Radar, objectId: 2, pos: { x: 5_000, y: 0 }, bearing: 0, range: 5_000,
    radial: 0, errRadial: 0.01, errAlong: 1, errCross: 1, snr: 1_000,
    amplitude: thresholdFor(SENSOR_TUNING.radar.pfa) + 1_001, perRcs: 200, accuracy_km: 1, refinement: 1,
  };
  const run = (calibration: number) => {
    const tracker = createTracker();
    updateTracker(tracker, [plot], [], 0, origin);
    updateTracker(tracker, [{ ...plot, lock: true }], [], 61, origin, {
      sweep: { origin, from: -Math.PI, swept: 2 * Math.PI, blind_km: 0, range_km: 10_000,
        frame_s: 60, beam: 0.02, perRcsAt: () => calibration },
    });
    return tracker.tracks[0];
  };
  const weakSearch = run(1), strongSearch = run(200);
  expect(weakSearch.lastRange).toBe(61);
  expect(strongSearch.lastRange).toBe(61);
  expect(weakSearch.missed).toBe(0);
  expect(strongSearch.missed).toBe(1);
  expect(strongSearch.score).toBeLessThan(weakSearch.score!);
});
