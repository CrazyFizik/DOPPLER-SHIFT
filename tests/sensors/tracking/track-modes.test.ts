// The ladder a contact goes down as the sensors on it fall silent (sensor-model §7.1):
// ACQ → TRK while a range sensor feeds it, PSV on bearings alone, DR with nothing, forgotten after
// an hour. It is the stealth game: break contact by going quiet and turning, and a hunter flies to
// where you were.
import { expect, test } from 'vitest';
import { createTracker, trackMode, trackPosition, trackUncertainty, updateTracker, type Track } from '../../../src/sim/sensors/tracker';
import type { RadarPlot } from '../../../src/sim/sensors/radar';
import type { BearingPlot } from '../../../src/sim/sensors/passive';
import { SENSOR_TUNING } from '../../../src/sim/sensors/tuning';
import { eTrackMode, eRangeSensor, eBearingSensor } from '../../../src/sim/sensors/enums';

const own = { x: 0, y: 0 };
/** A target 5,000 km east, moving north at 0.3 km/s. */
const truth = (time: number) => ({ x: 5_000, y: 0.3 * time });

function radarPlot(time: number): RadarPlot {
  const pos = truth(time);
  return {
    kind: eRangeSensor.Radar, objectId: 7, pos, radial: 0, errRadial: 0.01, amplitude: 1_010, perRcs: 1_000, bearing: Math.atan2(pos.y, pos.x), range: Math.hypot(pos.x, pos.y),
    errAlong: 1, errCross: 1, snr: 1_000, accuracy_km: 5, refinement: 1,
  };
}

function irPlot(time: number): BearingPlot {
  const pos = truth(time);
  return { kind: eBearingSensor.Ir, objectId: 7, bearing: Math.atan2(pos.y, pos.x), err: 0.5 * Math.PI / 180, radial: 0, origin: own, emitter: 'plume' };
}

function run(minutes: number, feed: (time: number) => { range?: boolean; bearing?: boolean }, tracker = createTracker(), from = 0): Track {
  for (let time = from; time <= minutes * 60; time += 10) {
    const { range, bearing } = feed(time);
    updateTracker(tracker, range ? [radarPlot(time)] : [], bearing ? [irPlot(time)] : [], time, own);
  }
  return tracker.tracks.find((track) => track.key === 7)!;
}

const error = (track: Track, time: number) => {
  const p = trackPosition(track, time)!;
  const q = truth(time);
  return Math.hypot(p.x - q.x, p.y - q.y);
};

test('a range sensor takes a contact from ACQ to TRK as its error converges', () => {
  const tracker = createTracker();
  const early = run(1, () => ({ range: true }), tracker);
  expect(trackMode(early, 60)).toBe(eTrackMode.Acquiring);
  const late = run(60, () => ({ range: true }), tracker, 70);
  expect(trackMode(late, 3_600)).toBe(eTrackMode.Tracking);
});

test('bearings alone keep a remembered contact in PSV and pull it across the line of sight', () => {
  const minutes = 40;
  // Radar for 20 minutes, then the target turns north-east and only its plume is seen.
  const turnAt = 20 * 60;
  const turned = (time: number) => (time < turnAt ? truth(time) : { x: 5_000 + 0.3 * (time - turnAt), y: 0.3 * time });
  const feed = (bearings: boolean) => {
    const tracker = createTracker();
    for (let time = 0; time <= minutes * 60; time += 10) {
      const pos = turned(time);
      const range = time < turnAt;
      const radar: RadarPlot[] = range ? [{ ...radarPlot(time), pos, bearing: Math.atan2(pos.y, pos.x), range: Math.hypot(pos.x, pos.y) }] : [];
      const ir: BearingPlot[] = bearings && !range ? [{ ...irPlot(time), bearing: Math.atan2(pos.y, pos.x) }] : [];
      updateTracker(tracker, radar, ir, time, own);
    }
    const track = tracker.tracks.find((item) => item.key === 7)!;
    const p = trackPosition(track, minutes * 60)!;
    const q = turned(minutes * 60);
    const bearingError = Math.abs(Math.atan2(p.y, p.x) - Math.atan2(q.y, q.x));
    return { track, bearingError };
  };
  const passive = feed(true);
  const dark = feed(false);
  expect(trackMode(passive.track, minutes * 60)).toBe(eTrackMode.Passive);
  expect(trackMode(dark.track, minutes * 60)).toBe(eTrackMode.DeadReckoning);
  // The plume keeps the estimate on the true bearing (within half a degree); dead reckoning drifts off it.
  expect(passive.bearingError).toBeLessThan(0.5 * Math.PI / 180);
  expect(passive.bearingError).toBeLessThan(dark.bearingError / 2);
});

test('a PSV contact whose error passes its distance becomes a bearing: the position says nothing, the bearing still does', () => {
  const tracker = createTracker();
  const track = run(5, () => ({ range: true }), tracker);
  let at = 0;
  for (let time = 310; time <= 3 * 3_600; time += 10) {
    const pos = trackPosition(track, time);
    const distance = pos ? Math.hypot(pos.x - own.x, pos.y - own.y) : 0;
    const coasting = time - 300 > SENSOR_TUNING.tracker.coast_s;
    if (pos && coasting && trackUncertainty(track, time) <= distance) expect(trackMode(track, time, own)).toBe(eTrackMode.Passive);
    updateTracker(tracker, [], [irPlot(time)], time, own);
    if (track.pos === null) {
      at = time;
      break;
    }
  }
  expect(at).toBeGreaterThan(0);
  expect(trackMode(track, at, own)).toBe(eTrackMode.Bearing);
  const q = truth(at);
  expect(Math.abs(track.bearing - Math.atan2(q.y, q.x))).toBeLessThan(0.5 * Math.PI / 180);
  // It stays a live bearing while the plume is seen.
  updateTracker(tracker, [], [irPlot(at + 600)], at + 600, own);
  expect(track.status).not.toBe('lost');
});

test('with nothing left a contact is a virtual target, kept past the old 2,000 km cut, a DATUM once it passes its distance, and forgotten after an hour', () => {
  const tracker = createTracker();
  const track = run(10, (time) => ({ range: time <= 300 }), tracker);
  expect(trackMode(track, 600, own)).toBe(eTrackMode.DeadReckoning);
  updateTracker(tracker, [], [], 3_000, own);
  expect(track.status).toBe('coasting');
  expect(trackUncertainty(track, 3_000)).toBeGreaterThan(2_000);
  // The true position stays inside the error the ship keeps for it.
  expect(error(track, 3_000)).toBeLessThan(trackUncertainty(track, 3_000));
  // Seen from 5,000 km it is still a direction (DR); seen from nearby, not even that (DATUM).
  expect(trackMode(track, 3_000, own)).toBe(eTrackMode.DeadReckoning);
  expect(trackMode(track, 3_000, { x: 4_000, y: 500 })).toBe(eTrackMode.Datum);
  updateTracker(tracker, [], [], 300 + SENSOR_TUNING.tracker.lost_s + 10, own);
  expect(track.status).toBe('lost');
});
