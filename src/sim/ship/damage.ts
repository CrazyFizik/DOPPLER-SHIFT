// Damage (damage-system.md): a burst strikes one section of the hull, picked by the quadrant it
// came from; the section's frame takes the points, and the more of that frame is gone, the likelier
// each unit in it is hit, a big unit more than a small one. A hit unit loses hit points and rolls
// for a CRITICAL FAILURE, likelier the fewer it has left; a failed unit is DAMAGED, works at what
// health it has, and waits for the captain's REPAIR order and the one damage control party. At −100 % it is destroyed.
import { orderCoast, setFlightEffectiveness } from './flightState';
import type { SpaceShip } from './spaceShip';
import type { SubSystem, UnitCondition } from './subsystem';
import { allUnits, powerAvailable, unitById, unitsInSection } from './units';
import type { Vec2 } from '../vec';
import { SIM_DT } from '../clock';
import { eCrewStatus, eHitSide, eSection, eShipLoss, eUnitStatus } from './enums';

export const DAMAGE_TUNING = {
  /**
   * The diagonal of the hit quadrants, degrees off the bow: a burst within it of dead ahead strikes
   * the bow, within it of dead astern the stern, and anything between the middle (damage-system.md §2).
   */
  quadrant_deg: 45,
  /**
   * A hit unit loses `unitDamage` times the hit's share of the ship's hit points, ±50 %: a full FAST
   * burst on Burevestnik (a fifth of her hull) takes about half of a unit's health.
   */
  unitDamage: 2.5,
  /**
   * The CRITICAL FAILURE roll after a hit: P = clamp((never − h) / (never − always), 0, 1). It never
   * fails at health `never` or above, always at `always` or below, and linearly between.
   */
  critical: { never: 1, always: 0 },
  /** A unit's hit points per tonne of its installed mass (at least one): the tank is a big job, a sensor a small one. */
  hpPerTonne: 1,
  /** Game seconds the damage control party needs to restore one hit point: a minute each. */
  repairPerHp_s: 60,
  /**
   * A DAMAGED propellant tank leaks this share of its full capacity an hour at full severity
   * (s = 1 − max(h, 0)); a destroyed one at full severity. Under repair it is isolated.
   */
  leakPerHour: 0.01,
  /**
   * The air reserve lasts this many full repairs of the habitat (from −100 %), so a party sent at
   * once always saves the crew: Burevestnik's 20 t habitat gives 3 × 40 min = 2 h.
   */
  airRepairs: 3,
  /** The log warns once when the air reserve falls to this share. */
  airLow: 0.25,
  /** Guaranteed evacuation of the whole complement after STERN, SPLIT or DERELICT loss, seconds. */
  evacuation_s: { min: 300, max: 900 },
  /**
   * A lost STERN, or the stern piece a MID loss splits off, goes up after a countdown drawn evenly
   * between these, game seconds (damage-system.md §3): the crew abandons ship in time.
   */
  blastCountdown_s: { min: 1_800, max: 3_600 },
  /** The automatic party's order (AI ships): power first, then air, propellant, drive and helm, sensors, weapons. */
  repairOrder: ['powerPlant', 'habitat', 'tank', 'mainEngine', 'rcs', 'computer', 'cms', 'esm', 'irst', 'pcl', 'radar',
    'fireControl', 'ew', 'pds', 'bay'] as readonly string[],
};

export function syncFlightUnits(ship: SpaceShip): void {
  const units = ship.units.flight;
  const intact = !ship.weapons.destroyed;
  const navigation = intact ? units.computer.effectiveness() : 0;
  // A tank under repair is isolated: it feeds neither the drive nor the RCS.
  const fed = units.tank.status !== eUnitStatus.Repairing;
  if ((navigation === 0 && ship.helm.orderKind !== 'coast') || (navigation < 1 && ship.helm.orderKind === 'goTo')) {
    orderCoast(ship.helm);
  }
  setFlightEffectiveness(ship.helm, intact && fed ? units.mainEngine.effectiveness() : 0, intact && fed ? units.rcs.effectiveness() : 0);
}

/** A full repair (a tender's work): the hull and every section to full strength, every unit back to normal. */
export function repairShip(ship: SpaceShip): void {
  if (ship.weapons.destroyed) return;
  for (const unit of allUnits(ship.units)) {
    if (!unit.installed) continue;
    if (isSwitchedOff(unit)) switchedOff.set(unit, { status: eUnitStatus.Online, health: 1 });
    else unit.condition = { status: eUnitStatus.Online, health: 1 };
  }
  ship.repairStack.length = 0;
  ship.air = 1;
  resetSections(ship);
  applyUnitConsequences(ship);
}

/** Something to mend: a hull point lost, or a unit below full health or out (not merely switched off). */
export function needsRepair(ship: SpaceShip): boolean {
  if (ship.weapons.destroyed) return false;
  return ship.weapons.hull < 100 || ship.air < 1 || allUnits(ship.units).some((unit) => unit.health < 1 || (unit.status !== eUnitStatus.Online && !isSwitchedOff(unit)));
}

/** What each section's frame can take at full strength. */
export function sectionMax(ship: SpaceShip, section: eSection): number {
  const spec = ship.units.hull.structure.spec;
  return spec.maxPoints * (spec.sectionShare[section] ?? 0);
}

/** Every section's frame at full strength. */
export function resetSections(ship: SpaceShip): void {
  ship.units.hull.structure.restoreFrames();
}

/** What is left of a section's frame, 0–1. */
export function sectionHealth(ship: SpaceShip, section: eSection): number {
  const max = sectionMax(ship, section);
  if (max <= 0) return 1;
  return Math.max(0, (ship.units.hull.structure.sections[section] ?? max) / max);
}

/** A unit's hit points at full health: its mass in tonnes times hpPerTonne, at least one. */
export function unitHitPoints(unit: SubSystem): number {
  return Math.max(1, Math.ceil(unit.spec.mass_t * DAMAGE_TUNING.hpPerTonne));
}

/** Game seconds the party needs to restore this unit from health h (its own by default) to full. */
export function repairTime(unit: SubSystem, health = unit.health): number {
  return Math.max(0, 1 - health) * unitHitPoints(unit) * DAMAGE_TUNING.repairPerHp_s;
}

/** Chance of a CRITICAL FAILURE at health h after a hit. */
export function criticalChance(health: number): number {
  const { never, always } = DAMAGE_TUNING.critical;
  return Math.min(1, Math.max(0, (never - health) / (never - always)));
}

/** The section each quadrant strikes: either beam, the middle. */
export const SECTION_OF_SIDE: Readonly<Record<eHitSide, eSection>> = {
  [eHitSide.Bow]: eSection.Bow, [eHitSide.Port]: eSection.Midships, [eHitSide.Starboard]: eSection.Midships, [eHitSide.Stern]: eSection.Stern,
};

/**
 * The quadrant of a burst at `from` (damage-system.md §2): θ is its signed angle off the heading,
 * positive to port (angles run counter-clockwise). |θ| ≤ α is the bow, |θ| ≥ 180° − α the stern,
 * and between them the beam on θ's side. A burst on the ship's own position counts as ahead.
 */
export function hitSide(ship: SpaceShip, from: Vec2, pose = ship.helm.s): eHitSide {
  const dx = from.x - pose.pos.x;
  const dy = from.y - pose.pos.y;
  const c = Math.cos(pose.heading);
  const s = Math.sin(pose.heading);
  const theta = Math.atan2(c * dy - s * dx, c * dx + s * dy);
  const alpha = DAMAGE_TUNING.quadrant_deg * Math.PI / 180;
  if (Math.abs(theta) <= alpha) return eHitSide.Bow;
  if (Math.abs(theta) >= Math.PI - alpha) return eHitSide.Stern;
  return theta > 0 ? eHitSide.Port : eHitSide.Starboard;
}

/**
 * Without a burst point (a test, a scripted hit), the side is drawn by each section's share of
 * the frame, and a beam hit by an even toss.
 */
function drawSide(ship: SpaceShip, random: () => number): eHitSide {
  const shares = ship.units.hull.structure.spec.sectionShare;
  // The validated layout supplies these keys; retain its order for deterministic damage rolls.
  const sections = Object.keys(shares) as eSection[];
  let roll = random();
  let section = sections[sections.length - 1];
  for (const candidate of sections) {
    roll -= shares[candidate] ?? 0;
    if (roll <= 0) {
      section = candidate;
      break;
    }
  }
  if (section === eSection.Bow) return eHitSide.Bow;
  if (section === eSection.Stern) return eHitSide.Stern;
  return random() < 0.5 ? eHitSide.Port : eHitSide.Starboard;
}

/**
 * A hit's effect on one condition (damage-system.md §5): it loses `loss` of its health; at −1 it is
 * destroyed. A working unit then rolls for a CRITICAL FAILURE and, failing, is DAMAGED; a unit
 * already failed (DAMAGED, under repair, switched off) keeps its state with the lower health.
 */
function hitCondition(c: UnitCondition, loss: number, random: () => number, time: number): UnitCondition {
  const health = Math.max(-1, c.health - loss);
  if (health <= -1) return { status: eUnitStatus.Destroyed, health: -1 };
  if (c.status !== eUnitStatus.Online) return { ...c, health };
  return random() < criticalChance(health) ? { status: eUnitStatus.Damaged, health, failedAt: time } : { status: eUnitStatus.Online, health };
}

/** Damage one unit: hit points, then the CRITICAL FAILURE roll. A switched-off unit takes it in the condition it returns to. */
export function damageUnit(unit: SubSystem, loss: number, random: () => number, time: number): void {
  const saved = switchedOff.get(unit);
  if (!saved) {
    unit.condition = hitCondition(unit.condition, loss, random, time);
    return;
  }
  const next = hitCondition(saved, loss, random, time);
  if (next.status === eUnitStatus.Destroyed) {
    switchedOff.delete(unit);
    unit.condition = next;
  } else {
    switchedOff.set(unit, next);
    unit.condition = { status: eUnitStatus.Offline, health: next.health };
  }
}

/** The DAMAGED units in the automatic party's order: by system, then the earlier failure. */
export function repairQueue(ship: SpaceShip): SubSystem[] {
  const order = DAMAGE_TUNING.repairOrder;
  const rank = (unit: SubSystem) => {
    const index = order.indexOf(unit.spec.installationId);
    return index < 0 ? order.length : index;
  };
  return allUnits(ship.units)
    .filter((unit) => unit !== ship.units.hull.structure && (unit.status === eUnitStatus.Damaged || unit.status === eUnitStatus.Repairing))
    .sort((a, b) => rank(a) - rank(b) || (a.condition.failedAt ?? 0) - (b.condition.failedAt ?? 0));
}

/** A unit the captain can order repaired: a DAMAGED one (or the one under repair) of this ship. */
export function repairable(ship: SpaceShip, unit: SubSystem): boolean {
  return !ship.weapons.destroyed && switchable(ship, unit)
    && (unit.status === eUnitStatus.Damaged || unit.status === eUnitStatus.Repairing);
}

/**
 * The captain's REPAIR (damage-system.md §6): the unit goes on top of the party's stack and the
 * party turns to it at once. The job it leaves keeps the health already restored and waits below,
 * DAMAGED, until the units above it are done. Returns whether the order was taken.
 */
export function orderRepair(ship: SpaceShip, unit: SubSystem): boolean {
  if (!repairable(ship, unit)) return false;
  const id = unit.spec.installationId;
  const stack = ship.repairStack;
  const at = stack.indexOf(id);
  if (at >= 0) stack.splice(at, 1);
  stack.push(id);
  return true;
}

/** The ordered units still waiting, top of the stack (the party's job) first. */
export function repairStack(ship: SpaceShip): SubSystem[] {
  return ship.repairStack.map((id) => unitById(ship.units, id)).filter((unit): unit is SubSystem => unit !== undefined).reverse();
}

/** DAMAGED units with no REPAIR order: the captain's decision waits on them (ENG lights up). */
export function awaitingRepairOrder(ship: SpaceShip): SubSystem[] {
  if (ship.weapons.destroyed) return [];
  return allUnits(ship.units).filter((unit) => unit.status === eUnitStatus.Damaged && unit !== ship.units.hull.structure
    && !ship.repairStack.includes(unit.spec.installationId));
}

/** One unit whose status the party changed this tick: started on it, left it, or restored it. */
export interface RepairChange { unit: string; section: eSection; status: eUnitStatus }

/**
 * The damage control party, every tick (damage-system.md §6): one job at a time, by hand, so it
 * works in a blackout too. It works on the top of the repair stack; an automatic party (AI ships)
 * stacks the head of its queue when the stack is empty. The unit is switched off (REPAIRING) and
 * gains a hit point a minute; at full it is ONLINE again and leaves the stack.
 */
export function stepUnitRepairs(ship: SpaceShip, _time: number, dt: number, _random?: () => number): RepairChange[] {
  if (ship.weapons.destroyed) return [];
  const changes: RepairChange[] = [];
  const note = (unit: SubSystem) => changes.push({ unit: unit.spec.systemType, section: unit.spec.section, status: unit.status });
  const stack = ship.repairStack;
  // Orders for units that no longer wait (destroyed, switched off, mended by a tender) lapse.
  for (let i = stack.length - 1; i >= 0; i--) {
    const unit = unitById(ship.units, stack[i]);
    if (!unit || (unit.status !== eUnitStatus.Damaged && unit.status !== eUnitStatus.Repairing)) stack.splice(i, 1);
  }
  if (stack.length === 0 && ship.autoRepair) {
    const next = repairQueue(ship)[0];
    if (next) stack.push(next.spec.installationId);
  }
  const job = stack.length ? unitById(ship.units, stack[stack.length - 1]) : undefined;
  // A job the party has left goes back to DAMAGED, with the work done kept.
  for (const unit of allUnits(ship.units)) {
    if (unit === job || unit.status !== eUnitStatus.Repairing) continue;
    unit.condition = { ...unit.condition, status: eUnitStatus.Damaged };
    note(unit);
  }
  if (job) {
    if (job.status !== eUnitStatus.Repairing) {
      job.condition = { ...job.condition, status: eUnitStatus.Repairing };
      note(job);
    }
    const health = Math.min(1, job.health + dt / (unitHitPoints(job) * DAMAGE_TUNING.repairPerHp_s));
    if (health >= 1) {
      job.condition = { status: eUnitStatus.Online, health: 1 };
      stack.pop();
      note(job);
    } else {
      job.condition = { ...job.condition, health };
    }
  }
  if (changes.length) applyUnitConsequences(ship);
  return changes;
}

/** Conditions of units switched off from the ENG board, to restore when they are switched back on. */
const switchedOff = new WeakMap<SubSystem, UnitCondition>();

/** ENG can switch equipment installed on this ship. Its structural frames are passive. */
export function switchable(ship: SpaceShip, unit: SubSystem): boolean {
  return unit !== ship.units.hull.structure && unitById(ship.units, unit.spec.installationId) === unit;
}

/** Whether the ENG board has switched this unit off. */
export function isSwitchedOff(unit: SubSystem): boolean {
  return switchedOff.has(unit);
}

/**
 * Switch a unit off or back on from the ENG board (for trials): off, it is OFFLINE with every
 * consequence of a hit; on, it returns to the condition it had, damage included.
 */
export function toggleUnit(ship: SpaceShip, unit: SubSystem): void {
  if (!switchable(ship, unit) || ship.weapons.destroyed) return;
  const saved = switchedOff.get(unit);
  if (saved) {
    switchedOff.delete(unit);
    // A job left when the unit was switched off goes back to the queue.
    unit.condition = saved.status === eUnitStatus.Repairing ? { ...saved, status: eUnitStatus.Damaged } : saved;
  } else {
    switchedOff.set(unit, { ...unit.condition });
    unit.condition = { status: eUnitStatus.Offline, health: unit.health };
  }
  applyUnitConsequences(ship);
}

/** The installed gameplay units a hit can disable, in roll order: those still working. */
export function operationalUnits(ship: SpaceShip): SubSystem[] {
  const { flight, avionics, weapons } = ship.units;
  const pds = weapons.pds.spec.set.mounts > 0 ? [weapons.pds] : [];
  const fireControl = avionics.fireControl.spec.range_km > 0 ? [avionics.fireControl] : [];
  return [flight.mainEngine, flight.rcs, flight.computer, avionics.cms, avionics.esm, avionics.irst, avionics.pcl, avionics.radar, ...fireControl,
    avionics.ew, ...pds, weapons.bay]
    .filter((unit) => unit.effectiveness() > 0);
}

/**
 * A burst on the ship: `points` from the hull, struck in the section of the burst's quadrant
 * (`from`). That section's frame takes them; nothing passes to the other sections, and the hull's
 * points are what the frames hold. Each unit in it is hit with probability (1 − frame left) × its
 * share of the section's unit mass. A hit unit loses unitDamage × points / hull, ±50 %. The first
 * frame to run out, or a destroyed drive, loses the ship (lossOf). Returns the quadrant, the struck
 * section and every unit whose status the hit changed, in unit order.
 */
export function applyShipDamage(ship: SpaceShip, points: number, random: () => number, from?: Vec2,
  time = ship.helm.timeTicks * SIM_DT, pose = ship.helm.s): HitResult | null {
  const t = DAMAGE_TUNING;
  const structure = ship.units.hull.structure;
  if (ship.weapons.destroyed || points <= 0) return null;
  const before = new Map(allUnits(ship.units).map((unit) => [unit, unit.status]));
  if (Object.keys(structure.sections).length === 0) resetSections(ship);
  const side = from ? hitSide(ship, from, pose) : drawSide(ship, random);
  const section = SECTION_OF_SIDE[side];
  const frame = structure.sections[section];
  // A section missing from this hull's layout (none today) takes the points on the whole hull.
  if (frame === undefined) structure.hitPoints -= points;
  else {
    structure.sections[section] = Math.max(0, frame - points);
    structure.hitPoints = Object.values(structure.sections).reduce((sum, left) => sum + (left ?? 0), 0);
  }
  let casualty: SubSystem = structure;
  const exposure = 1 - sectionHealth(ship, section);
  const units = unitsInSection(ship.units, section).filter((unit) => unit !== structure && unit.spec.mass_t > 0
    && unit.status !== eUnitStatus.Destroyed);
  const mass = units.reduce((sum, unit) => sum + unit.spec.mass_t, 0);
  let worst = 1;
  for (const unit of units) {
    if (random() >= exposure * unit.spec.mass_t / mass) continue;
    damageUnit(unit, t.unitDamage * points / structure.spec.maxPoints * (0.5 + random()), random, time);
    if (unit.health < worst || casualty === structure) {
      worst = unit.health;
      casualty = unit;
    }
  }
  const loss = lossOf(ship, frame === undefined ? null : section);
  if (loss === eShipLoss.Reactor) casualty = ship.units.flight.mainEngine;
  if (loss) loseShip(ship, loss, time);
  ship.lastHit = { unit: casualty.spec.systemType, section, status: casualty.status };
  applyUnitConsequences(ship);
  const changed = [...before].filter(([unit, status]) => unit.status !== status)
    .map(([unit]) => ({ unit: unit.spec.systemType, section: unit.spec.section, status: unit.status }));
  return { side, section, changed, loss };
}

/**
 * How a hit ends the ship, if it does (damage-system.md §3): a destroyed drive goes up at once
 * whatever else happened (this is a gameplay consequence, not a claim that every nuclear or fusion
 * drive detonates); otherwise the struck frame at zero decides: the bow takes the crew, the middle
 * splits the hull, the stern leaves the crew a countdown to abandon ship. A hull without frames
 * is lost when its points run out, as a stern.
 */
function lossOf(ship: SpaceShip, struck: eSection | null): eShipLoss | null {
  if (ship.units.flight.mainEngine.status === eUnitStatus.Destroyed) return eShipLoss.Reactor;
  const structure = ship.units.hull.structure;
  if (struck === null) return structure.hitPoints <= 0 ? eShipLoss.Stern : null;
  if ((structure.sections[struck] ?? 1) > 0) return null;
  return struck === eSection.Bow ? eShipLoss.Bow : struck === eSection.Midships ? eShipLoss.Split : eShipLoss.Stern;
}

/**
 * The ship is lost: the structure is DESTROYED with what its frames still hold, nobody aboard
 * answers (transponder and distress beacon fall silent), and a drive loss goes up at once. The
 * encounter plays the rest: the blast, the fragments, the countdowns.
 */
export function loseShip(ship: SpaceShip, loss: eShipLoss, time = ship.helm.timeTicks * SIM_DT): void {
  if (ship.loss !== null) return;
  const structure = ship.units.hull.structure;
  structure.condition = { status: eUnitStatus.Destroyed, health: structure.health };
  ship.loss = loss;
  ship.lossAt = time;
  if (ship.crew.status === eCrewStatus.Aboard) {
    const fatal = loss === eShipLoss.Reactor || loss === eShipLoss.Bow;
    ship.crew.status = fatal ? eCrewStatus.Dead : eCrewStatus.Evacuating;
    ship.crew.resolvedAt = fatal ? time : null;
  }
  if (loss === eShipLoss.Reactor) ship.reactorLost = true;
  ship.transponder.on = false;
  ship.sosBeacon = false;
  ship.repairStack.length = 0;
}

/** A lasting effect of damage this tick, for the bridge's log. */
export type ShipEffect = { kind: 'airLow' } | { kind: 'loss'; loss: eShipLoss };

/** Propellant a damaged tank loses per game second, tonnes: leakPerHour × severity × its full capacity. */
export function leakRate(ship: SpaceShip): number {
  const { tank } = ship.units.flight;
  if (tank.status !== eUnitStatus.Damaged && tank.status !== eUnitStatus.Destroyed) return 0;
  const severity = tank.status === eUnitStatus.Destroyed ? 1 : 1 - Math.max(0, tank.health);
  return DAMAGE_TUNING.leakPerHour * severity * tank.spec.capacity_t / 3_600;
}

/** How long the air reserve lasts from full, game seconds: airRepairs full repairs of the habitat. */
export function airReserve(ship: SpaceShip): number {
  return DAMAGE_TUNING.airRepairs * repairTime(ship.units.crew.habitat, -1);
}

/**
 * The lasting effects of damage, every tick (damage-system.md §3, stage 4). A damaged tank leaks
 * propellant (isolated while under repair). Life support runs on the habitat's capability c: below
 * full the air reserve drains at (1 − c) of a full reserve per airReserve; a whole habitat refills
 * it at the full rate. When the air runs out the crew abandons ship: a DERELICT.
 */
export function stepShipEffects(ship: SpaceShip, time: number, dt: number): ShipEffect[] {
  if (ship.weapons.destroyed) return [];
  const effects: ShipEffect[] = [];
  const leak = leakRate(ship) * dt;
  if (leak > 0) ship.helm.s.propellant = Math.max(0, ship.helm.s.propellant - leak);
  const reserve = airReserve(ship);
  const c = ship.units.crew.habitat.effectiveness();
  const before = ship.air;
  ship.air = Math.min(1, Math.max(0, ship.air + (c < 1 ? -(1 - c) : 1) * dt / reserve));
  if (before > DAMAGE_TUNING.airLow && ship.air <= DAMAGE_TUNING.airLow) effects.push({ kind: 'airLow' });
  if (ship.air <= 0) {
    const untilEmpty = c < 1 ? Math.max(0, before) * reserve / (1 - c) : 0;
    loseShip(ship, eShipLoss.Derelict, Math.max(0, time - dt + Math.min(dt, untilEmpty)));
    applyUnitConsequences(ship);
    effects.push({ kind: 'loss', loss: eShipLoss.Derelict });
  }
  return effects;
}

/** One unit whose status a hit changed. */
export interface UnitChange { unit: string; section: eSection; status: eUnitStatus }
/** What a burst did: the quadrant it came from, the section it struck and the units it changed. */
export interface HitResult { side: eHitSide; section: eSection; changed: UnitChange[]; loss: eShipLoss | null }

/** What the units' state means for the ship's switches: a unit that is out takes its modes down. */
export function applyUnitConsequences(ship: SpaceShip): void {
  const { avionics } = ship.units;
  const lost = ship.weapons.destroyed;
  // The ship-service plant and shared SCRAM interlock feed every powered unit: a shutdown or
  // lost plant disables them. The frame needs no power, and the distress beacon has its own
  // battery, so an SOS still answers.
  const powered = powerAvailable(ship.units);
  for (const unit of allUnits(ship.units)) {
    unit.powered = powered || unit === ship.units.energy.powerPlant || unit === ship.units.hull.structure;
  }
  if (!powered && !ship.sosBeacon) ship.transponder.on = false;
  // The search and fire-control radars are separate units: each failure takes down only its own.
  // The fire-control radar also needs the CMS, which hands it the track.
  if (lost || avionics.radar.effectiveness() === 0) ship.sensors.radar.on = false;
  if (lost || avionics.fireControl.effectiveness() === 0 || avionics.cms.effectiveness() === 0) {
    ship.sensors.radar.fireControlOn = false;
    ship.sensors.radar.lock = null;
    ship.sensors.radar.lockPhase = 0;
  }
  // The jammer belongs to the EW suite: only that unit takes it down.
  if (ship.weapons.destroyed || avionics.ew.effectiveness() === 0) ship.ew.jammer = false;
  syncFlightUnits(ship);
}
