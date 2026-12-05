import { expect, test } from 'vitest';
import { airReserve, applyShipDamage, DAMAGE_TUNING, leakRate, repairShip, repairTime, stepShipEffects, syncFlightUnits } from '../src/sim/ship/damage';
import { createEncounter, shipLost, stepEncounter, type Encounter } from '../src/sim/ship/encounter';
import { createDefaultFlight } from '../src/sim/ship/flightState';
import { createSpaceShip, PlayerHelm, type SpaceShip } from '../src/sim/ship/spaceShip';
import { frameShares } from '../src/sim/ship/equipment';
import { combatFeedback } from '../src/game/combatFeedback';
import { advanceSectorFrame, blastCountdown, createSectorRun, SECTOR_TUNING } from '../src/game/sector';
import { eReport } from '../src/game/enums';
import { WEAPON_TUNING } from '../src/sim/weapons/tuning';
import { eObjectKind } from '../src/sim/sensors/enums';
import { eShipLoss, eSide, eUnitStatus } from '../src/sim/ship/enums';

function ship(id = 1): SpaceShip {
  const created = createSpaceShip(id, { side: eSide.Blue, hullNumber: 10 + id }, createDefaultFlight(), new PlayerHelm());
  created.helm.s = { ...created.helm.s, pos: { x: 0, y: 0 }, vel: { x: 0, y: 0 }, heading: 0 };
  return created;
}

/** A burst of `points` from a quadrant (heading 0: +x ahead, −x astern, +y port), rolling no unit hits. */
function burst(target: SpaceShip, points: number, from: { x: number; y: number }) {
  return applyShipDamage(target, points, () => 0.999, from);
}

const AHEAD = { x: 10, y: 0 };
const ABEAM = { x: 0, y: 10 };
const ASTERN = { x: -10, y: 0 };

function frame(target: SpaceShip, section: 'bow' | 'mid' | 'stern'): number {
  const spec = target.units.hull.structure.spec;
  return spec.maxPoints * spec.sectionShare[section]!;
}

function now(encounter: Encounter): number {
  return encounter.timeTicks / 60;
}

function lines(encounter: Encounter, id: number): string[] {
  return combatFeedback(encounter, id).map((entry) => entry.report);
}

function debris(encounter: Encounter) {
  return encounter.environment.objects.filter((object) => object.kind === eObjectKind.Debris);
}

test('the frame is a design parameter: 30/40/30 of full-load mass, whatever the fittings weigh', () => {
  const target = ship();
  const spec = target.units.hull.structure.spec;
  expect(frameShares(target.blueprint.layout)).toEqual({ bow: 0.3, mid: 0.4, stern: 0.3 });
  expect(spec.sectionShare).toEqual({ bow: 0.3, mid: 0.4, stern: 0.3 });
  expect(frame(target, 'bow') + frame(target, 'mid') + frame(target, 'stern')).toBeCloseTo(spec.maxPoints, 9);
});

test('a frame that holds keeps the ship; the hull is what the frames hold', () => {
  const target = ship();
  const result = burst(target, frame(target, 'bow') - 1, AHEAD);
  expect(result?.loss).toBeNull();
  expect(target.weapons.destroyed).toBe(false);
  expect(target.units.hull.structure.hitPoints).toBeCloseTo(target.units.hull.structure.spec.maxPoints - frame(target, 'bow') + 1, 6);
});

test('the bow frame at zero takes the crew: a dark hulk that drifts on, nothing goes up', () => {
  const target = ship();
  target.transponder.on = true;
  const encounter = createEncounter(1, [target]);
  const result = burst(target, frame(target, 'bow'), AHEAD);
  expect(result?.loss).toBe(eShipLoss.Bow);
  shipLost(encounter, target, result!.loss!, 0);
  expect(target.weapons.destroyed).toBe(true);
  expect(target.transponder.on).toBe(false);
  expect(target.reactorLost).toBe(false);
  expect(encounter.countdowns).toEqual([]);
  expect(encounter.blasts).toEqual([]);
  expect(lines(encounter, target.id)).toContain(eReport.LossBow);
  // The hulk keeps its echo; the stern and middle frames are whole.
  stepEncounter(encounter, 1);
  expect(encounter.snapshot.find((signature) => signature.id === target.id)!.rcs).toBeGreaterThan(0);
});

test('the stern frame at zero: the crew abandons ship, and the reactor goes up 30 to 60 minutes later', () => {
  const target = ship();
  const encounter = createEncounter(2, [target]);
  const result = burst(target, frame(target, 'stern'), ASTERN);
  expect(result?.loss).toBe(eShipLoss.Stern);
  shipLost(encounter, target, eShipLoss.Stern, 0);
  expect(lines(encounter, target.id)).toContain(eReport.LossStern);
  const [countdown] = encounter.countdowns;
  expect(countdown.pieceId).toBeNull();
  expect(countdown.at).toBeGreaterThanOrEqual(DAMAGE_TUNING.blastCountdown_s.min);
  expect(countdown.at).toBeLessThan(DAMAGE_TUNING.blastCountdown_s.max);
  expect(target.reactorLost).toBe(false);
  // Bring the countdown to the next second: the stern goes up, and nothing of the hull is left.
  countdown.at = now(encounter) + 1;
  stepEncounter(encounter, 1);
  expect(target.reactorLost).toBe(true);
  expect(encounter.blasts.map((blast) => blast.shipId)).toEqual([target.id]);
  expect(encounter.countdowns).toEqual([]);
  const fragments = debris(encounter);
  expect(fragments.length).toBeGreaterThanOrEqual(WEAPON_TUNING.fragments.min);
  expect(fragments.length).toBeLessThanOrEqual(WEAPON_TUNING.fragments.max);
  stepEncounter(encounter, 1);
  const gone = encounter.snapshot.find((signature) => signature.id === target.id)!;
  expect(gone.rcs).toBe(0);
  expect(gone.ir).toBe(0);
});

test('the middle frame at zero splits the hull: the bow drifts, the stern piece parts and goes up on its countdown', () => {
  const target = ship();
  target.helm.s.vel = { x: 1, y: 0 };
  const encounter = createEncounter(3, [target]);
  const result = burst(target, frame(target, 'mid'), ABEAM);
  expect(result?.loss).toBe(eShipLoss.Split);
  shipLost(encounter, target, eShipLoss.Split, 0);
  expect(lines(encounter, target.id)).toContain(eReport.LossSplit);
  const [countdown] = encounter.countdowns;
  const piece = encounter.environment.objects.find((object) => object.id === countdown.pieceId)!;
  // Two large pieces on radar: the bow hulk (the ship) and the stern piece, parting astern.
  expect(piece.kind).toBe(eObjectKind.Debris);
  expect(piece.rcs).toBeGreaterThan(0);
  expect(piece.vel.x).toBeLessThan(target.helm.s.vel.x);
  countdown.at = now(encounter) + 60;
  for (let i = 0; i < 60; i++) stepEncounter(encounter, 1);
  const at = { ...piece.pos };
  stepEncounter(encounter, 1);
  // The piece went up where it was; the bow hulk is still there.
  expect(encounter.environment.objects.some((object) => object.id === piece.id)).toBe(false);
  expect(encounter.blasts).toHaveLength(1);
  expect(encounter.blasts[0].pos).toEqual(at);
  expect(Math.hypot(encounter.blasts[0].pos.x - target.helm.s.pos.x, encounter.blasts[0].pos.y - target.helm.s.pos.y)).toBeGreaterThan(1);
  expect(target.reactorLost).toBe(false);
  expect(encounter.snapshot.find((signature) => signature.id === target.id)!.rcs).toBeGreaterThan(0);
});

test('a destroyed drive goes up at once: a flash, small fast fragments, and no hulk', () => {
  const target = ship();
  const witness = ship(2);
  witness.helm.s.pos = { x: 0, y: 500 };
  const encounter = createEncounter(4, [target, witness]);
  target.units.flight.mainEngine.condition = { status: eUnitStatus.Damaged, health: -0.99, failedAt: 0 };
  // Rolls: hit every stern unit, the most damage.
  const result = applyShipDamage(target, 100, () => 0, ASTERN);
  expect(result?.loss).toBe(eShipLoss.Reactor);
  shipLost(encounter, target, eShipLoss.Reactor, 0);
  expect(lines(encounter, target.id)).toContain(eReport.LossReactor);
  expect(encounter.blasts).toHaveLength(1);
  expect(encounter.countdowns).toEqual([]);
  stepEncounter(encounter, 1);
  const hull = encounter.snapshot.find((signature) => signature.id === witness.id)!.rcs;
  const fragments = debris(encounter);
  expect(fragments.length).toBeGreaterThanOrEqual(WEAPON_TUNING.fragments.min);
  for (const fragment of fragments) {
    // Small and soon gone: a fiftieth of the hull's echo each, for ten minutes.
    expect(fragment.rcs).toBeCloseTo(WEAPON_TUNING.fragments.rcsShare * hull, 9);
    expect(fragment.expires).toBe(WEAPON_TUNING.fragments.life_s);
  }
  // Fast: on average they part at about the spread speed.
  const speed = fragments.reduce((sum, fragment) => sum + Math.hypot(fragment.vel.x, fragment.vel.y), 0) / fragments.length;
  expect(speed).toBeGreaterThan(0.5 * WEAPON_TUNING.fragments.spread_kms);
  expect(encounter.snapshot.find((signature) => signature.id === target.id)!.rcs).toBe(0);
});

test('a damaged tank leaks a share of its capacity an hour; under repair it is isolated and feeds nothing', () => {
  const target = ship();
  const { tank } = target.units.flight;
  const flow = tank.spec.capacity_t / 3_600;
  tank.condition = { status: eUnitStatus.Damaged, health: 0.5, failedAt: 0 };
  expect(leakRate(target)).toBeCloseTo(DAMAGE_TUNING.leakPerHour * 0.5 * flow, 12);
  tank.condition = { status: eUnitStatus.Damaged, health: -0.5, failedAt: 0 };
  expect(leakRate(target)).toBeCloseTo(DAMAGE_TUNING.leakPerHour * flow, 12);
  const before = target.helm.s.propellant;
  stepShipEffects(target, 0, 600);
  expect(before - target.helm.s.propellant).toBeCloseTo(600 * DAMAGE_TUNING.leakPerHour * flow, 9);
  // Under repair: no leak, and neither the drive nor the RCS gets propellant.
  tank.condition = { status: eUnitStatus.Repairing, health: -0.5, failedAt: 0 };
  expect(leakRate(target)).toBe(0);
  syncFlightUnits(target);
  expect(target.helm.mainEffectiveness).toBe(0);
  expect(target.helm.rcsEffectiveness).toBe(0);
  tank.condition = { status: eUnitStatus.Online, health: 1 };
  syncFlightUnits(target);
  expect(target.helm.mainEffectiveness).toBe(1);
});

test('the air reserve lasts three full habitat repairs: it drains while life support is down, and refills when whole', () => {
  const target = ship();
  const habitat = target.units.crew.habitat;
  const reserve = airReserve(target);
  expect(reserve).toBe(DAMAGE_TUNING.airRepairs * repairTime(habitat, -1));
  habitat.condition = { status: eUnitStatus.Damaged, health: 0.5, failedAt: 0 };
  stepShipEffects(target, 0, reserve / 4);
  // Half capability: half the rate.
  expect(target.air).toBeCloseTo(1 - 0.125, 9);
  habitat.condition = { status: eUnitStatus.Online, health: 1 };
  stepShipEffects(target, 0, reserve / 16);
  expect(target.air).toBeCloseTo(1 - 0.0625, 9);
  repairShip(target);
  expect(target.air).toBe(1);
});

test('when the air runs out the crew abandons ship: a derelict, after one AIR LOW', () => {
  const target = ship();
  target.units.crew.habitat.condition = { status: eUnitStatus.Destroyed, health: -1 };
  const encounter = createEncounter(5, [target]);
  const reserve = airReserve(target);
  for (let t = 0; t < reserve + 120 && !target.weapons.destroyed; t += 60) stepEncounter(encounter, 60);
  expect(target.weapons.destroyed).toBe(true);
  expect(target.loss).toBe(eShipLoss.Derelict);
  expect(target.air).toBe(0);
  const log = lines(encounter, target.id);
  expect(log.filter((key) => key === eReport.AirLow)).toHaveLength(1);
  expect(log).toContain(eReport.LossDerelict);
  expect(encounter.blasts).toEqual([]);
});

test('our ship lost: a drive breach ends the run at once; a lost stern when its reactor goes up; a lost bow a little later', () => {
  const stern = createSectorRun();
  advanceSectorFrame(stern, 1);
  const player = stern.duel.player;
  const lostAt = stern.duel.encounter.timeTicks / 60;
  const result = burst(player, frame(player, 'stern'), { x: player.helm.s.pos.x - 10 * Math.cos(player.helm.s.heading), y: player.helm.s.pos.y - 10 * Math.sin(player.helm.s.heading) });
  expect(result?.loss).toBe(eShipLoss.Stern);
  shipLost(stern.duel.encounter, player, eShipLoss.Stern, lostAt);
  advanceSectorFrame(stern, 60);
  // Abandoned, not yet over: ENG counts down to the blast.
  expect(stern.over).toBe(false);
  expect(blastCountdown(stern)).toBeGreaterThan(0);
  stern.duel.encounter.countdowns[0].at = now(stern.duel.encounter) + 1;
  advanceSectorFrame(stern, 2);
  expect(stern.over).toBe(true);
  expect(blastCountdown(stern)).toBeNull();
  expect(stern.survived_s).toBeCloseTo(lostAt + 1, 6);

  const bow = createSectorRun();
  advanceSectorFrame(bow, 1);
  const own = bow.duel.player;
  burst(own, frame(own, 'bow'), { x: own.helm.s.pos.x + 10 * Math.cos(own.helm.s.heading), y: own.helm.s.pos.y + 10 * Math.sin(own.helm.s.heading) });
  expect(own.loss).toBe(eShipLoss.Bow);
  advanceSectorFrame(bow, SECTOR_TUNING.lossPause_s - 1);
  expect(bow.over).toBe(false);
  advanceSectorFrame(bow, 2);
  expect(bow.over).toBe(true);
});
