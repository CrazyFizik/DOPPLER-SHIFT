import { lockAt } from './fixtures/fireControl';
import { setFixtureEstimate } from './fixtures/sensors';
import { eAssessment, eObjectKind } from '../src/sim/sensors/enums';
import { combatFeedback } from '../src/game/combatFeedback';
import { expect, test } from 'vitest';
import { createSpaceShip, PlayerHelm } from '../src/sim/ship/spaceShip';
import { eSide } from '../src/sim/ship/enums';
import { resolveBurst } from '../src/sim/encounter/weaponPhases';
import { eStreamPurpose } from '../src/sim/enums';
import { duel, placedRound } from './fixtures/weapons';

test('one CMD field can touch the launcher and a neutral hull without acquiring either', () => {
  const { encounter, player, raider } = duel();
  const neutral = createSpaceShip(3, { side: eSide.Neutral, hullNumber: 3 }, new PlayerHelm());
  encounter.Join(neutral);
  for (const [ship, y] of [[player, 12], [neutral, -10], [raider, 0]] as const) {
    ship.Pds.Issue(0);
    ship.helm.s.pos = { x: 0, y };
    ship.helm.s.vel = { x: 0, y: 0 };
  }
  const round = placedRound(encounter, player.id, { x: -20, y: 0 }, 0, {
    type: 'cmd', seekerOn: true, vel: { x: 40, y: 0 }, armed: true,
  });
  const log: number[] = [];
  encounter.onDamage = (_, victim) => { log.push(victim.id); return false; };
  encounter.Step(1);
  const [event] = encounter.detonations;
  expect(event.homing).toBeNull();
  for (const ship of [player, raider, neutral]) {
    expect(ship.WeaponSignals).toHaveLength(1);
    expect(ship.WeaponSignals[0]).toMatchObject({ pos: event.pos, time: event.time, damaged: true,
      own: ship === player ? { weapon: 1, result: 'burst' } : null });
  }
  expect(event.affected).toEqual([player.id, raider.id, neutral.id]);
  expect(log).toEqual(event.affected);
  expect(Object.isFrozen(event.affected)).toBe(true);
  expect(round.Outcome?.time).toBe(event.time);
  expect(round.Outcome?.pos).toEqual(event.pos);
  const before = encounter.ships.map(s => s.Hull);
  for (const ship of encounter.ships) {
    encounter.streams.set(`${ship.id}:${eStreamPurpose.Damage}`, () => { throw new Error('Duplicate damage draw'); });
  }
  resolveBurst(encounter, round, new Map());
  expect(encounter.detonations).toHaveLength(1);
  expect(log).toEqual(event.affected);
  expect(encounter.ships.map(s => s.Hull)).toEqual(before);
  expect(round.ClaimBurst()).toBeNull();
});

test('a spent round keeps its own interval and attribution when the launcher has departed', () => {
  const { encounter, player, raider } = duel();
  raider.helm.s.pos = { x: 0, y: 0 };
  raider.helm.s.vel = { x: 0, y: 0 };
  const round = placedRound(encounter, player.id, { x: -20, y: 0 }, 0, {
    type: 'cmd', seekerOn: true, vel: { x: 40, y: 0 },
  });
  encounter.Depart(player.id);
  encounter.Step(1);
  expect(round.armed).toBe(true);
  expect(round.LastShipUpdate).toBeNull();
  expect(encounter.detonations[0]).toMatchObject({ ownerId: player.id, affected: [raider.id] });
  expect(raider.Hull).toBeLessThan(100);
});

test.each([
  [eSide.Blue, false, 'W01 HIT FRIENDLY'],
  [eSide.Neutral, false, 'W01 HIT NEUTRAL'],
  [eSide.Neutral, true, null],
  [eSide.Red, false, null],
] as const)('incident classification for %s with clearance %s leaves the burst call ambiguous', (side, cleared, notice) => {
  const { encounter, player } = duel();
  const target = createSpaceShip(3, { side, hullNumber: 32 }, new PlayerHelm());
  encounter.Join(target);
  target.helm.s.pos = { x: -50_000, y: -50_000 };
  target.helm.s.vel = { x: 0, y: 0 };
  placedRound(encounter, player.id, { x: -50_003, y: -50_000 }, 0, { armed: true });
  encounter.onDamage = () => cleared;
  encounter.Step(1);
  const calls = combatFeedback(encounter, player.id).filter(row => row.weapon === 1);
  expect(calls.map(row => row.text)).toEqual(notice ? [notice, 'W01 HIT'] : ['W01 HIT']);
  for (const row of encounter.combatReports.get(player.id) ?? []) {
    if (row.kind === 'collateral') expect(row).not.toHaveProperty('ship');
  }
});

test('identical burst reports and pictures give the same assessment with or without a hull inside the field', () => {
  function trial(realRange: number, burst: number, blind = false) {
    const { locker, target, encounter, number } = lockAt(3_000);
    target.Pds.Issue(0);
    locker.ApplyOrder({ kind: 'fireControl', on: false });
    locker.ApplyOrder({ kind: 'radar', on: false });
    if (blind) locker.Cms.SetSwitchedOff(true);
    const row = locker.sensors.contacts.RecordByNumber(number)!;
    setFixtureEstimate(row, { pos: { x: 3000, y: 0 }, vel: { x: 0, y: 0 }, uncertainty: 1 });
    target.helm.s.pos = { x: realRange, y: 0 };
    encounter.environment.objects.push({
      kind: eObjectKind.Chaff, id: encounter.environment.nextId++, born: 0, expires: 40,
      pos: { x: burst, y: 0 }, vel: { x: 0, y: 0 }, rcs: 0, ir: 0, initial: 5,
    });
    placedRound(encounter, locker.id, { x: burst - 1, y: 0 }, 0, {
      type: 'cmd', trackNumber: number, armed: true, vel: { x: 2, y: 0 },
    });
    encounter.Step(1);
    const [event] = encounter.detonations;
    expect(event).toBeDefined();
    expect(combatFeedback(encounter, locker.id).some(report => report.kind === 'hit')).toBe(true);
    return { exposed: event.affected.includes(target.id), assessment: row.assessment ?? null };
  }
  expect(trial(3010, 3000)).toEqual({ exposed: true, assessment: eAssessment.Hit });
  expect(trial(3600, 3000)).toEqual({ exposed: false, assessment: eAssessment.Hit });
  expect(trial(3610, 3600)).toEqual({ exposed: true, assessment: null });
  expect(trial(3010, 3000, true)).toEqual({ exposed: true, assessment: null });
});
