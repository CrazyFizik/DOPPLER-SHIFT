import { expect, test } from 'vitest';
import { DAMAGE_TUNING, applyShipDamage, loseShip, repairShip } from '../src/sim/ship/damage';
import { createEncounter, shipLost, stepEncounter, streamFor } from '../src/sim/ship/encounter';
import { createSpaceShip, PlayerHelm } from '../src/sim/ship/spaceShip';
import { eCrewStatus, eSection, eShipLoss, eSide } from '../src/sim/ship/enums';
import { eStreamPurpose } from '../src/sim/enums';

function trial(seed = 7) {
  const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
  ship.helm.s.heading = 0;
  const encounter = createEncounter(seed, [ship]);
  return { ship, encounter };
}

test.each([eShipLoss.Bow, eShipLoss.Reactor])('%s kills the full crew immediately through direct loseShip, once', loss => {
  const { ship, encounter } = trial();
  loseShip(ship, loss, 123.25);
  expect(ship.crew?.status).toBe('dead');
  expect(ship.crew?.resolvedAt).toBe(123.25);
  expect(ship.crew?.evacuationAt).toBeNull();
  shipLost(encounter, ship, loss, 123.25);
  const fragments = encounter.environment.objects.length;
  shipLost(encounter, ship, loss, 150);
  expect(encounter.environment.objects).toHaveLength(fragments);
  const reports = encounter.combatReports.get(ship.id)!;
  expect(reports.filter(event => event.kind === 'loss')).toHaveLength(1);
  expect(reports.filter(event => event.kind === 'crew-dead')).toMatchObject([
    { time: 123.25, count: ship.blueprint.payload.crew },
  ]);
  repairShip(ship);
  expect(ship.crew?.status).toBe('dead');
});

test('direct bow damage resolves crew death at the impact time without requiring an encounter callback', () => {
  const { ship, encounter } = trial();
  const points = ship.units.hull.structure.sections[eSection.Bow]!;
  const hit = applyShipDamage(ship, points, () => 1, { x: 10, y: 0 }, 42.75);
  expect(hit?.loss).toBe(eShipLoss.Bow);
  expect(ship.crew?.status).toBe('dead');
  expect(ship.crew?.resolvedAt).toBe(42.75);
  encounter.RestoreClock(60 * 50);
  stepEncounter(encounter, 1);
  expect(encounter.combatReports.get(ship.id)!.filter(event => event.kind === 'crew-dead')).toMatchObject([
    { time: 42.75, count: ship.blueprint.payload.crew },
  ]);
});

test.each([eShipLoss.Stern, eShipLoss.Split, eShipLoss.Derelict])('%s starts one guaranteed evacuation of the full complement', loss => {
  const { ship, encounter } = trial();
  loseShip(ship, loss, 100.25);
  shipLost(encounter, ship, loss, 100.25);
  expect(ship.crew?.status).toBe('evacuating');
  expect(ship.crew?.resolvedAt).toBeNull();
  const deadline = ship.crew?.evacuationAt!;
  expect(deadline).toBeGreaterThanOrEqual(400.25);
  expect(deadline).toBeLessThan(1_000.25);
  const countdowns = structuredClone(encounter.countdowns);
  shipLost(encounter, ship, loss, 200);
  expect(ship.crew?.evacuationAt).toBe(deadline);
  expect(encounter.countdowns).toEqual(countdowns);
  expect(encounter.combatReports.get(ship.id)!.filter(event => event.kind === 'crew-evacuation-started')).toMatchObject([
    { time: 100.25, count: ship.blueprint.payload.crew, evacuationAt: deadline },
  ]);
});

test.each([1, 1 / 60])('evacuation finishes at its scheduled time when a dt=%s step crosses the deadline', dt => {
  const { ship, encounter } = trial();
  shipLost(encounter, ship, eShipLoss.Derelict, 0);
  const deadline = ship.crew?.evacuationAt!;
  expect(Number.isFinite(deadline)).toBe(true);
  encounter.RestoreClock(Math.floor(deadline / dt) * dt * 60);
  stepEncounter(encounter, dt);
  expect(ship.crew?.status).toBe('evacuated');
  expect(ship.crew?.resolvedAt).toBe(deadline);
  stepEncounter(encounter, dt);
  expect(encounter.combatReports.get(ship.id)!.filter(event => event.kind === 'crew-evacuated')).toMatchObject([
    { time: deadline, count: ship.blueprint.payload.crew },
  ]);
  repairShip(ship);
  expect(ship.crew?.status).toBe('evacuated');
});

test('the encounter schedules a direct damage loss from its original time, without replaying RNG', () => {
  const { ship, encounter } = trial();
  const points = ship.units.hull.structure.sections[eSection.Stern]!;
  applyShipDamage(ship, points, () => 1, { x: -10, y: 0 }, 100.25);
  encounter.RestoreClock(60 * 200);
  stepEncounter(encounter, 1);
  expect(ship.crew?.status).toBe('evacuating');
  expect(ship.lossAt).toBe(100.25);
  expect(encounter.combatReports.get(ship.id)!.find(event => event.kind === 'crew-evacuation-started')?.time).toBe(100.25);
  const deadline = ship.crew?.evacuationAt;
  stepEncounter(encounter, 1);
  expect(ship.crew?.evacuationAt).toBe(deadline);
  expect(encounter.countdowns).toHaveLength(1);
});

test.each([eShipLoss.Stern, eShipLoss.Split])('%s reactor countdown remains independent after the crew evacuates', loss => {
  const { ship, encounter } = trial();
  shipLost(encounter, ship, loss, 0);
  const deadline = ship.crew?.evacuationAt!;
  expect(Number.isFinite(deadline)).toBe(true);
  const explosion = encounter.countdowns[0].at;
  expect(explosion).toBeGreaterThanOrEqual(1_800);
  expect(explosion).toBeLessThan(3_600);
  encounter.RestoreClock(Math.floor(deadline) * 60);
  stepEncounter(encounter, 1);
  expect(ship.crew?.status).toBe('evacuated');
  expect(encounter.countdowns).toHaveLength(1);
  encounter.RestoreClock(Math.floor(explosion) * 60);
  stepEncounter(encounter, 1);
  expect(encounter.blasts).toHaveLength(1);
  expect(ship.crew?.status).toBe('evacuated');
  expect(ship.crew?.resolvedAt).toBe(deadline);
  expect(encounter.combatReports.get(ship.id)!.filter(event => event.kind === 'crew-dead')).toEqual([]);
});

test('air loss starts evacuation at the instant the reserve runs out inside the step', () => {
  const { ship, encounter } = trial();
  ship.units.crew.habitat.Destroy();
  ship.SetAirReserve(ship.air, 1);
  ship.SetAirReserve(0.25 / DAMAGE_TUNING.airReserve_s);
  stepEncounter(encounter, 1);
  expect(ship.loss).toBe(eShipLoss.Derelict);
  expect(ship.lossAt).toBeCloseTo(0.25, 10);
  expect(ship.crew?.status).toBe('evacuating');
  expect(encounter.combatReports.get(ship.id)!.find(event => event.kind === 'crew-evacuation-started')?.time).toBeCloseTo(0.25, 10);
});

test('the evacuation draw is reproducible and does not consume the damage countdown stream', () => {
  const a = trial(21);
  const b = trial(21);
  const control = trial(21);
  const nextDamage = streamFor(control.encounter, control.ship.id, eStreamPurpose.Damage);
  const expectedBlast = 1_800 + 1_800 * nextDamage();
  shipLost(a.encounter, a.ship, eShipLoss.Stern, 0);
  shipLost(b.encounter, b.ship, eShipLoss.Stern, 0);
  expect(Number.isFinite(a.ship.crew.evacuationAt)).toBe(true);
  expect(a.ship.crew?.evacuationAt).toBe(b.ship.crew?.evacuationAt);
  expect(a.encounter.countdowns[0].at).toBe(expectedBlast);
  expect(streamFor(a.encounter, a.ship.id, eStreamPurpose.Damage)()).toBe(nextDamage());
});

test('repairing a living ship retains its crew aboard', () => {
  const { ship } = trial();
  ship.SetAirReserve(0.5);
  repairShip(ship);
  expect(ship.crew).toEqual({ status: eCrewStatus.Aboard, evacuationAt: null, resolvedAt: null });
});

test('direct damage without an explicit timestamp uses the current ship simulation time', () => {
  const { ship, encounter } = trial();
  stepEncounter(encounter, 10);
  applyShipDamage(ship, ship.units.hull.structure.sections[eSection.Bow]!, () => 1, { x: 10, y: 0 });
  expect(ship.crew.status).toBe(eCrewStatus.Dead);
  expect(ship.crew.resolvedAt).toBe(10);
  expect(ship.lossAt).toBe(10);
});

test.each([[0, 300], [0.5, 600], [0.9, 840]])('crew draw %s maps to a uniform evacuation deadline of %s seconds', (draw, expected) => {
  const { ship, encounter } = trial();
  let calls = 0;
  encounter.streams.set(`${ship.id}:${eStreamPurpose.Crew}`, () => { calls++; return draw; });
  shipLost(encounter, ship, eShipLoss.Derelict, 0);
  shipLost(encounter, ship, eShipLoss.Derelict, 1);
  expect(ship.crew.evacuationAt).toBe(expected);
  expect(calls).toBe(1);
  stepEncounter(encounter, 1_200);
  expect(ship.crew.status).toBe(eCrewStatus.Evacuated);
  expect(ship.crew.resolvedAt).toBe(expected);
  expect(encounter.combatReports.get(ship.id)!.find(event => event.kind === 'crew-evacuated')?.time).toBe(expected);
  expect(calls).toBe(1);
});

test('crew reports stay on the affected bridge and do not disclose another ship complement', () => {
  const { ship, encounter } = trial();
  const witness = createSpaceShip(2, { side: eSide.Red, hullNumber: 72 }, new PlayerHelm());
  encounter.Join(witness);
  shipLost(encounter, ship, eShipLoss.Derelict, 0);
  stepEncounter(encounter, 1_200);
  const crewReports = (id: number) => (encounter.combatReports.get(id) ?? []).filter(event => event.kind.startsWith('crew-'));
  expect(crewReports(ship.id)).toHaveLength(2);
  expect(crewReports(witness.id)).toEqual([]);
  expect(witness.crew.status).toBe(eCrewStatus.Aboard);
});
