import '../../fixtures/coldShips';
import { bridgeFixture } from '../../fixtures/sensors';
import { onWatchDuel, stepHunterDuel, contact, DECIDE_TICKS } from '../../fixtures/hunter';
import { expect, test } from 'vitest';
import { SIM_DT } from '../../../src/sim/clock';
import { SHIPS } from '../../../src/sim/blueprints';
import { createEncounter, emptyEnvironment, stepEncounter, TORPEDO_IDS } from '../../../src/sim/ship/encounter';
import { createDefaultFlight } from '../../../src/sim/ship/flightState';
import { applyOrder, createSpaceShip, PlayerHelm } from '../../../src/sim/ship/spaceShip';
import { shipView } from '../../../src/sim/ship/view';
import { eSide } from '../../../src/sim/ship/enums';
import { eEmitterKind, eStandardIdentity, eObjectKind, eTrackSource } from '../../../src/sim/sensors/enums';

test.each([false, true])('a distant ally firing on the same bearing cannot turn a local contact friendly, chaff %s', cloud =>
{
    const observer = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
    const ally = createSpaceShip(3, { side: eSide.Blue, hullNumber: 13 }, new PlayerHelm());
    const patrol = (id: number, x: number) =>
    {
        const ship = createSpaceShip(id, { side: eSide.Red, hullNumber: 20 + id, blueprint: SHIPS.swift }, new PlayerHelm());
        ship.helm.s.pos = { x, y: 0 };
        ship.helm.s.heading = Math.PI / 2;
        applyOrder(ship, { kind: 'radar', on: true });
        return ship;
    };
    ally.helm.s.pos = { x: 80_000, y: 0 };
    const environment = emptyEnvironment();
    const ships = [observer, ally];
    const key = cloud ? environment.nextId++ : 2;
    if (cloud)
    {
        environment.objects.push({ id: key, kind: eObjectKind.Chaff, pos: { x: 374, y: 0 },
            vel: { x: 0, y: 0 }, rcs: 0, ir: 0, initial: 90, born: 0, expires: 900 });
    }
    else ships.push(patrol(key, 2451));
    ships.push(patrol(4, 94_000));
    for (const ship of ships) applyOrder(ship, { kind: 'transponder', on: false });
    applyOrder(observer, { kind: 'radar', on: true });
    applyOrder(observer, { kind: 'fireControl', on: true });
    applyOrder(observer, { kind: 'jammer', on: true });
    applyOrder(observer, { kind: 'radarRange', km: 13_000 });
    const encounter = createEncounter(7, ships, environment);
    const local = () => observer.sensors.contacts.RecordByKey(key);
    const fired = cloud ? 10 : 150;
    for (let second = 1; second <= 300; second++)
    {
        const track = local();
        if (track?.pos && track.number !== observer.sensors.radar.lock)
            applyOrder(observer, { kind: 'lock', track: track.number });
        if (second === fired)
        {
            const far = ally.sensors.contacts.RecordByKey(4)!;
            applyOrder(ally, { kind: 'launch', tube: 1, track: far.number, reference: far.reference });
        }
        stepEncounter(encounter, 1);
        if (second > fired) expect(local()?.identity).not.toBe(eStandardIdentity.Friend);
    }
    expect(ally.Wcs.TotalLaunches).toBe(1);
    expect(local()?.nContacts).toBe(1);
    expect(local()?.iff ?? null).toBeNull();
    if (!cloud) expect(local()?.hull?.pennant).toBe('P22');
});

test('a distant launch cannot create an observation, position or pennant for a silent ship', () => {
  const shooter = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, createDefaultFlight(), new PlayerHelm());
  const observer = createSpaceShip(2, { side: eSide.Red, hullNumber: 72 }, createDefaultFlight(), new PlayerHelm());
  // Far enough that the shooter's radiators do not show on its IRST: the shooter is silent and cold.
  observer.helm.s.pos = { x: 40_000, y: 0 };
  shooter.transponder.Switch(false);
  // Supply the launcher's own passive observation. The other ship still sees no emitter.
  bridgeFixture(shooter).tracks = [contact(14, { key: 2, pos: { x: 4000, y: 0 }, emitter: eEmitterKind.Radar, sources: [eTrackSource.Esm] })];
  const encounter = createEncounter(1, [shooter, observer]);
  applyOrder(shooter, { kind: 'launch', track: 14 });
  for (let i = 0; i < 125 / SIM_DT; i++) stepEncounter(encounter, SIM_DT);
  expect(shooter.Wcs.TotalLaunches).toBe(1);
  const tracks = observer.sensors.contacts.Records;
  expect(tracks.some(t => t.key === shooter.id)).toBe(false);
  expect(tracks.filter(t => t.key >= TORPEDO_IDS).every(t => !t.iff && !t.lastIff)).toBe(true);
});

test('switching off a transponder leaves its earlier reply on the same continuous track', () => {
  const duel = onWatchDuel({ reaction_s: 0 });
  duel.playerHelm.push({ kind: 'radar', on: true });
  // The raider's weapons take the LOCK onto the player once they work up a shot (a probe may hold it first).
  const lockedOnPlayer = () => {
    const view = shipView(duel.raider, null, duel.encounter.tick * SIM_DT);
    return view.tracks.find(track => track.number === view.lock)?.iff?.pennant === 'F11';
  };
  for (let i = 0; i < 3_600 / SIM_DT && (i % DECIDE_TICKS !== 0 || !lockedOnPlayer()); ++i) stepHunterDuel(duel);
  const before = shipView(duel.raider, null, duel.encounter.tick * SIM_DT);
  const identified = before.tracks.find(track => track.number === before.lock);
  expect(identified?.iff?.pennant).toBe('F11');
  duel.playerHelm.push({ kind: 'transponder', on: false });
  for (let i = 0; i < 5 / SIM_DT; ++i) stepHunterDuel(duel);
  const after = shipView(duel.raider, null, duel.encounter.tick * SIM_DT);
  const contact = after.tracks.find(track => track.number === before.lock);
  expect(contact?.iff).toBeNull();
  expect(contact?.lastIff?.pennant).toBe('F11');
  expect(after.lock).toBe(before.lock);
});
