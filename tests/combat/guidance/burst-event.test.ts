import { expect, test } from 'vitest';
import { duel, lockAndRefine, placedRound } from '../../fixtures/weapons';
import { encounterTime, stepEncounter } from '../../../src/sim/ship/encounter';
import { createSpaceShip, PlayerHelm, stockPds } from '../../../src/sim/ship/spaceShip';
import { eCrewStatus, eHitSide, eSection, eShipLoss, eSide } from '../../../src/sim/ship/enums';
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
  const hull = raider.units.hull.structure.integrity;
  stepEncounter(encounter, 1);
  expect(encounter.torpedoes).not.toContain(round);
  expect(round.pos).toEqual({ x: 0, y: 10 });
  expect(hull - raider.units.hull.structure.integrity).toBeCloseTo(25, 10);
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
  const hull = player.units.hull.structure.integrity;
  stepEncounter(encounter, 1);
  expect(player.helm.s.pos.y).toBeCloseTo(-100, 10);
  // At t = 0.375 s it is 25 km from the burst: 100 * (5 / 25)^2 = 4 points.
  expect(hull - player.units.hull.structure.integrity).toBeCloseTo(4, 10);
});

test('clearance arms the fuse in time for a later proximity entry in the same step', () => {
  const { encounter, player, raider, round } = crossing();
  player.helm.s.pos = { x: 0, y: 0 };
  raider.helm.s.pos = { x: 70, y: 0 };
  round.pos = { x: 0, y: 0 };
  round.vel = { x: 100, y: 0 };
  round.armed = false;
  stepEncounter(encounter, 1);
  expect(encounter.torpedoes).not.toContain(round);
  expect(round.pos.x).toBeCloseTo(65, 10);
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

test('a zero draw trips the fuse at cloud entry and consumes only one draw', () => {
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

function diffusePass(draw: number, drift = 0) {
  const trial = crossing();
  const { encounter, player, raider, round } = trial;
  raider.helm.s.pos.x = 1_000;
  round.pos = { x: -30, y: 12 };
  round.vel.x = 60 + drift;
  encounter.environment.objects.push({
    id: 1_000, kind: eObjectKind.Chaff, pos: { x: 0, y: 0 }, vel: { x: drift, y: 0 },
    rcs: 1, ir: 0, initial: 1, born: -1_000,
  });
  encounter.streams.set(`${player.id}:${eStreamPurpose.Fuse}`, () => draw);
  return trial;
}

test.each([0, -60])('diffuse chaff counts only the 32 km relative chord at drift %s km/s', drift => {
  // The chord spans x = -16 to +16. Its fuse probability is 1 - exp(-22 * 32 / (pi * 400)).
  for (const draw of [0.42, 0.43]) {
    const { encounter } = diffusePass(draw, drift);
    stepEncounter(encounter, 1);
    expect(encounter.detonations).toHaveLength(draw === 0.42 ? 1 : 0);
  }
});

test('arming halfway through a chaff cloud leaves 16 km of exposure', () => {
  for (const draw of [0.24, 0.25]) {
    const { encounter, round, player } = diffusePass(draw);
    round.armed = false;
    player.helm.s.pos = { x: -50, y: 12 };
    stepEncounter(encounter, 1);
    expect(encounter.detonations).toHaveLength(draw === 0.24 ? 1 : 0);
    // The exposure starts at x = 0. The draw trips the fuse after −ln(0.76) × π × 20² / 22 km.
    if (draw === 0.24) expect(round.pos.x).toBeCloseTo(15.67579597, 7);
  }
});

test('a 6 km/s chaff crossing bursts after an earlier hull hit even though the cloud was entered first', () => {
  const { encounter, player, round } = diffusePass(0.05);
  encounter.environment.objects[0].expires = 7_289;
  round.pos.x = -16;
  round.vel.x = 6;
  const other = placedRound(encounter, player.id, { x: 992, y: 0 }, 0);
  other.armed = true;
  other.launchNumber = 2;
  other.vel.x = 10;
  stepEncounter(encounter, 1);
  expect(encounter.detonations.map(event => event.id)).toEqual([other.id, round.id]);
  expect(encounter.detonations[0].time).toBeCloseTo(0.3, 10);
  // Integrate the fading return exp(−(1000 + t) / 3600) at radius 20 km until the draw is reached.
  expect(encounter.detonations[1].time).toBeCloseTo(0.6447224, 4);
});

test('the growing edge first reaches the round at the actual crossing time', () => {
  const { encounter, round } = diffusePass(0);
  encounter.environment.objects[0].born = -300;
  round.pos = { x: -12.015, y: 0 };
  round.vel.x = 6;
  stepEncounter(encounter, 1);
  // At half a second both separation and radius are 9.015 km.
  expect(encounter.detonations[0].time).toBeCloseTo(0.5, 8);
});

test('the fuse carries exposure through the radius cap without a second roll', () => {
  // The cloud expands from 19.985 to 20 km in 0.5 s, then holds its radius for the next 0.25 s.
  const exposure = 22 * 6 / Math.PI * (0.5 / (19.985 * 20) + 0.25 / 400);
  const { encounter, player, round } = diffusePass(0);
  encounter.environment.objects[0].born = -19.985 / 0.03;
  round.pos = { x: -19, y: 0 };
  round.vel.x = 6;
  let draws = 0;
  encounter.streams.set(`${player.id}:${eStreamPurpose.Fuse}`, () => { draws++; return -Math.expm1(-exposure); });
  stepEncounter(encounter, 1);
  expect(encounter.detonations[0].time).toBeCloseTo(0.75, 5);
  expect(draws).toBe(1);
});

test('a kit released at the end of a step cannot trip a round that already passed its launcher', () => {
  const { encounter, player, raider, round } = crossing();
  player.helm.s.pos.x = 0;
  raider.helm.s.pos.x = 1_000;
  player.ew.pendingDrops = 1;
  stepEncounter(encounter, 1);
  expect(encounter.environment.objects.map(object => object.kind)).toEqual([eObjectKind.Chaff, eObjectKind.Flare]);
  expect(encounter.torpedoes).toContain(round);
  expect(encounter.detonations).toEqual([]);
});

test('a cloud expiring midway through a step contributes only its first 16 km of exposure', () => {
  // At one tenth of peak strength, half the chord gives a 2.76% burst chance and the full chord 5.45%.
  for (const draw of [0.02, 0.04]) {
    const { encounter } = diffusePass(draw);
    const cloud = encounter.environment.objects[0];
    cloud.born = -8_288.5;
    cloud.expires = 0.5;
    cloud.rcs = 0.1;
    stepEncounter(encounter, 1);
    expect(encounter.environment.objects).not.toContain(cloud);
    expect(encounter.detonations).toHaveLength(draw === 0.02 ? 1 : 0);
    if (draw === 0.02) expect(encounter.detonations[0].time).toBeLessThan(0.5);
  }
});

test('a second overlapping cloud can trip the fuse before the first cloud reaches its draw', () => {
  const { encounter, player, round } = diffusePass(0);
  encounter.environment.objects.unshift({ ...encounter.environment.objects[0], id: 1_001, pos: { x: 7, y: 0 } });
  let draws = 0;
  encounter.streams.set(`${player.id}:${eStreamPurpose.Fuse}`, () => draws++ === 0 ? 0.4 : 0.05);
  stepEncounter(encounter, 1);
  // The first cloud would burst at x ≈ 13.18. The second starts at x = −9.
  expect(round.pos.x).toBeCloseTo(-9 - Math.log1p(-0.05) * Math.PI * 400 / 22, 7);
  expect(draws).toBe(2);
});

test('a diffuse crossing can trip the fuse before it reaches the dense core', () => {
  for (const draw of [0.1, 0.9]) {
    const { encounter, round } = diffusePass(draw);
    round.pos.y = 0;
    stepEncounter(encounter, 1);
    const trigger = -20 - Math.log1p(-draw) * Math.PI * 400 / 22;
    expect(round.pos.x).toBeCloseTo(Math.min(trigger, -5), 7);
  }
});

test('a co-moving round and a tangent pass have no diffuse chaff exposure', () => {
  const coMoving = diffusePass(0, 6);
  coMoving.round.pos.x = 0;
  coMoving.round.vel.x = 6;
  const tangent = diffusePass(0);
  tangent.round.pos.y = 20;
  for (const { encounter } of [coMoving, tangent]) {
    stepEncounter(encounter, 1);
    expect(encounter.detonations).toHaveLength(0);
  }
});

test('a solid object ends diffuse chaff exposure at its proximity entry', () => {
  // The 8 km from cloud entry to the asteroid fuse sphere give a probability of 0.131.
  const { encounter, round } = diffusePass(0.2);
  encounter.environment.objects.push({
    id: 1_001, kind: eObjectKind.Asteroid, pos: { x: -3, y: 12 }, vel: { x: 0, y: 0 }, rcs: 1, ir: 1,
  });
  stepEncounter(encounter, 1);
  expect(round.pos.x).toBeCloseTo(-8, 10);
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
  other.helm.s.pos = { x: -20, y: 35 };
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

const burstOrders = [1, 1 / 60].flatMap(dt => [{ dt, reversed: false }, { dt, reversed: true }]);

function opposingBursts(dt: number, reversed: boolean, sternX: number) {
  const { encounter, player, raider, round: stern } = crossing();
  // Either burst can destroy its section. Only the first one decides the crew's fate.
  raider.units.hull.structure.SetIntegrityFraction(0.01);
  stern.pos.x = sternX;
  stern.vel.x = 5;
  const bow = placedRound(encounter, player.id, { x: 6, y: 0 }, 0);
  bow.launchNumber = 2;
  bow.armed = true;
  bow.vel.x = -5;
  if (reversed) encounter.torpedoes.reverse();
  for (let tick = 0; tick < 1 / dt; tick++) stepEncounter(encounter, dt);
  const hits = encounter.combatReports.get(player.id)!.filter(event => event.kind === 'hit');
  return { encounter, raider, stern, bow, hits };
}

test.each(burstOrders)('an earlier bow hit decides crew loss before a stern hit, dt=$dt reversed=$reversed', ({ dt, reversed }) => {
  const { encounter, raider, stern, bow, hits } = opposingBursts(dt, reversed, -9);
  expect(raider.loss).toBe(eShipLoss.Bow);
  expect(raider.lossAt).toBeCloseTo(0.2, 10);
  expect(raider.crew.status).toBe(eCrewStatus.Dead);
  expect(raider.crew.resolvedAt).toBeCloseTo(0.2, 10);
  expect(raider.crew.evacuationAt).toBeNull();
  expect(encounter.detonations.map(event => event.id)).toEqual([bow.id, stern.id]);
  expect(encounter.detonations[0].time).toBeCloseTo(0.2, 10);
  expect(encounter.detonations[1].time).toBeCloseTo(0.8, 10);
  expect(hits).toMatchObject([{ weapon: 2 }, { weapon: 1 }]);
});

test.each(burstOrders)('simultaneous hits resolve by ascending round id, dt=$dt reversed=$reversed', ({ dt, reversed }) => {
  const { encounter, raider, stern, bow, hits } = opposingBursts(dt, reversed, -6);
  expect(raider.loss).toBe(eShipLoss.Stern);
  expect(raider.lossAt).toBeCloseTo(0.2, 10);
  expect(raider.crew.status).toBe(eCrewStatus.Evacuating);
  expect(encounter.detonations.map(event => event.id)).toEqual([stern.id, bow.id]);
  for (const event of encounter.detonations) expect(event.time).toBeCloseTo(0.2, 10);
  expect(hits).toMatchObject([{ weapon: 1 }, { weapon: 2 }]);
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
  trial.raider.helm.s.pos = { x: start.x + 70, y: start.y };
  trial.raider.helm.s.vel = { x: 0, y: 0 };
  stockPds(trial.raider, 0);
  round.vel = { x: 100, y: 0 };
  round.deltaVLeft = 0;
  stepEncounter(trial.encounter, 1);
  const hit = trial.encounter.combatReports.get(trial.player.id)!.find(event => event.kind === 'hit')!;
  expect(hit.time).toBeGreaterThanOrEqual(launch.time);
  expect(hit.time - launch.time).toBeCloseTo(0.65, 10);
  expect(hit.time).toBeLessThan(encounterTime(trial.encounter));
});

test('a reactor flash uses the moving observer position at the same burst time', () => {
  const { encounter, player, raider } = crossing();
  player.helm.s.pos = { x: -5, y: 100 };
  player.helm.s.vel = { x: 0, y: -200 };
  // An already failed drive turns the next real impact into the existing reactor loss path.
  raider.units.flight.mainEngine.Destroy();
  stepEncounter(encounter, 1);
  expect(encounter.blasts).toHaveLength(1);
  expect(encounter.blasts[0]).toMatchObject({ pos: { x: 0, y: 0 }, time: 0.375 });
  const flash = encounter.combatReports.get(player.id)!.find(event => event.kind === 'blast');
  expect(flash?.kind === 'blast' && flash.bearing).toBeLessThan(0);
});
