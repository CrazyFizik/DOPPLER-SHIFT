import { expect, test } from 'vitest';
import { createEncounter, stepEncounter } from '../../../src/sim/ship/encounter';
import { applyOrder, createSpaceShip, PlayerHelm } from '../../../src/sim/ship/spaceShip';
import { eSide, eUnitStatus } from '../../../src/sim/ship/enums';
import { eRangeSensor } from '../../../src/sim/sensors/enums';
import { lockInterval } from '../../../src/sim/sensors/radar';
import { updateTracker } from '../../../src/sim/sensors/tracker';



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
