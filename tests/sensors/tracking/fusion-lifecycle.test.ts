import { expect, onTestFinished, test } from 'vitest';
import { SIM_DT } from '../../../src/sim/clock';
import { createRng } from '../../../src/sim/rng';
import { emptyEnvironment } from '../../../src/sim/ship/encounter';
import { stepEsm } from '../../../src/sim/sensors/passive';
import { createRadar, stepRadar, type RadarPlot } from '../../../src/sim/sensors/radar';
import { esmSnr } from '../../../src/sim/sensors/signature';
import { esmPowerOf } from '../../../src/sim/sensors/radarEquation';
import { RADARS } from '../../../src/sim/sensors/radarBlueprints';
import { createTracker, updateTracker } from '../../../src/sim/sensors/tracker';
import { SENSOR_TUNING } from '../../../src/sim/sensors/tuning';
import { REFERENCE_RADAR } from '../../fixtures/radar';
import { at, searching } from '../../fixtures/sensors';
import { eBearingFilter, eRangeSensor, eTrackSource } from '../../../src/sim/sensors/enums';



test('an active range measurement fuses into an existing ESM bearing contact without changing its number', () => {
  const own = at(1, 0, 0);
  // The corvette set as ESM hears it through its sidelobes: the strength the tracker expects of a
  // search radar at that range (§7.1), not the unit power of the ESM range tests.
  const target = at(2, 4_000, 0, searching(esmPowerOf(RADARS.mr25, false)));
  const tracker = createTracker();
  const random = createRng(7);
  for (let time = 0; time < 3; time++) updateTracker(tracker, [], stepEsm(own, [target], 1, random), time, own.pos);
  const number = tracker.tracks[0].number;
  expect(tracker.tracks[0].pos).toBeNull();
  const radar = { ...createRadar(0, REFERENCE_RADAR), on: true, channel: 1 };
  const plots = stepRadar(radar, own, [target], emptyEnvironment(), 1, SIM_DT, random);
  expect(plots.some(plot => plot.objectId === target.id)).toBe(true);
  updateTracker(tracker, plots, [], 3, own.pos);
  expect(tracker.tracks).toHaveLength(1);
  expect(tracker.tracks[0].number).toBe(number);
  expect(tracker.tracks[0].pos).not.toBeNull();
  expect(tracker.tracks[0].sources).toEqual(expect.arrayContaining([eTrackSource.Esm, eTrackSource.Radar]));
});

// Every bearing filter smooths a steady bearing below a third of one intercept's error.
test.each([[eBearingFilter.AlphaBetaGamma, () => 1 / 3], [eBearingFilter.Kalman, () => 1 / 3], [eBearingFilter.Imm, () => 1 / 3]])(
  'a bearing-only track turns smoothly: its bearing error shrinks with the smoothing time (%s)', (filter, ratio) => {
  const tuning = SENSOR_TUNING.tracker as { bearingFilter: eBearingFilter };
  const before = tuning.bearingFilter;
  tuning.bearingFilter = filter;
  onTestFinished(() => { tuning.bearingFilter = before; });
  const tracker = createTracker();
  const random = createRng(3);
  const emitter = at(2, 50_000, 0, searching());
  const own = at(1, 0, 0, { heading: 0 });
  const bearings: number[] = [];
  for (let k = 1; k <= 1200; k++) {
    updateTracker(tracker, [], stepEsm(own, [emitter], 1, random), k, own.pos);
    bearings.push(tracker.tracks[0].bearing);
  }
  const plotSigma = 2 * Math.PI / 180 / Math.sqrt(esmSnr(50_000, 1));
  const tail = bearings.slice(900);
  const rms = Math.sqrt(tail.reduce((sum, b) => sum + b * b, 0) / tail.length);
  expect(rms).toBeLessThan(plotSigma * ratio());
  const steps = tail.slice(1).map((b, i) => Math.abs(b - tail[i]));
  expect(Math.max(...steps)).toBeLessThan(plotSigma);
});

test('track numbers stay short: a new contact takes the smallest free number, never one a round in flight follows', () => {
  const tracker = createTracker();
  const plot = (objectId: number) => ({ kind: eRangeSensor.Radar as const, objectId, pos: { x: 100 * objectId, y: 0 }, radial: 0, errRadial: 0.01, amplitude: 20, perRcs: 10, bearing: 0,
    range: 100 * objectId, errAlong: 1, errCross: 1, snr: 10, accuracy_km: 1, refinement: 0.02 });
  updateTracker(tracker, [plot(1), plot(2), plot(3)], [], 0, { x: 0, y: 0 });
  expect(tracker.tracks.map((t) => t.number)).toEqual([1, 2, 3]);
  // Track 2 is gone: the next contact takes its number.
  tracker.tracks = tracker.tracks.filter((t) => t.number !== 2);
  updateTracker(tracker, [plot(4)], [], 1, { x: 0, y: 0 });
  expect(tracker.tracks.find((t) => t.key === 4)?.number).toBe(2);
  // A number our torpedo still follows is skipped.
  tracker.tracks = tracker.tracks.filter((t) => t.number !== 1);
  tracker.reserved = new Set([1]);
  updateTracker(tracker, [plot(5)], [], 2, { x: 0, y: 0 });
  expect(tracker.tracks.find((t) => t.key === 5)?.number).toBe(4);
});

test('a contact recovered before its old LOST entry expires keeps its new number and receives subsequent plots', () => {
  const tracker = createTracker();
  const origin = { x: 0, y: 0 };
  const plot: RadarPlot = {
    kind: eRangeSensor.Radar, objectId: 7, pos: { x: 4_000, y: 0 }, radial: 0, errRadial: 0.01, amplitude: 20, perRcs: 10, bearing: 0,
    range: 4_000, errAlong: 1, errCross: 1, snr: 10, accuracy_km: 1, refinement: 0.02,
  };
  // A steady echo long enough for TRK: only a tracked contact is remembered after its echo goes.
  const lostAt = SENSOR_TUNING.tracker.lost_s + 221;
  for (let time = 0; time <= 220; time += 10) updateTracker(tracker, [plot], [], time, origin);
  updateTracker(tracker, [], [], lostAt, origin);
  updateTracker(tracker, [plot], [], lostAt + 1, origin);
  expect(tracker.tracks.map(({ number, status }) => [number, status])).toEqual([[1, 'lost'], [2, 'tentative']]);

  const expiredAt = lostAt + SENSOR_TUNING.tracker.lostShown_s + 1;
  for (const time of [expiredAt - 120, expiredAt - 60, expiredAt]) updateTracker(tracker, [plot], [], time, origin);
  // Another echo elsewhere, outside the track's gates, starts a track of its own.
  updateTracker(tracker, [{ ...plot, objectId: 8, pos: { x: 0, y: 4_000 }, bearing: Math.PI / 2 }], [], expiredAt + 1, origin);
  expect(tracker.tracks.map(({ key, number, status }) => [key, number, status])).toEqual([[7, 2, 'confirmed'], [8, 1, 'tentative']]);
});
