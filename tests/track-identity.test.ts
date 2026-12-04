// A memory whose looks say nothing is there no longer takes plots, and the CMS keeps only so many
// memories (sensor-model §7.1). (What a track is comes from its evidence: classifier.test.ts.)
import { expect, test } from 'vitest';
import { createTracker, DROP_SCORE, trackMode, updateTracker, type Track } from '../src/sim/sensors/tracker';
import { SENSOR_TUNING } from '../src/sim/sensors/tuning';
import type { RadarPlot } from '../src/sim/sensors/radar';
import { eTrackMode, eRangeSensor, eTrackStatus } from '../src/sim/sensors/enums';

const own = { x: 0, y: 0 };
const truth = (time: number) => ({ x: 5_000, y: 0.3 * time });

function plot(time: number, objectId: number): RadarPlot {
  const pos = truth(time);
  return {
    kind: eRangeSensor.Radar, objectId, pos, radial: 0, errRadial: 0.01, amplitude: 1_010, perRcs: 1_000, bearing: Math.atan2(pos.y, pos.x), range: Math.hypot(pos.x, pos.y),
    errAlong: 1, errCross: 1, snr: 1_000, accuracy_km: 5, refinement: 1,
  };
}

function held(): { tracker: ReturnType<typeof createTracker>; track: Track; time: number } {
  const tracker = createTracker();
  let time = 0;
  for (; time <= 1_200; time += 10) updateTracker(tracker, [plot(time, 7)], [], time, own);
  const track = tracker.tracks.find((candidate) => candidate.key === 7 && candidate.status === eTrackStatus.Confirmed)!;
  return { tracker, track, time };
}

test('a memory whose score has run down takes no plot: the echo starts a new track', () => {
  const { tracker, track, time } = held();
  track.score = DROP_SCORE - 1;
  const lastRange = track.lastRange;
  updateTracker(tracker, [plot(time, 7)], [], time, own);
  expect(track.lastRange).toBe(lastRange);
  expect(tracker.tracks.some((other) => other !== track && other.key === 7 && other.lastRange === time)).toBe(true);
});

test('the CMS keeps only so many memories: the oldest DR goes first, a held track stays', () => {
  const tracker = createTracker();
  const limit = SENSOR_TUNING.tracker.memoryLimit;
  const at = (i: number, time: number) => ({ x: 5_000 + 400 * i, y: 0.3 * time });
  const plotOf = (i: number, time: number): RadarPlot => {
    const pos = at(i, time);
    return { ...plot(time, 100 + i), pos, bearing: Math.atan2(pos.y, pos.x), range: Math.hypot(pos.x, pos.y) };
  };
  const contacts = limit + 5;
  let time = 0;
  for (; time <= 1_200; time += 10) {
    // Contact i falls silent i·10 s before the others; contact 0 stays held throughout.
    const plots = Array.from({ length: contacts }, (_, i) => i).filter((i) => i === 0 || time < 1_000 - 4 * i).map((i) => plotOf(i, time));
    updateTracker(tracker, plots, [], time, own);
  }
  for (; time <= 1_600; time += 10) updateTracker(tracker, [plotOf(0, time)], [], time, own);
  const memories = tracker.tracks.filter((track) => [eTrackMode.DeadReckoning, eTrackMode.Datum, eTrackMode.Lost].includes(trackMode(track, time, own)));
  expect(memories.length).toBe(limit);
  expect(tracker.tracks.some((track) => track.key === 100 && trackMode(track, time, own) === eTrackMode.Tracking)).toBe(true);
  // The contacts that went silent first are the ones forgotten.
  expect(tracker.tracks.some((track) => track.key === 100 + contacts - 1)).toBe(false);
});
