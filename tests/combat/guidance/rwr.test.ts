import { expect, test } from 'vitest';
import { SIM_DT } from '../../../src/sim/clock';
import { KESTREL_BLUEPRINT, SHIPS } from '../../../src/sim/blueprints';
import { stepEncounter } from '../../../src/sim/ship/encounter';
import { applyOrder, createSpaceShip, PlayerHelm } from '../../../src/sim/ship/spaceShip';
import { FIRE_CONTROL } from '../../../src/sim/sensors/radarBlueprints';
import { eUnitStatus, eSide } from '../../../src/sim/ship/enums';
import { eFireControlMode } from '../../../src/sim/sensors/enums';
import { eGuidanceMode } from '../../../src/sim/weapons/enums';
import { shipView } from '../../../src/sim/ship/view';
import { blueprint, lockAt } from '../../fixtures/fireControl';



test('three fire-control marks: Mk I 15,000 km (Swift), Mk II 20,000 km (Raven, Burevestnik), Mk III 30,000 km (Resolute)', () => {
  expect([FIRE_CONTROL.mk1.range_km, FIRE_CONTROL.mk2.range_km, FIRE_CONTROL.mk3.range_km]).toEqual([15_000, 20_000, 30_000]);
  const fitted = Object.fromEntries(Object.entries(SHIPS).map(([key, bp]) => [key, `${bp.radar.id}/${bp.radar.fireControl.id}`]));
  expect(fitted).toEqual({ swift: 'mr20/mk1', pike: 'mr20/mk2', burevestnik: 'mr25/mk2', sentinel: 'mr30/mk3', trader: 'mr25/none', bogatyr: 'mr25/none' });
  // Burevestnik's search and fire-control radars together.
  expect(KESTREL_BLUEPRINT.radar.mass_t + KESTREL_BLUEPRINT.radar.fireControl.mass_t).toBe(6);
});

test('a LOCK within the fire-control range lights the target RWR, with the bearing to the locker', () => {
  const { locker, target, number } = lockAt(15_000);
  expect(locker.sensors.radar.lock).toBe(number);
  expect(target.rwr.lock).toBe(true);
  expect(target.rwr.lockBearings).toHaveLength(1);
  expect(Math.abs(Math.cos(target.rwr.lockBearings[0]) + 1)).toBeLessThan(1e-6);
  // A LOCK alone is no launch.
  expect(target.rwr.launch).toBe(false);
  expect(target.rwr.seeker).toBe(false);
});

test('no LOCK beyond the mark\'s range, so no warning: each mark reaches as far as its range', () => {
  for (const [range, mark, locks] of [
    [18_000, 'mk1', false], [18_000, 'mk2', true],
    [25_000, 'mk2', false], [25_000, 'mk3', true],
    [32_000, 'mk3', false],
  ] as const) {
    const { locker, target } = lockAt(range, mark);
    expect(locker.sensors.radar.lock !== null).toBe(locks);
    expect(target.rwr.lock).toBe(locks);
  }
});

test('a LOCK drops when the target leaves the fire-control range, and the warning goes out', () => {
  const { locker, target, encounter } = lockAt(19_000);
  expect(target.rwr.lock).toBe(true);
  // The track (our estimate) moves out past the Mk II's 20,000 km.
  const track = locker.sensors.tracker.tracks.find((t) => t.key === target.id)!;
  track.pos = { x: 21_000, y: 0 };
  target.helm.s = { ...target.helm.s, pos: { x: 21_000, y: 0 } };
  stepEncounter(encounter, SIM_DT);
  expect(locker.sensors.radar.lock).toBeNull();
  expect(target.rwr.lock).toBe(false);
});

test('without its ESM receiver the target hears no LOCK, though it is held', () => {
  const { locker, target } = lockAt(15_000, 'mk2', false);
  expect(locker.sensors.radar.lock).not.toBeNull();
  expect(target.rwr.lock).toBe(false);
  expect(target.rwr.lockBearings).toHaveLength(0);
});

test('without its fire-control radar a ship cannot LOCK, though its search radar works', () => {
  const locker = createSpaceShip(1, { side: eSide.Red, hullNumber: 72, blueprint: blueprint('mk2') }, new PlayerHelm());
  locker.units.avionics.fireControl.condition = { status: eUnitStatus.Offline, health: 0 };
  applyOrder(locker, { kind: 'radar', on: true });
  applyOrder(locker, { kind: 'fireControl', on: true });
  expect(locker.sensors.radar.on).toBe(true);
  expect(locker.sensors.radar.fireControlOn).toBe(false);
});

test('TRACK becomes ILLUM at launch and stays red while the opened semi-active seeker searches', () => {
  const { locker, target, encounter, number } = lockAt(15_000);
  const view = () => shipView(locker, null, encounter.tick * SIM_DT, encounter.environment, encounter.torpedoes);
  expect(view().radar.fireControlMode).toBe(eFireControlMode.Track);
  applyOrder(locker, { kind: 'launch', track: number, tube: 0 });
  stepEncounter(encounter, SIM_DT);
  const round = encounter.torpedoes[0];
  expect(round).toBeDefined();
  expect(round.seekerOn).toBe(false);
  expect(view().radar.fireControlMode).toBe(eFireControlMode.Illuminate);
  expect(view().radar.illuminating).toBe(true);
  expect(target.rwr.launchBearings).toHaveLength(1);
  expect(target.rwr.lockBearings).toHaveLength(0);

  // Force the open receiver far outside acquisition range; support must not depend on a fix.
  round.seekerOn = true;
  round.pos = { x: -100_000, y: 0 };
  stepEncounter(encounter, SIM_DT);
  expect(round.homing).toBeNull();
  expect(round.mode).toBe(eGuidanceMode.Active);
  expect(target.rwr.launch).toBe(true);
  expect(view().radar.fireControlMode).toBe(eFireControlMode.Illuminate);

  locker.units.avionics.fireControl.condition = { status: eUnitStatus.Offline, health: 0 };
  stepEncounter(encounter, SIM_DT);
  expect(view().radar.fireControlMode).toBe(eFireControlMode.Off);
  expect(target.rwr.launchBearings).toHaveLength(0);
});
