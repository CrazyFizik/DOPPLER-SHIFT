import { expect, test } from 'vitest';
import { createEncounter, Encounter, stepEncounter } from '../src/sim/ship/encounter';
import { eSide } from '../src/sim/ship/enums';
import { createSpaceShip, PlayerHelm } from '../src/sim/ship/spaceShip';
import { duel, placedRound } from './fixtures/weapons';

test('the encounter keeps one clock and canonical participation order after arrivals and departures', () => {
  const hull = (id: number) => createSpaceShip(id, { side: eSide.Blue, hullNumber: id }, new PlayerHelm());
  const late = hull(2);
  const world = createEncounter(91, [hull(3), hull(1)]);
  expect(world).toBeInstanceOf(Encounter);
  world.Join(late);
  expect(world.ships.map(s => s.id)).toEqual([1, 2, 3]);
  expect(() => world.Join(hull(2))).toThrow();
  world.Step(1);
  stepEncounter(world, 1 / 60);
  expect(world.tick).toBe(2);
  expect(world.timeTicks).toBe(61);
  world.Depart(late.id);
  world.Step(1);
  expect(world.snapshot.map(s => s.id)).toEqual([1, 3]);
});

test('captain telemetry is a frozen value without physical target identity', () => {
  const { encounter, player, raider } = duel();
  const round = placedRound(encounter, player.id, { x: 1_000, y: -400 }, 0, { vel: { x: 1, y: 0 } });
  let atOrder = -1;
  player.AssignController({ orders: ship => {
    atOrder = ship.OwnRounds[0].pos.x;
    return [];
  } });
  stepEncounter(encounter, 1);
  expect(atOrder).toBe(1_000);
  const snapshot = encounter.snapshot.find(s => s.id === round.id)!;
  expect(snapshot.pos.x).toBe(1_001);
  expect(Object.isFrozen(snapshot.pos)).toBe(true);
  expect(Object.isFrozen(encounter.snapshot)).toBe(true);
  const first = player.OwnRounds[0];
  expect(first.pos.x).toBe(1_001);
  expect(first).not.toHaveProperty('homing');
  expect(first).not.toHaveProperty('virtualSourceId');
  expect(Object.isFrozen(first.pos)).toBe(true);
  expect(raider.OwnRounds).toHaveLength(0);
  expect(() => raider.PublishTelemetry([first])).toThrow();
  stepEncounter(encounter, 1);
  expect(atOrder).toBe(1_001);
  expect(player.OwnRounds[0].pos.x).toBe(1_002);
  expect(first.pos.x).toBe(1_001);
});

test('departures do not discard a weapon or let a later arrival inherit its telemetry', () => {
  const { encounter, player, raider } = duel();
  const round = placedRound(encounter, player.id, { x: 2_000, y: -400 }, 0);
  encounter.Depart(player.id);
  expect(() => encounter.Join(createSpaceShip(player.id, { side: eSide.Blue, hullNumber: 4 }, new PlayerHelm()))).toThrow();
  const replacement = createSpaceShip(3, { side: eSide.Blue, hullNumber: 3 }, new PlayerHelm());
  encounter.Join(replacement);
  encounter.Step(1);
  expect(encounter.torpedoes).toContain(round);
  expect(raider.OwnRounds).toHaveLength(0);
  expect(replacement.OwnRounds).toHaveLength(0);
  expect(encounter.AllocateRoundId()).toBeGreaterThan(round.id);
});
