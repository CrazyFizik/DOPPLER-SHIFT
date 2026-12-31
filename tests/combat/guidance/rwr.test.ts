import { resumeRound } from '../../fixtures/weapons';
import { setFixtureEstimate } from '../../fixtures/sensors';
import { expect, test } from 'vitest';
import { SIM_DT } from '../../../src/sim/clock';
import { KESTREL_BLUEPRINT, SHIPS } from '../../../src/sim/blueprints';
import { createEncounter, stepEncounter } from '../../../src/sim/ship/encounter';
import { applyOrder, createSpaceShip, PlayerHelm } from '../../../src/sim/ship/spaceShip';
import { RadarBlueprints } from '../../../src/sim/sensors/catalog/RadarBlueprints';
import { eSide } from '../../../src/sim/ship/enums';
import { eStandardIdentity, eFireControlMode } from '../../../src/sim/sensors/enums';
import { eGuidanceMode } from '../../../src/sim/weapons/enums';
import { shipView } from '../../../src/sim/ship/view';
import { receiverLamps } from '../../../src/game/bridgeWarnings';
import { blueprint, lockAt } from '../../fixtures/fireControl';



test('three fire-control marks: FCR-150Ku 15,000 km (Swift), FCR-200Ku 20,000 km (Raven, Burevestnik), FCR-300Ku 30,000 km (Resolute)', () => {
  expect([RadarBlueprints.FireControl.fcr150Ku.range_km, RadarBlueprints.FireControl.fcr200Ku.range_km, RadarBlueprints.FireControl.fcr300Ku.range_km]).toEqual([15_000, 20_000, 30_000]);
  const fitted = Object.fromEntries(Object.entries(SHIPS).map(([key, bp]) => [key, `${bp.radar.id}/${bp.radar.fireControl.id}`]));
  expect(fitted).toEqual({ swift: 'nsr300L/fcr150Ku', pike: 'nsr400L/fcr200Ku', ravenIIB: 'nsr400L/fcr200Ku', burevestnik: 'nsr400L/fcr200Ku', sentinel: 'nsr600X/fcr300Ku', herald: 'nsr600X/fcr300Ku', trader: 'nsr400L/none', bogatyr: 'nsr400L/none' });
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
    [18_000, 'fcr150Ku', false], [18_000, 'fcr200Ku', true],
    [25_000, 'fcr200Ku', false], [25_000, 'fcr300Ku', true],
    [32_000, 'fcr300Ku', false],
  ] as const) {
    const { locker, target } = lockAt(range, mark);
    expect(locker.sensors.radar.lock !== null).toBe(locks);
    expect(target.rwr.lock).toBe(locks);
  }
});

test('a LOCK drops when the target leaves the fire-control range, and the warning goes out', () => {
  const { locker, target, encounter } = lockAt(19_000);
  expect(target.rwr.lock).toBe(true);
  // The track (our estimate) moves out past the FCR-200Ku's 20,000 km.
  const track = locker.sensors.contacts.Records.find((t) => t.key === target.id)!;
  setFixtureEstimate(track, { pos: { x: 21_000, y: 0 } });
  target.helm.s = { ...target.helm.s, pos: { x: 21_000, y: 0 } };
  stepEncounter(encounter, SIM_DT);
  expect(locker.sensors.radar.lock).toBeNull();
  expect(target.rwr.lock).toBe(false);
});

test('without its ESM receiver the target hears no LOCK, though it is held', () => {
  const { locker, target } = lockAt(15_000, 'fcr200Ku', false);
  expect(locker.sensors.radar.lock).not.toBeNull();
  expect(target.rwr.lock).toBe(false);
  expect(target.rwr.lockBearings).toHaveLength(0);
});

test('without its fire-control radar a ship cannot LOCK, though its search radar works', () => {
  const locker = createSpaceShip(1, { side: eSide.Red, hullNumber: 72, blueprint: blueprint('fcr200Ku') }, new PlayerHelm());
  locker.units.avionics.fireControl.SetSwitchedOff(true);
  applyOrder(locker, { kind: 'radar', on: true });
  applyOrder(locker, { kind: 'fireControl', on: true });
  expect(locker.sensors.radar.on).toBe(true);
  expect(locker.sensors.radar.fireControlOn).toBe(false);
});

test.each(['sarh', 'dual'] as const)('%s keeps ILLUM through a weak return and uses only fitted channels on loss', family => {
  const { locker, target, encounter, number } = lockAt(15_000);
  locker.Bay.Issue({ [family]: 1 });
  const view = () => shipView(locker, null, encounter.tick * SIM_DT, encounter.environment);
  expect(view().radar.fireControlMode).toBe(eFireControlMode.Track);
  for (let t = 0; t < 120 && !locker.units.avionics.fireControl.HasSolution; t++) stepEncounter(encounter, 1);
  expect(view().radar.fireControlReady).toBe(true);
  applyOrder(locker, { kind: 'launch', track: number, tube: 0 });
  stepEncounter(encounter, SIM_DT);
  let round = encounter.torpedoes[0];
  expect(round).toBeDefined();
  expect(round).toMatchObject({ seekerOn: true, mode: eGuidanceMode.SemiActive });
  expect(target.rwr.seeker).toBe(false);
  expect(view().radar.fireControlMode).toBe(eFireControlMode.Illuminate);
  expect(view().radar.illuminating).toBe(true);
  expect(target.rwr.launch).toBe(true);
  expect(target.rwr.lock).toBe(false);
  expect(target.rwr.launchBearings).toHaveLength(1);
  expect(target.rwr.lockBearings).toHaveLength(0);

  // Force the open receiver far outside acquisition range; support must not depend on a fix.
  round = resumeRound(encounter, round, { seekerOn: true, pos: { x: -100_000, y: 0 } });
  stepEncounter(encounter, SIM_DT);
  expect(round.homing).toBeNull();
  expect(round.mode).toBe(eGuidanceMode.SemiActive);
  expect(target.rwr.seeker).toBe(false);
  expect(target.rwr.launch).toBe(true);
  expect(view().radar.fireControlMode).toBe(eFireControlMode.Illuminate);

  locker.units.avionics.fireControl.SetSwitchedOff(true);
  stepEncounter(encounter, SIM_DT);
  expect(view().radar.fireControlMode).toBe(eFireControlMode.Off);
  expect(round.mode).toBe(family === 'dual' ? eGuidanceMode.Active : eGuidanceMode.SemiActive);
  expect(target.rwr.launchBearings).toHaveLength(0);
});

test('one LAUNCH lamp answers both radars that can guide a round: the illuminating ship and the round itself', () => {
  const { locker, target, encounter, number } = lockAt(15_000);
  const lamps = () => receiverLamps(shipView(target, null, encounter.tick * SIM_DT, encounter.environment));
  locker.Bay.Issue({ dual: 1 });
  for (let t = 0; t < 120 && !locker.units.avionics.fireControl.HasSolution; t++) stepEncounter(encounter, 1);
  expect(lamps()).toEqual({ signal: true, lock: true, launch: false });
  applyOrder(locker, { kind: 'launch', track: number, tube: 0 });
  stepEncounter(encounter, SIM_DT);
  expect(target.rwr.launch).toBe(true);
  expect(target.rwr.seeker).toBe(false);
  expect(lamps().launch).toBe(true);

  // The illumination stops. The round comes in on its own radar.
  const round = encounter.torpedoes[0];
  const at = target.helm.s.pos;
  locker.units.avionics.fireControl.SetSwitchedOff(true);
  resumeRound(encounter, round, { seekerOn: true, pos: { x: at.x - 60, y: at.y } });
  for (let t = 0; t < 10 && !target.rwr.seeker; t++) stepEncounter(encounter, SIM_DT);
  expect(target.rwr.launch).toBe(false);
  expect(target.rwr.seeker).toBe(true);
  expect(lamps().launch).toBe(true);
});

function twoBeams(scannerPosition: { x: number; y: number })
{
    const ships = [1, 2, 3].map(id => createSpaceShip(id,
        { side: eSide.Blue, hullNumber: 10 + id }, new PlayerHelm()));
    const [receiver, shooter, scanner] = ships;
    shooter.helm.s.pos = { x: 4_000, y: 0 };
    scanner.helm.s.pos = scannerPosition;
    for (const [i, ship] of ships.entries())
    {
        applyOrder(ship, { kind: 'channel', channel: i });
        applyOrder(ship, { kind: 'radar', on: true });
        applyOrder(ship, { kind: 'radarRange', km: 13_000 });
        applyOrder(ship, { kind: 'fireControl', on: true });
        applyOrder(ship, { kind: 'transponder', on: false });
    }
    const encounter = createEncounter(7, ships);
    let time = 0;
    const advance = (ticks: number) =>
    {
        for (let i = 0; i < ticks; i++) stepEncounter(encounter, 1);
        time += ticks;
    };
    const track = (ship: typeof shooter) => ship.sensors.contacts.RecordByKey(receiver.id)!.number;
    const seen = (ship: typeof shooter) => shipView(receiver, null, time).tracks.find(t =>
        t.number === receiver.sensors.contacts.RecordByKey(ship.id)?.number)!;
    advance(180);
    for (const ship of [shooter, scanner]) applyOrder(ship, { kind: 'lock', track: track(ship) });
    advance(40);
    return { receiver, shooter, scanner, track, seen, advance };
}

test('two beams on a shared bearing still warn without assigning the same emitter twice', () =>
{
    const { receiver, shooter, track, advance } = twoBeams({ x: 5_000, y: 0 });
    expect(receiver.rwr.lockBearings).toEqual([0, 0]);
    expect(receiver.rwr.lockReferences).toEqual([]);
    applyOrder(shooter, { kind: 'launch', track: track(shooter), tube: 0 });
    advance(10);
    expect(receiver.rwr).toMatchObject({ lock: true, launch: true, lockReferences: [], launchReferences: [] });
});

test('a friendly ICW attack and a separate STT have independent bearings and neither changes affiliation', () =>
{
    const { receiver, shooter, scanner, track, seen, advance } = twoBeams({ x: 0, y: 4_000 });
    expect(receiver.rwr.lockBearings).toHaveLength(2);
    expect(receiver.rwr.lockReferences).toEqual([seen(shooter).reference, seen(scanner).reference]);
    expect(receiver.rwr.launch).toBe(false);
    expect(seen(shooter)).toMatchObject({ identity: eStandardIdentity.Friend, hostileAction: false });
    applyOrder(shooter, { kind: 'launch', track: track(shooter), tube: 0 });
    advance(10);
    expect(receiver.rwr).toMatchObject({ lock: true, launch: true });
    expect(receiver.rwr.launchBearings).toEqual([0]);
    expect(receiver.rwr.lockBearings).toEqual([Math.PI / 2]);
    expect(receiver.rwr.lockReferences).toEqual([seen(scanner).reference]);
    expect(receiver.rwr.launchReferences).toEqual([seen(shooter).reference]);
    expect(seen(shooter)).toMatchObject({ identity: eStandardIdentity.Friend, hostileAction: true });
    expect(seen(scanner)).toMatchObject({ identity: eStandardIdentity.Friend, hostileAction: false });
    applyOrder(shooter, { kind: 'lock', track: null });
    advance(1);
    expect(receiver.rwr).toMatchObject({ lock: true, launch: false });
    expect(seen(shooter)).toMatchObject({ identity: eStandardIdentity.Friend, hostileAction: false });
});
