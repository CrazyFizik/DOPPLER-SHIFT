import { expect, test } from 'vitest';
import { duel, lockAndRefine, placedRound } from '../../fixtures/weapons';
import { encounterTime, stepEncounter } from '../../../src/sim/ship/encounter';
import { createSpaceShip, PlayerHelm, stockPds } from '../../../src/sim/ship/spaceShip';
import { eHitSide, eSection, eSide, eUnitStatus } from '../../../src/sim/ship/enums';
import { eObjectKind } from '../../../src/sim/sensors/enums';
import { eStreamPurpose } from '../../../src/sim/enums';

function crossing() {
  const trial = duel();
  trial.player.helm.s.pos = { x: -10_000, y: 0 };
  trial.raider.helm.s.pos = { x: 0, y: 0 };
  trial.raider.helm.s.vel = { x: 0, y: 0 };
  trial.raider.helm.s.heading = 0;
  stockPds(trial.player, 0);
  stockPds(trial.raider, 0);
  const round = placedRound(trial.encounter, trial.player.id, { x: -20, y: 0 }, 0);
  round.vel = { x: 40, y: 0 };
  round.armed = true;
  return { ...trial, round };
}

test('a fast stern approach bursts at first proximity entry, before crossing the hull', () => {
  const { encounter, player, raider, round } = crossing();
  stepEncounter(encounter, 1);
  expect(encounter.torpedoes).not.toContain(round);
  expect(raider.lastHit?.section).toBe(eSection.Stern);
  expect(round.pos.x).toBeCloseTo(-5, 10);
  const hit = encounter.combatReports.get(player.id)!.find(event => event.kind === 'hit')!;
  expect(hit.time).toBeCloseTo(0.375, 10);
  expect(encounter.detonations).toEqual([{ id: round.id, ownerId: player.id, homing: null,
    pos: { x: -5, y: 0 }, time: 0.375 }]);
});

test('one burst cannot damage a second ship crossed later outside its fragment field', () => {
  const { encounter, player, raider, round } = crossing();
  // The owner is eligible for fragments, but never trips its own proximity fuse.
  player.helm.s.pos = { x: 60, y: 0 };
  round.vel = { x: 120, y: 0 };
  stepEncounter(encounter, 1);
  expect(raider.weapons.hull).toBeLessThan(100);
  expect(player.weapons.hull).toBe(100);
  expect(round.pos.x).toBeCloseTo(-5, 10);
});

test('a moving target takes damage from its position at the shared burst time', () => {
  const { encounter, raider, round } = crossing();
  raider.helm.s.vel = { x: 40, y: 0 };
  round.vel = { x: 80, y: 0 };
  stepEncounter(encounter, 1);
  expect(raider.helm.s.pos.x).toBeCloseTo(40, 10);
  expect(round.pos.x).toBeCloseTo(10, 10);
  const damage = encounter.combatReports.get(raider.id)!.find(event => event.kind === 'damage');
  expect(damage?.kind === 'damage' && damage.side).toBe(eHitSide.Stern);
});

test('an armed round already inside proximity bursts at the start of the step', () => {
  const { encounter, raider, round } = crossing();
  round.pos = { x: -2, y: 0 };
  stepEncounter(encounter, 1);
  expect(round.pos).toEqual({ x: -2, y: 0 });
  expect(raider.lastHit?.section).toBe(eSection.Stern);
});

test('a crossing before launcher clearance cannot retrospectively trip the armed fuse', () => {
  const { encounter, player, raider, round } = crossing();
  player.helm.s.pos = { x: 0, y: 0 };
  raider.helm.s.pos = { x: 20, y: 0 };
  round.pos = { x: 0, y: 0 };
  round.vel = { x: 100, y: 0 };
  round.armed = false;
  stepEncounter(encounter, 1);
  expect(encounter.torpedoes).toContain(round);
  expect(round.armed).toBe(true);
  expect(raider.weapons.hull).toBe(100);
});

test('a genuine near miss bursts at closest approach outside the proximity sphere', () => {
  const { encounter, player, raider, round } = crossing();
  round.pos.y = 10;
  const hull = raider.units.hull.structure.hitPoints;
  stepEncounter(encounter, 1);
  expect(encounter.torpedoes).not.toContain(round);
  expect(round.pos).toEqual({ x: 0, y: 10 });
  expect(hull - raider.units.hull.structure.hitPoints).toBeCloseTo(62.5, 10);
  expect(encounter.combatReports.get(player.id)!.find(event => event.kind === 'hit')!.time).toBe(0.5);
});

test('a closest approach on a step boundary bursts when the next step opens', () => {
  const { encounter, round } = crossing();
  round.pos.y = 10;
  round.vel.x = 20;
  stepEncounter(encounter, 1);
  expect(encounter.torpedoes).toContain(round);
  stepEncounter(encounter, 1);
  expect(encounter.torpedoes).not.toContain(round);
  expect(round.pos).toEqual({ x: 0, y: 10 });
});

test('a rotating target uses its attitude at the burst, while its live state stays at the step end', () => {
  const { encounter, raider } = crossing();
  raider.helm.s.angVel = Math.PI / 2;
  stepEncounter(encounter, 1);
  expect(raider.helm.s.heading).toBeGreaterThan(Math.PI / 3);
  expect(raider.lastHit?.section).toBe(eSection.Stern);
});

test('a second moving ship takes fragments at the same time even if it ends outside the field', () => {
  const { encounter, player } = crossing();
  player.helm.s.pos = { x: -5, y: 100 };
  player.helm.s.vel = { x: 0, y: -200 };
  const hull = player.units.hull.structure.hitPoints;
  stepEncounter(encounter, 1);
  expect(player.helm.s.pos.y).toBeCloseTo(-100, 10);
  // At t = 0.375 s it is 25 km from the burst: 250 * (5 / 25)^2 = 10 points.
  expect(hull - player.units.hull.structure.hitPoints).toBeCloseTo(10, 10);
});

test('clearance arms the fuse in time for a later proximity entry in the same step', () => {
  const { encounter, player, raider, round } = crossing();
  player.helm.s.pos = { x: 0, y: 0 };
  raider.helm.s.pos = { x: 40, y: 0 };
  round.pos = { x: 0, y: 0 };
  round.vel = { x: 100, y: 0 };
  round.armed = false;
  stepEncounter(encounter, 1);
  expect(encounter.torpedoes).not.toContain(round);
  expect(round.pos.x).toBeCloseTo(35, 10);
  expect(player.weapons.hull).toBe(100);
});

test('the owner never trips its own armed proximity fuse', () => {
  const { encounter, player, raider, round } = crossing();
  player.helm.s.pos = { x: 0, y: 0 };
  raider.helm.s.pos = { x: 1_000, y: 0 };
  stepEncounter(encounter, 1);
  expect(encounter.torpedoes).toContain(round);
  expect(encounter.detonations).toEqual([]);
  expect(player.weapons.hull).toBe(100);
});

test.each([eObjectKind.Flare, eObjectKind.Chaff, eObjectKind.Asteroid] as const)('%s can trip the physical fuse before the intended ship', kind => {
  const { encounter, raider, round } = crossing();
  raider.helm.s.pos = { x: 100, y: 0 };
  encounter.environment.objects.push({ id: 1_000, kind, pos: { x: 0, y: 0 }, vel: { x: 0, y: 0 }, rcs: 1, ir: 1 });
  stepEncounter(encounter, 1);
  expect(round.pos.x).toBeCloseTo(-5, 10);
  expect(encounter.detonations).toHaveLength(1);
  expect(raider.weapons.hull).toBe(100);
});

test('a successful diffuse chaff pass uses cloud entry and keeps one fuse random draw', () => {
  const { encounter, player, raider, round } = crossing();
  raider.helm.s.pos = { x: 100, y: 0 };
  round.pos = { x: -30, y: 12 };
  round.vel.x = 60;
  for (let id = 1_000; id <= 1_001; id++) encounter.environment.objects.push({
    id, kind: eObjectKind.Chaff, pos: { x: 0, y: 0 }, vel: { x: 0, y: 0 }, rcs: 1, ir: 0, initial: 1, born: -1_000,
  });
  let draws = 0;
  encounter.streams.set(`${player.id}:${eStreamPurpose.Fuse}`, () => { draws++; return 0; });
  stepEncounter(encounter, 1);
  // Radius 20, y = 12: entry x = -sqrt(400 - 144) = -16.
  expect(round.pos).toEqual({ x: -16, y: 12 });
  expect(draws).toBe(1);
  expect(encounter.detonations).toHaveLength(1);
  expect(raider.weapons.hull).toBe(100);
});

test('a pass before arming cannot become a delayed near-miss burst on the next step', () => {
  const { encounter, player, raider, round } = crossing();
  player.helm.s.pos = { x: 0, y: 0 };
  raider.helm.s.pos = { x: 20, y: 0 };
  round.pos = { x: 0, y: 0 };
  round.vel = { x: 35, y: 0 };
  round.armed = false;
  stepEncounter(encounter, 1);
  stepEncounter(encounter, 1);
  expect(encounter.torpedoes).toContain(round);
  expect(encounter.detonations).toEqual([]);
  expect(raider.weapons.hull).toBe(100);
});

test('diffuse chaff candidates are tested in crossing order rather than object array order', () => {
  const { encounter, player, raider, round } = crossing();
  raider.helm.s.pos = { x: 1_000, y: 0 };
  round.pos = { x: -30, y: 12 };
  round.vel.x = 120;
  for (const [index, x] of [60, 0].entries()) encounter.environment.objects.push({
    id: 1_000 + index, kind: eObjectKind.Chaff, pos: { x, y: 0 }, vel: { x: 0, y: 0 }, rcs: 1, ir: 0, initial: 1, born: -1_000,
  });
  encounter.streams.set(`${player.id}:${eStreamPurpose.Fuse}`, () => 0);
  stepEncounter(encounter, 1);
  expect(round.pos).toEqual({ x: -16, y: 12 });
  expect(encounter.detonations).toHaveLength(1);
});

test('near-miss memory belongs to the approached ship, never to another opening ship', () => {
  const { encounter, raider, round } = crossing();
  raider.helm.s.pos = { x: 20, y: 10 };
  round.vel.x = 20;
  const other = createSpaceShip(3, { side: eSide.Red, hullNumber: 73 }, new PlayerHelm());
  other.helm.s.pos = { x: -20, y: 20 };
  stockPds(other, 0);
  encounter.ships.push(other);
  stepEncounter(encounter, 1);
  stepEncounter(encounter, 1);
  expect(encounter.torpedoes).toContain(round);
  expect(other.weapons.hull).toBe(100);
  stepEncounter(encounter, 1);
  expect(encounter.torpedoes).not.toContain(round);
  expect(round.pos).toEqual({ x: 20, y: 0 });
  expect(other.weapons.hull).toBe(100);
});

test.each([1, 1 / 60])('a straight crossing has the same proximity event with dt=%s', dt => {
  const { encounter, round } = crossing();
  for (let tick = 0; tick < 60 && encounter.torpedoes.length; tick++) stepEncounter(encounter, dt);
  expect(encounter.detonations).toHaveLength(1);
  expect(encounter.detonations[0].time).toBeCloseTo(0.375, 10);
  expect(round.pos.x).toBeCloseTo(-5, 10);
});

test('a newly launched round cannot fly or arm in the interval before its launch report', () => {
  const trial = duel();
  const track = lockAndRefine(trial);
  trial.player.helm.s.vel = { x: 100, y: 0 };
  trial.order({ kind: 'launch', track, tube: 0 });
  stepEncounter(trial.encounter, 1);
  const round = trial.encounter.torpedoes[0];
  const launch = trial.encounter.combatReports.get(trial.player.id)!.find(event => event.kind === 'launch')!;
  expect(round.launched).toBe(launch.time);
  expect(round.pos).toEqual(trial.player.helm.s.pos);
  expect(round.armed).not.toBe(true);
  // The real launch is followed by a controlled straight intercept in the next interval.
  const start = { ...round.pos };
  trial.player.helm.s.vel = { x: 0, y: 0 };
  trial.raider.helm.s.pos = { x: start.x + 40, y: start.y };
  trial.raider.helm.s.vel = { x: 0, y: 0 };
  stockPds(trial.raider, 0);
  round.vel = { x: 100, y: 0 };
  round.deltaVLeft = 0;
  stepEncounter(trial.encounter, 1);
  const hit = trial.encounter.combatReports.get(trial.player.id)!.find(event => event.kind === 'hit')!;
  expect(hit.time).toBeGreaterThanOrEqual(launch.time);
  expect(hit.time - launch.time).toBeCloseTo(0.35, 10);
  expect(hit.time).toBeLessThan(encounterTime(trial.encounter));
});

test('a reactor flash uses the moving observer position at the same burst time', () => {
  const { encounter, player, raider } = crossing();
  player.helm.s.pos = { x: -5, y: 100 };
  player.helm.s.vel = { x: 0, y: -200 };
  // An already failed drive turns the next real impact into the existing reactor loss path.
  raider.units.flight.mainEngine.condition = { status: eUnitStatus.Destroyed, health: -1 };
  stepEncounter(encounter, 1);
  expect(encounter.blasts).toHaveLength(1);
  expect(encounter.blasts[0]).toMatchObject({ pos: { x: 0, y: 0 }, time: 0.375 });
  const flash = encounter.combatReports.get(player.id)!.find(event => event.kind === 'blast');
  expect(flash?.kind === 'blast' && flash.bearing).toBeLessThan(0);
});
