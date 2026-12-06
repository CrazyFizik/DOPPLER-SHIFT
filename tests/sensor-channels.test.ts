import { expect, test } from 'vitest';
import { createEncounter, stepEncounter } from '../src/sim/ship/encounter';
import { applyOrder, createSpaceShip, PlayerHelm } from '../src/sim/ship/spaceShip';
import { eSide, eUnitStatus } from '../src/sim/ship/enums';
import { eRangeSensor, eTrackSource } from '../src/sim/sensors/enums';
import { lockInterval } from '../src/sim/sensors/radar';
import type { RadarPlot } from '../src/sim/sensors/radar';
import { updateTracker } from '../src/sim/sensors/tracker';
import { createTracker } from '../src/sim/sensors/tracker';
import { thresholdFor } from '../src/sim/sensors/signature';
import { SENSOR_TUNING } from '../src/sim/sensors/tuning';

/** One forced FC revisit of the same held target, with search and FC health controlled separately. */
function fireControlLook(searchHealth: number, fireControlHealth: number, searchPower?: number) {
  const owner = createSpaceShip(1, { side: eSide.Red, hullNumber: 72 }, new PlayerHelm());
  const target = createSpaceShip(2, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
  if (searchPower !== undefined) owner.sensors.radar.spec = { ...owner.sensors.radar.spec, averagePower_kW: searchPower * owner.sensors.radar.spec.averagePower_kW };
  target.helm.s.pos = { x: 5_000, y: 0 };
  const units = owner.units.avionics;
  units.radar.condition = { status: searchHealth > 0 ? eUnitStatus.Online : eUnitStatus.Destroyed, health: searchHealth };
  units.fireControl.condition = {
    status: fireControlHealth < 1 ? eUnitStatus.Damaged : eUnitStatus.Online, health: fireControlHealth,
  };
  for (const unit of [units.esm, units.irst, units.pcl]) unit.condition = { status: eUnitStatus.Destroyed, health: -1 };
  // The damage control party is busy with the RCS, so a failed fire-control radar keeps working.
  owner.units.flight.rcs.condition = { status: eUnitStatus.Damaged, health: 0.9, failedAt: 0 };
  updateTracker(owner.sensors.tracker, [{
    kind: eRangeSensor.Radar, objectId: target.id, pos: { ...target.helm.s.pos }, radial: 0,
    errRadial: 0.01, amplitude: 1_010, perRcs: 1_000, bearing: 0, range: 5_000,
    errAlong: 1, errCross: 1, snr: 1_000, accuracy_km: 1, refinement: 0.02,
  }], [], 0, owner.helm.s.pos);
  const track = owner.sensors.tracker.tracks[0];
  applyOrder(owner, { kind: 'fireControl', on: true });
  applyOrder(owner, { kind: 'lock', track: track.number });
  owner.sensors.radar.lockPhase = lockInterval(owner.sensors.radar);
  stepEncounter(createEncounter(3, [owner, target]), 1);
  return [...owner.sensors.tracker.associated.keys()].find(plot => plot.lock);
}

test('a healthy fire-control receiver keeps measuring when the independent search radar is destroyed', () => {
  const healthy = fireControlLook(1, 1);
  const searchDestroyed = fireControlLook(0, 1);
  expect(healthy).toBeDefined();
  expect(searchDestroyed).toEqual(healthy);
});

test('fire-control receiver damage degrades its own echo even with an intact search radar', () => {
  const healthy = fireControlLook(1, 1)!;
  const damaged = fireControlLook(1, 0.25)!;
  expect(damaged).toBeDefined();
  expect(damaged.snr).toBeCloseTo(healthy.snr * 0.25, 8);
  expect(damaged.errRadial).toBeCloseTo(healthy.errRadial! * 2, 8);
});

test('the same fire-control model keeps its echo power when the fitted search transmitter changes', () => {
  const fullSearch = fireControlLook(1, 1, 1);
  const lowPowerSearch = fireControlLook(1, 1, 0.25);
  expect(fullSearch).toBeDefined();
  expect(lowPowerSearch).toEqual(fullSearch);
});

test('restoring the CMS cannot replay an old bright IR integration as a new observation', () => {
  const owner = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
  const target = createSpaceShip(2, { side: eSide.Red, hullNumber: 72 }, new PlayerHelm());
  target.helm.s.pos = { x: 1_000, y: 0 };
  const world = createEncounter(7, [owner, target]);
  for (let second = 0; second < 4; second++) stepEncounter(world, 1);
  const track = owner.sensors.tracker.tracks.find(candidate => candidate.key === target.id)!;
  expect(track.sourceSeen[eTrackSource.Infrared]).toBe(4);
  owner.units.avionics.cms.condition = { status: eUnitStatus.Offline, health: 0 };
  target.helm.s.pos = { x: 1_000_000, y: 0 };
  stepEncounter(world, 1);
  expect(owner.sensors.irst.spots.size).toBe(0);
  owner.units.avionics.cms.condition = { status: eUnitStatus.Online, health: 1 };
  stepEncounter(world, 1);
  expect(track.sourceSeen[eTrackSource.Infrared]).toBe(4);
  expect(Number.isFinite(track.bearing)).toBe(true);
});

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
