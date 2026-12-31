import { fix, frame } from '../contacts/sample-looks';
import { expect, test } from 'vitest';
import { createEncounter, stepEncounter } from '../../../src/sim/ship/encounter';
import { applyOrder, createSpaceShip, PlayerHelm } from '../../../src/sim/ship/spaceShip';
import { eSide } from '../../../src/sim/ship/enums';
import { RadarControls } from '../../../src/sim/sensors/units/RadarControls';
import type { IRadarPlot } from '../../../src/sim/sensors/radar/RadarEcho';
import { SHIPS } from '../../../src/sim/blueprints';
import { DAMAGE_TUNING } from '../../../src/sim/ship/damageTuning';
import { wear } from '../../fixtures/faults';

test('frequent ESM bearings preserve the FCR velocity estimate on a silent transponder', () =>
{
    const observer = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11, blueprint: SHIPS.burevestnik }, new PlayerHelm());
    const target = createSpaceShip(2, { side: eSide.Red, hullNumber: 12, blueprint: SHIPS.swift }, new PlayerHelm());
    observer.helm.s.pos = { x: 0, y: 0 };
    target.helm.s.pos = { x: 4205, y: 0 };
    applyOrder(target, { kind: 'transponder', on: false });
    applyOrder(target, { kind: 'radar', on: true });
    const encounter = createEncounter(1, [observer, target]);
    applyOrder(observer, { kind: 'radar', on: true });
    applyOrder(observer, { kind: 'fireControl', on: true });
    applyOrder(observer, { kind: 'radarRange', km: 13000 });
    for (let i = 0; i < 240 && !observer.sensors.contacts.RecordByKey(target.id)?.pos; i++) stepEncounter(encounter, 1);
    const track = observer.sensors.contacts.RecordByKey(target.id)!.number;
    applyOrder(observer, { kind: 'lock', track });
    for (let i = 0; i < 120; i++) stepEncounter(encounter, 1);
    expect(observer.sensors.radar.lock).toBe(track);
    const estimate = observer.sensors.contacts.RecordByNumber(track)!;
    expect(Math.abs(estimate.vel.y)).toBeLessThan(0.1);
    expect(Math.sqrt(estimate.velocityVariance)).toBeLessThan(0.1);
});

/** One forced FC revisit of the same held target, with search and FC health controlled separately. */
function fireControlLook(searchHealth: number, fireControlHealth: number, searchPower?: number) {
  const owner = createSpaceShip(1, { side: eSide.Red, hullNumber: 72 }, new PlayerHelm());
  // Bind the ship's own contact stream before inserting the prepared observation.
  stepEncounter(createEncounter(3, [owner]), 1);
  const target = createSpaceShip(2, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
  if (searchPower !== undefined) owner.sensors.radar.spec = { ...owner.sensors.radar.spec, averagePower_kW: searchPower * owner.sensors.radar.spec.averagePower_kW };
  target.helm.s.pos = { x: 5_000, y: 0 };
  const units = owner.units.avionics;
  if (!searchHealth) units.radar.Destroy();
  if (fireControlHealth < 1) wear(units.fireControl);
  for (const unit of [units.esm, units.irst, units.pcl]) unit.Destroy();
  for (const time of [-2, -1, 0]) {
    const log = frame(time);
    fix(log, target.id, target.helm.s, { refinement: 0.02 });
    owner.sensors.contacts.Integrate(log.Looks, time, owner.helm.s, () => target.helm.s);
  }
  const track = owner.sensors.contacts.Records[0];
  applyOrder(owner, { kind: 'fireControl', on: true });
  applyOrder(owner, { kind: 'lock', track: track.number });
  owner.sensors.radar.lockPhase = RadarControls.LockInterval_s(owner.sensors.radar);
  stepEncounter(createEncounter(3, [owner, target]), 1);
  return owner.units.avionics.cms.Looks.map(look => look.Plot as IRadarPlot | null).find(plot => plot?.lock) ?? undefined;
}

test('a healthy fire-control receiver keeps measuring when the independent search radar is destroyed', () => {
  const healthy = fireControlLook(1, 1);
  const searchDestroyed = fireControlLook(0, 1);
  expect(healthy).toBeDefined();
  expect(searchDestroyed).toEqual(healthy);
});

test('fire-control receiver damage degrades its own echo even with an intact search radar', () => {
  const healthy = fireControlLook(1, 1)!;
  const share = DAMAGE_TUNING.damagedOutput;
  const damaged = fireControlLook(1, share)!;
  expect(damaged).toBeDefined();
  expect(damaged.snr).toBeCloseTo(healthy.snr * share, 8);
  expect(damaged.errRadial).toBeCloseTo(healthy.errRadial! / Math.sqrt(share), 8);
});

test('the same fire-control model keeps its echo power when the fitted search transmitter changes', () => {
  const fullSearch = fireControlLook(1, 1, 1);
  const lowPowerSearch = fireControlLook(1, 1, 0.25);
  expect(fullSearch).toBeDefined();
  expect(lowPowerSearch).toEqual(fullSearch);
});
