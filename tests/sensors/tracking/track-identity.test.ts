// A memory whose looks say nothing is there no longer takes plots, and the CMS keeps only so many
// memories (sensor-model §7.1). (What a track is comes from its evidence: classifier.test.ts.)
import { expect, test } from 'vitest';
import { createTracker, DROP_SCORE, trackMode, updateTracker, type Track } from '../../../src/sim/sensors/tracker';
import { SENSOR_TUNING } from '../../../src/sim/sensors/tuning';
import type { RadarPlot } from '../../../src/sim/sensors/radar';
import { eTrackMode, eRangeSensor, eTrackStatus, eBearingSensor } from '../../../src/sim/sensors/enums';
import { thresholdFor } from '../../../src/sim/sensors/signature';
import { eFleetClass, eShipTypeCode, eSide } from '../../../src/sim/ship/enums';
import type { IffReply } from '../../../src/sim/ship/registry';

const own = { x: 0, y: 0 };
const truth = (time: number) => ({ x: 5_000, y: 0.3 * time });
const reply = (pennant: string): IffReply => ({
  name: pennant, pennant, side: eSide.Blue, fleetClass: eFleetClass.Corvette, prefix: eShipTypeCode.FS,
});
const bearing = (objectId: number, angle: number) => ({
  kind: eBearingSensor.Ir, objectId, emitter: 'plume' as const,
  bearing: angle, err: 0.001, radial: 0, origin: own,
});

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

test('a strong reacquired echo does not inherit an old weak noise track inside its wide gate', () => {
  const tracker = createTracker();
  const noise: RadarPlot = { ...plot(0, 7), objectId: null, snr: 3, perRcs: 1,
    amplitude: thresholdFor(SENSOR_TUNING.radar.pfa) + 4 };
  for (let time = 0; time <= 2; time++) updateTracker(tracker, [noise], [], time, own);
  const old = tracker.tracks[0];
  expect(old.status).toBe(eTrackStatus.Confirmed);
  const echo = { ...plot(100, 7), pos: { x: 5_300, y: 0 }, bearing: 0, range: 5_300, perRcs: 1,
    amplitude: 100_010, snr: 100_000 };
  updateTracker(tracker, [echo], [], 100, own);
  const reacquired = tracker.tracks.find(track => track.key === 7);
  expect(reacquired).toBeDefined();
  expect(reacquired).not.toBe(old);
  expect(old.key).toBeLessThan(0);
});

test('a later bearing fused into an established range track cannot steal its number', () => {
  const { tracker, track, time } = held();
  tracker.renumber(track, 8);
  const bearings = createTracker();
  const pos = truth(time);
  for (let t = time; t <= time + 4; t++) {
    updateTracker(bearings, [], [{ kind: eBearingSensor.Ir, objectId: 7, emitter: 'plume',
      bearing: Math.atan2(pos.y, pos.x), err: 0.01, radial: 0, origin: own }], t, own);
  }
  expect(bearings.tracks[0].status).toBe(eTrackStatus.Confirmed);
  tracker.addTrack(bearings.tracks[0]);
  updateTracker(tracker, [], [{ kind: eBearingSensor.Ir, objectId: 7, emitter: 'plume',
    bearing: Math.atan2(pos.y, pos.x), err: 0.01, radial: 0, origin: own }], time + 5, own);
  expect(tracker.tracks).toHaveLength(1);
  expect(track.number).toBe(8);
});

test('a stale range cannot donate its old identity to a newly heard bearing', () => {
  const { tracker, track, time } = held();
  tracker.renumber(track, 8);
  const heardAt = time + SENSOR_TUNING.tracker.coast_s + 30;
  const bearings = createTracker();
  const pos = truth(heardAt);
  const measurement = { kind: eBearingSensor.Ir, objectId: 9, emitter: 'plume' as const,
    bearing: Math.atan2(pos.y, pos.x), err: 0.01, radial: 0, origin: own };
  for (let t = heardAt; t <= heardAt + 4; t++) updateTracker(bearings, [], [measurement], t, own);
  const fresh = bearings.tracks[0];
  expect(fresh.status).toBe(eTrackStatus.Confirmed);
  tracker.addTrack(fresh);
  updateTracker(tracker, [], [measurement], heardAt + 5, own);
  expect(tracker.tracks).toContain(fresh);
  expect(tracker.tracks).toContain(track);
  expect(track.number).toBe(8);
});

test.each([5, 100])('range/bearing fusion is order-independent at %d km cross-range error', error => {
  const angle = 2 * Math.PI / 180;
  const run = (reverse: boolean) => {
    const tracker = createTracker();
    const bearings = [bearing(7, 0), bearing(8, angle)];
    for (let time = 0; time <= 5; time++) updateTracker(tracker, [], reverse ? [...bearings].reverse() : bearings, time, own);
    for (const track of tracker.tracks) {
      track.lastIff = reply(track.key === 7 ? 'F13' : 'F14');
      track.calls = { contact: true };
    }
    const plots: RadarPlot[] = [0, angle].map((direction, i) => ({
      ...plot(6, 7 + i), kind: eRangeSensor.Passive, bearing: direction, range: 1_000,
      pos: { x: 1_000 * Math.cos(direction), y: 1_000 * Math.sin(direction) },
      errAlong: 100, errCross: error,
    }));
    updateTracker(tracker, reverse ? [...plots].reverse() : plots, [], 6, own);
    return tracker.tracks;
  };
  const forward = run(false), reverse = run(true);
  expect(reverse).toEqual(forward);
  expect(forward.filter(track => track.lastIff).map(track => track.lastIff!.pennant).sort()).toEqual(['F13', 'F14']);
  expect(forward.filter(track => track.lastIff).every(track => track.calls?.contact)).toBe(true);
  expect(forward).toHaveLength(error === 5 ? 2 : 4);
});

test.each([false, true])('contradictory observed IFF identities cannot merge (ranged: %s)', ranged => {
  const tracker = createTracker();
  const other = createTracker();
  for (let time = 0; time <= 5; time++) {
    updateTracker(tracker, ranged ? [{ ...plot(time, 7), pos: { x: 1_000, y: 0 }, range: 1_000, bearing: 0 }] : [],
      ranged ? [] : [bearing(7, 0)], time, own);
    updateTracker(other, [], [bearing(8, 0)], time, own);
  }
  tracker.tracks[0].lastIff = reply('F13');
  const second = other.tracks[0];
  second.number = 2;
  second.lastIff = reply('F14');
  tracker.addTrack(second);
  updateTracker(tracker, [], [bearing(8, 0)], 6, own);
  expect(tracker.tracks).toHaveLength(2);
  expect(tracker.tracks.map(track => track.lastIff?.pennant).sort()).toEqual(['F13', 'F14']);
});

test('a supported contact retains its number and hostile-act evidence when its bearing gains range', () => {
  const tracker = createTracker();
  for (let time = 0; time <= 5; time++) updateTracker(tracker, [], [bearing(7, 0)], time, own);
  const number = tracker.tracks[0].number;
  tracker.tracks[0].hostileAct = 4;
  tracker.reserved = new Set([number]);
  updateTracker(tracker, [{ ...plot(6, 7), pos: { x: 1_000, y: 0 }, bearing: 0, range: 1_000 }], [], 6, own);
  expect(tracker.tracks).toHaveLength(1);
  expect(tracker.tracks[0].number).toBe(number);
  expect(tracker.tracks[0].hostileAct).toBe(4);
  expect(tracker.tracks[0].pos).not.toBeNull();
});

test('continuous bearings keep contact identity when radar range becomes meaningless', () => {
  const tracker = createTracker();
  const confirmed = new Set<Track>();
  const births: { time: number; number: number; key: number; ranged: boolean; lastRange: number }[] = [];
  for (let time = 0; time <= 2_400; time++) {
    const angle = time * 0.001;
    const pos = { x: 1_000 * Math.cos(angle), y: 1_000 * Math.sin(angle) };
    const range = time <= 900 && time % 30 === 0
      ? [{ ...plot(time, 7), pos, bearing: angle, range: 1_000 }] : [];
    const bearings = [7, 8].map((id, i) => ({
      kind: eBearingSensor.Ir, objectId: id, emitter: 'plume' as const,
      bearing: angle + i, err: 0.001, radial: 0, origin: own,
    }));
    updateTracker(tracker, range, bearings, time, own);
    for (const track of tracker.tracks) if (track.status === eTrackStatus.Confirmed) {
      if (!confirmed.has(track) && births.length < 8) births.push({ time, number: track.number, key: track.key, ranged: track.pos !== null, lastRange: track.lastRange });
      confirmed.add(track);
    }
  }
  expect(confirmed.size, JSON.stringify(births)).toBe(2);
  expect(tracker.tracks.filter(track => track.status === eTrackStatus.Confirmed)).toHaveLength(2);
  expect(tracker.tracks.every(track => track.pos === null)).toBe(true);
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
