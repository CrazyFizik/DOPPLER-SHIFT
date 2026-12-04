// Damage (ship-systems.md): a burst strikes one section of the hull, picked by where it came
// from; the section's frame takes the points, and the more of that frame is gone, the likelier
// each unit in it is hit, a big unit more than a small one. A hit unit loses health, and may drop
// OFFLINE for a while: the worse its health, the likelier and the longer. A damaged unit also
// faults now and then on its own. Every step is a smooth function of health, so the ship degrades
// gradually instead of collapsing at a threshold.
import { orderCoast, setFlightEffectiveness } from './flightState';
import type { SpaceShip } from './spaceShip';
import type { SubSystem, UnitCondition } from './subsystem';
import { allUnits, powerAvailable, unitById, unitsInSection } from './units';
import type { Vec2 } from '../vec';
import { eSection, eUnitStatus } from './enums';

export const DAMAGE_TUNING = {
  /** Where each section lies along the hull, 0 at the nozzle, 1 at the bow tip. */
  sectionPos: { [eSection.Stern]: 0, [eSection.Midships]: 0.4, [eSection.Forward]: 0.75, [eSection.Bow]: 1 } satisfies Readonly<Record<eSection, number>>,
  /**
   * How widely a burst spreads over the sections: a burst dead ahead mostly hits the bow, often
   * the forward section, seldom the stern; one abeam mostly the middle. In hull lengths.
   */
  aspectSpread: 0.3,
  /**
   * A hit unit loses `unitDamage` times the hit's share of the ship's hit points, ±50 %: a full FAST
   * burst on Burevestnik (a fifth of her hull) takes about half of a unit's health.
   */
  unitDamage: 2.5,
  /**
   * A unit knocked OFFLINE comes back after repair_s × (1 − h) / h at health h: 10 min at half
   * health, half an hour at a quarter, much longer near zero. A unit at zero health is destroyed.
   */
  repair_s: 600,
  /** A damaged unit faults on its own at (1 − h) / fault_s per game second: once an hour at zero health. */
  fault_s: 3_600,
  /** Health floor of the repair-time formula, so a nearly dead unit still comes back, slowly. */
  minHealth: 0.05,
};

export function syncFlightUnits(ship: SpaceShip): void {
  const units = ship.units.flight;
  const intact = !ship.weapons.destroyed;
  const navigation = intact ? units.computer.effectiveness() : 0;
  if ((navigation === 0 && ship.helm.orderKind !== 'coast') || (navigation < 1 && ship.helm.orderKind === 'goTo')) {
    orderCoast(ship.helm);
  }
  setFlightEffectiveness(ship.helm, intact ? units.mainEngine.effectiveness() : 0, intact ? units.rcs.effectiveness() : 0);
}

/** A full repair (a tender's work): the hull and every section to full strength, every unit back to normal. */
export function repairShip(ship: SpaceShip): void {
  if (ship.weapons.destroyed) return;
  for (const unit of allUnits(ship.units)) unit.condition = { status: eUnitStatus.Online, health: 1 };
  resetSections(ship);
  applyUnitConsequences(ship);
}

/** Something to mend: a hull point lost, or a unit below full health or out (not merely switched off). */
export function needsRepair(ship: SpaceShip): boolean {
  if (ship.weapons.destroyed) return false;
  return ship.weapons.hull < 100 || allUnits(ship.units).some((unit) => unit.health < 1 || (unit.status !== eUnitStatus.Online && !isSwitchedOff(unit)));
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

/** Time a unit at health h stays OFFLINE, s. */
export function repairTime(health: number): number {
  const h = Math.max(DAMAGE_TUNING.minHealth, health);
  return DAMAGE_TUNING.repair_s * (1 - h) / h;
}

/**
 * The section a burst strikes: weighted by each section's frame and by how near it lies to the
 * burst along the hull (from ahead, the bow; from astern, the drive). Without a burst point, by
 * the frame alone.
 */
function pickSection(ship: SpaceShip, random: () => number, from?: Vec2): eSection {
  const t = DAMAGE_TUNING;
  const shares = ship.units.hull.structure.spec.sectionShare;
  // The validated layout supplies these keys; retain its order for deterministic damage rolls.
  const sections = Object.keys(shares) as eSection[];
  let along: number | null = null;
  if (from) {
    const dx = from.x - ship.helm.s.pos.x;
    const dy = from.y - ship.helm.s.pos.y;
    const r = Math.hypot(dx, dy);
    // 1 dead ahead, 0 dead astern, ½ abeam.
    if (r > 0) along = ((dx * Math.cos(ship.helm.s.heading) + dy * Math.sin(ship.helm.s.heading)) / r + 1) / 2;
  }
  const weights = sections.map((section) => {
    const share = shares[section] ?? 0;
    if (along === null) return share;
    const off = (along - (t.sectionPos[section] ?? 0.5)) / t.aspectSpread;
    return share * Math.exp(-off * off);
  });
  const total = weights.reduce((sum, w) => sum + w, 0);
  let roll = random() * total;
  for (let i = 0; i < sections.length; i++) {
    roll -= weights[i];
    if (roll <= 0) return sections[i];
  }
  return sections[sections.length - 1];
}

/**
 * Damage one unit: it loses `loss` of its health. At zero it is destroyed (a tender repairs it);
 * otherwise it drops OFFLINE with probability (1 − h)² for repairTime(h), or stays on, damaged.
 */
export function damageUnit(unit: SubSystem, loss: number, random: () => number, time: number): void {
  const health = Math.max(0, unit.health - loss);
  if (health === 0) {
    unit.condition = { status: eUnitStatus.Destroyed, health: 0 };
    return;
  }
  const out = random() < (1 - health) ** 2;
  unit.condition = out ? { status: eUnitStatus.Offline, health, until: time + repairTime(health) } : { status: eUnitStatus.Damaged, health };
}

/**
 * The crew's work and the wear of damage, every tick: an OFFLINE unit whose repair time is up
 * comes back, damaged; a damaged unit faults on its own now and then.
 */
export function stepUnitRepairs(ship: SpaceShip, time: number, dt: number, random: () => number): void {
  if (ship.weapons.destroyed) return;
  let changed = false;
  for (const unit of allUnits(ship.units)) {
    if (unit === ship.units.hull.structure) continue;
    const c = unit.condition;
    if (c.status === eUnitStatus.Offline && c.until !== undefined && time >= c.until) {
      unit.condition = { status: c.health >= 1 ? eUnitStatus.Online : eUnitStatus.Damaged, health: c.health };
      changed = true;
    } else if (c.status === eUnitStatus.Damaged && random() < (1 - c.health) * dt / DAMAGE_TUNING.fault_s) {
      unit.condition = { status: eUnitStatus.Offline, health: c.health, until: time + repairTime(c.health) };
      ship.lastHit = { unit: unit.spec.systemType, section: unit.spec.section, status: eUnitStatus.Offline };
      changed = true;
    }
  }
  if (changed) applyUnitConsequences(ship);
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
    unit.condition = saved;
  } else {
    switchedOff.set(unit, { ...unit.condition });
    unit.condition = { status: eUnitStatus.Offline, health: 0 };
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
 * A burst on the ship: `points` from the hull, struck in one section (by the burst point `from`).
 * The section's frame takes them, and what it cannot hold goes on inward. Each unit in it is hit
 * with probability (1 − frame left) × its share of the section's unit mass; a breached section
 * hits every unit in it. A hit unit loses unitDamage × points / hull, ±50 %.
 */
export function applyShipDamage(ship: SpaceShip, points: number, random: () => number, from?: Vec2, time = 0): void {
  const t = DAMAGE_TUNING;
  const structure = ship.units.hull.structure;
  if (ship.weapons.destroyed || points <= 0) return;
  if (Object.keys(structure.sections).length === 0) resetSections(ship);
  const section = pickSection(ship, random, from);
  structure.hitPoints -= points;
  // The struck section's frame, and past it the next ones inward (towards the middle), take the points.
  const inward: eSection[] = section === eSection.Bow ? [eSection.Bow, eSection.Forward, eSection.Midships, eSection.Stern] : section === eSection.Forward ? [eSection.Forward, eSection.Midships, eSection.Stern, eSection.Bow]
    : section === eSection.Stern ? [eSection.Stern, eSection.Midships, eSection.Forward, eSection.Bow] : [eSection.Midships, eSection.Forward, eSection.Stern, eSection.Bow];
  const wasBreached = sectionHealth(ship, section) === 0;
  let left = points;
  for (const s of inward) {
    if (left <= 0) break;
    const hp = structure.sections[s] ?? 0;
    const taken = Math.min(hp, left);
    structure.sections[s] = hp - taken;
    left -= taken;
  }
  let casualty: SubSystem = structure;
  if (!ship.weapons.destroyed) {
    const exposure = 1 - sectionHealth(ship, section);
    const breached = exposure >= 1 && !wasBreached;
    const units = unitsInSection(ship.units, section).filter((unit) => unit !== structure && unit.spec.mass_t > 0
      && unit.status !== eUnitStatus.Destroyed);
    const mass = units.reduce((sum, unit) => sum + unit.spec.mass_t, 0);
    let worst = 1;
    for (const unit of units) {
      if (!breached && random() >= exposure * unit.spec.mass_t / mass) continue;
      damageUnit(unit, t.unitDamage * points / structure.spec.maxPoints * (0.5 + random()), random, time);
      if (unit.health < worst || casualty === structure) {
        worst = unit.health;
        casualty = unit;
      }
    }
  }
  // Catastrophic drive loss ends the hull in the current damage model, for every drive cycle.
  // This is a gameplay consequence, not a claim that every nuclear/fusion drive detonates.
  const drive = ship.units.flight.mainEngine;
  if (!ship.weapons.destroyed && drive.status === eUnitStatus.Destroyed) {
    ship.reactorLost = true;
    structure.hitPoints = 0;
    casualty = drive;
  }
  ship.lastHit = { unit: casualty.spec.systemType, section, status: casualty.status };
  applyUnitConsequences(ship);
}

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
