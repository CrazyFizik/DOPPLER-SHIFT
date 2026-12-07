import { expect, test } from 'vitest';
import { classifyTrack, type ClassifierContext } from '../../../src/sim/sensors/classifier';
import { eBearingSensor, eRangeSensor, eTrackStatus } from '../../../src/sim/sensors/enums';
import { createTracker, updateTracker } from '../../../src/sim/sensors/tracker';
import { eSide } from '../../../src/sim/ship/enums';
import { SENSOR_TUNING } from '../../../src/sim/sensors/tuning';

const origin = { x: 0, y: 0 };
const online = { effectiveness: 1, heading: 0, throttle: 0 };
const context: ClassifierContext = { side: eSide.Blue, library: [], time: 1_200, origin, irst: 1, esm: 0 };

/** A mature ranged contact built from radar while no IR opportunities have been reported. */
function held() {
  const tracker = createTracker();
  for (let time = 0; time <= 1_200; time += 10) updateTracker(tracker, [{
    kind: eRangeSensor.Radar, objectId: 7, pos: { x: 1_000, y: 0 }, bearing: 0, range: 1_000,
    radial: 0, errRadial: 0.01, errAlong: 1, errCross: 1, snr: 1_000, amplitude: 1_010,
    perRcs: 1_000, accuracy_km: 1, refinement: 1,
  }], [], time, origin);
  const track = tracker.tracks.find(candidate => candidate.status === eTrackStatus.Confirmed)!;
  expect(track.acquiring).toBe(false);
  return { tracker, track };
}

test('a newly working IRST supplies no invented observation history before its first look', () => {
  const { track } = held();
  classifyTrack(track, context);
  expect(track.clues).not.toContain('IR none');
});

test('one real clear IR look can supply negative evidence, while a baffle or failed receiver cannot', () => {
  for (const irLook of [online, { ...online, effectiveness: 0 }, { ...online, heading: Math.PI, throttle: 1 }]) {
    const { tracker, track } = held();
    updateTracker(tracker, [], [], 1_210, origin, { irLook });
    classifyTrack(track, { ...context, time: 1_210 });
    expect(track.clues?.includes('IR none')).toBe(irLook === online);
  }
});

test('a distant missed look does not become a close-range absence when the observer moves', () => {
  const { tracker, track } = held();
  updateTracker(tracker, [], [], 1_210, { x: -1e8, y: 0 }, { irLook: online });
  classifyTrack(track, { ...context, time: 1_210 });
  expect(track.clues).not.toContain('IR none');
});

test('negative infrared evidence expires without new opportunities', () => {
  const { tracker, track } = held();
  updateTracker(tracker, [], [], 1_210, origin, { irLook: online });
  classifyTrack(track, { ...context, time: 1_210 });
  expect(track.clues).toContain('IR none');
  const time = 1_210 + SENSOR_TUNING.ir.smoothing_s + 1;
  updateTracker(tracker, [], [], time, origin);
  classifyTrack(track, { ...context, time });
  expect(track.clues).not.toContain('IR none');
});

test('a fresh IR observation clears negative evidence even when received through a direct tracker caller', () => {
  const { tracker, track } = held();
  updateTracker(tracker, [], [], 1_210, origin, { irLook: online });
  expect(track.irAbsence?.misses).toHaveLength(1);
  updateTracker(tracker, [], [{ kind: eBearingSensor.Ir, emitter: 'plume', objectId: 7,
    bearing: 0, err: 0.1, radial: 0, origin, snr: 1, intensity: 0.01 }], 1_220, origin);
  expect(track.irAbsence).toBeUndefined();
});

test('repeated calls between IR samples cannot manufacture extra opportunities', () => {
  const { tracker, track } = held();
  // Four calls inside one IR look interval are one opportunity.
  const look = SENSOR_TUNING.ir.update_s;
  for (let k = 0; k < 4; k++) updateTracker(tracker, [], [], 1_210 + k * look / 4, origin, { irLook: online });
  expect(track.irAbsence?.misses).toHaveLength(1);
});
