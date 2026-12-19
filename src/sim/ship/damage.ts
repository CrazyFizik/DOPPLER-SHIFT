/** Section integrity, local equipment faults and ship loss. Durations use the simulation clock. */
import { orderCoast, setFlightEffectiveness } from './flightState';
import type { SpaceShip } from './spaceShip';
import type { SubSystem, UnitChange } from './subsystem';
import { allUnits, powerAvailable, unitById, unitsInSection } from './units';
import type { Vec2 } from '../vec';
import { SIM_DT } from '../clock';
import { eCrewStatus, eHitSide, eSection, eShipLoss, eUnitStatus } from './enums';
import { DAMAGE_TUNING } from './damageTuning';

export { DAMAGE_TUNING };

export function syncFlightUnits(ship: SpaceShip): void
{
    const { computer, tank, mainEngine, rcs } = ship.units.flight;
    const intact = !ship.weapons.destroyed;
    if ((!intact || !computer.effectiveness()) && ship.helm.orderKind !== 'coast') orderCoast(ship.helm);
    const fed = intact && tank.effectiveness() > 0;
    // At the same throttle a damaged engine draws more propellant for less thrust.
    // F = flow × Ve. Install the same Ve in flight, fuel budgets and route forecasts.
    const exhaust = mainEngine.status === eUnitStatus.Damaged
        ? DAMAGE_TUNING.damagedOutput / DAMAGE_TUNING.damagedFlow : 1;
    setFlightEffectiveness(ship.helm, fed ? mainEngine.effectiveness() : 0, fed ? rcs.effectiveness() : 0, exhaust);
}

/** A tender restores structure as well as the installations. Leave operator switches alone. */
export function repairShip(ship: SpaceShip): void
{
    if (ship.weapons.destroyed) return;
    for (const unit of allUnits(ship.units)) unit.Restore();
    ship.air = 1;
    ship.airLossRate = 0;
    applyUnitConsequences(ship);
}

export function needsRepair(ship: SpaceShip): boolean
{
    if (ship.weapons.destroyed) return false;
    return ship.units.hull.structure.status === eUnitStatus.Damaged || ship.air < 1 || ship.airLossRate > 0
        || allUnits(ship.units).some(unit => unit.destroyed || unit.fullRepair_s > 0);
}

export function sectionMax(ship: SpaceShip, section: eSection): number
{
    return ship.units.hull.structure.SectionMaximum(section);
}

export function sectionIntegrity(ship: SpaceShip, section: eSection): number
{
    const max = sectionMax(ship, section);
    return max > 0 ? (ship.units.hull.structure.sections[section] ?? 0) / max : 1;
}

export const SECTION_OF_SIDE: Readonly<Record<eHitSide, eSection>> = {
  [eHitSide.Bow]: eSection.Bow, [eHitSide.Port]: eSection.Midships, [eHitSide.Starboard]: eSection.Midships, [eHitSide.Stern]: eSection.Stern,
};

/**
 * The quadrant of a burst at `from`: θ is its signed angle off the heading,
 * positive to port (angles run counter-clockwise). |θ| ≤ α is the bow, |θ| ≥ 180° − α the stern,
 * and between them the beam on θ's side. A burst on the ship's own position counts as ahead.
 */
export function hitSide(ship: SpaceShip, from: Vec2, pose = ship.helm.s): eHitSide {
  const dx = from.x - pose.pos.x;
  const dy = from.y - pose.pos.y;
  // Rotating a zero vector can produce a signed zero that atan2 reads as astern.
  if (dx === 0 && dy === 0) return eHitSide.Bow;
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

function change(unit: SubSystem, status = unit.status): UnitChange
{
    return { unit: unit.spec.installationId, section: unit.spec.section, status };
}

const NO_CHANGES: readonly UnitChange[] = Object.freeze([]);

/** Simultaneous on all fittings, sequential within one. Report both boundaries on a long tick. */
export function stepUnitRepairs(ship: SpaceShip, dt: number): readonly UnitChange[]
{
    if (ship.weapons.destroyed || dt <= 0) return NO_CHANGES;
    let changes: UnitChange[] | undefined;
    for (const unit of allUnits(ship.units))
    {
        if (unit.nextRepair_s <= 0) continue;
        const failed = unit.restart_s > 0;
        unit.AdvanceRepair(dt);
        if (failed && unit.restart_s === 0) (changes ??= []).push(change(unit, eUnitStatus.Damaged));
        if (unit.restore_s === 0) (changes ??= []).push(change(unit, eUnitStatus.Normal));
    }
    if (!changes) return NO_CHANGES;
    applyUnitConsequences(ship);
    return changes;
}

export function switchable(ship: SpaceShip, unit: SubSystem): boolean
{
    return !ship.weapons.destroyed && !unit.destroyed && !unit.restart_s
        && unit !== ship.units.hull.structure && unitById(ship.units, unit.spec.installationId) === unit;
}

export function toggleUnit(ship: SpaceShip, unit: SubSystem): void
{
    if (!switchable(ship, unit)) return;
    unit.SetSwitchedOff(!unit.switchedOff);
    applyUnitConsequences(ship);
}

export interface HitResult
{
    side: eHitSide;
    section: eSection;
    structural: number;
    internal: number;
    changed: UnitChange[];
    loss: eShipLoss | null;
}

/** One common exposure, one independent event draw per local fitting. Sample work afterwards. */
function applyInternalDamage(ship: SpaceShip, section: eSection, p: number, random: () => number): UnitChange[]
{
    // A fraction p of the affected fittings fail outright.
    const failureThreshold = p * p;
    const events: { unit: SubSystem; fault: eUnitStatus.Failure | eUnitStatus.Damaged }[] = [];
    for (const unit of unitsInSection(ship.units, section))
    {
        if (unit === ship.units.hull.structure || unit.destroyed) continue;
        const roll = random();
        if (roll < p) events.push({ unit, fault: roll < failureThreshold ? eUnitStatus.Failure : eUnitStatus.Damaged });
    }

    const { min, max } = DAMAGE_TUNING.repair_s;
    const factor = DAMAGE_TUNING.repairFactor[ship.repairDifficulty];
    const increment = () => factor * (min + random() * (max - min));
    const changed: UnitChange[] = [];
    for (const { unit, fault } of events)
    {
        const before = unit.status;
        unit.ApplyFault(fault, increment);
        if (unit.status !== before) changed.push(change(unit));
    }
    return changed;
}

/** The burst pose and the section fraction both precede the hit. Structural overkill stays local. */
export function applyShipDamage(ship: SpaceShip, points: number, random: () => number, from?: Vec2,
    time = ship.helm.timeTicks * SIM_DT, pose = ship.helm.s): HitResult | null
{
    if (ship.weapons.destroyed || !(points > 0)) return null;
    const structure = ship.units.hull.structure;
    const side = from ? hitSide(ship, from, pose) : drawSide(ship, random);
    const section = SECTION_OF_SIDE[side];
    const integrityBefore = structure.sections[section] ?? 0;
    const structural = structure.AbsorbHit(section, points, random());
    const internal = Math.max(0, points - structural);

    const loss = lossOf(ship, section);
    if (loss) loseShip(ship, loss, time);
    const p = !loss && integrityBefore > 0
        ? Math.min(1, DAMAGE_TUNING.internalFactor * internal / integrityBefore) : 0;
    const changed = p > 0 ? applyInternalDamage(ship, section, p, random) : [];
    const casualty = changed.find(item => item.status === eUnitStatus.Failure) ?? changed[0];
    ship.lastHit = loss === eShipLoss.Reactor ? change(ship.units.flight.mainEngine)
        : casualty ?? { unit: structure.spec.installationId, section, status: structure.status };
    if (changed.length) applyUnitConsequences(ship);
    return { side, section, structural, internal, changed, loss };
}

function lossOf(ship: SpaceShip, section: eSection): eShipLoss | null
{
    if (ship.units.flight.mainEngine.destroyed) return eShipLoss.Reactor;
    if (ship.units.hull.structure.sections[section] !== 0) return null;
    return section === eSection.Bow ? eShipLoss.Bow : section === eSection.Midships ? eShipLoss.Split : eShipLoss.Stern;
}

/**
 * The ship is lost: the structure is DESTROYED with what its frames still hold, nobody aboard
 * answers (transponder and distress beacon fall silent), and a drive loss goes up at once. The
 * encounter plays the rest: the blast, the fragments, the countdowns.
 */
export function loseShip(ship: SpaceShip, loss: eShipLoss, time = ship.helm.timeTicks * SIM_DT): void {
  if (ship.loss !== null) return;
  const structure = ship.units.hull.structure;
  structure.Destroy();
  ship.loss = loss;
  ship.lossAt = time;
  if (ship.crew.status === eCrewStatus.Aboard) {
    const fatal = loss === eShipLoss.Reactor || loss === eShipLoss.Bow;
    ship.crew.status = fatal ? eCrewStatus.Dead : eCrewStatus.Evacuating;
    ship.crew.resolvedAt = fatal ? time : null;
  }
  if (loss === eShipLoss.Reactor) ship.reactorLost = true;
  ship.transponder.Switch(false);
  ship.beacon.Switch(false);
  applyUnitConsequences(ship);
}

/** A lasting effect of damage this tick, for the bridge's log. */
export type ShipEffect = { kind: 'airLow' } | { kind: 'loss'; loss: eShipLoss };

/** A damaged tank leaks even while coasting or deliberately switched off. */
export function leakRate(ship: SpaceShip): number
{
    const tank = ship.units.flight.tank;
    return tank.status === eUnitStatus.Damaged ? DAMAGE_TUNING.leakPerHour * tank.spec.capacity_t / 3_600 : 0;
}

/** Signed fraction per second. A sealed ship cannot lose air from a habitat fault alone. */
export function airDrain(ship: SpaceShip): number
{
    return (ship.airLossRate - ship.units.crew.habitat.effectiveness()) / DAMAGE_TUNING.airReserve_s;
}

const NO_EFFECTS: readonly ShipEffect[] = Object.freeze([]);

export function stepShipEffects(ship: SpaceShip, time: number, dt: number): readonly ShipEffect[]
{
    if (ship.weapons.destroyed || dt <= 0) return NO_EFFECTS;
    const tank = ship.units.flight.tank;
    const leak = leakRate(ship) * Math.min(tank.restore_s, dt);
    if (leak > 0) ship.helm.s.propellant = Math.max(0, ship.helm.s.propellant - leak);
    const before = ship.air;
    if (before >= 1 && ship.airLossRate === 0) return NO_EFFECTS;
    const rate = airDrain(ship);
    ship.air = before <= 0 ? 0 : Math.min(1, Math.max(0, before - rate * dt));
    if (ship.air > DAMAGE_TUNING.airLow) return NO_EFFECTS;
    const effects: ShipEffect[] = [];
    if (before > DAMAGE_TUNING.airLow) effects.push({ kind: 'airLow' });
    if (ship.air <= 0)
    {
        const untilEmpty = rate > 0 ? Math.max(0, before) / rate : 0;
        loseShip(ship, eShipLoss.Derelict, Math.max(0, time - dt + Math.min(dt, untilEmpty)));
        effects.push({ kind: 'loss', loss: eShipLoss.Derelict });
    }
    return effects;
}

/** What the units' state means for the ship's switches: a unit that is out takes its modes down. */
export function applyUnitConsequences(ship: SpaceShip): void {
  const { avionics } = ship.units;
  const lost = ship.weapons.destroyed;
  // The ship-service plant and shared SCRAM interlock feed every powered unit: a shutdown or
  // lost plant disables them. The frame needs no power, and the distress beacon has its own
  // battery, so an SOS still answers.
  const powered = !lost && powerAvailable(ship.units);
  for (const unit of allUnits(ship.units)) {
    unit.powered = powered || unit === ship.units.hull.structure;
  }
  if (!powered && !ship.beacon.On) ship.transponder.Switch(false);
  // The search and fire-control radars are separate units: each failure takes down only its own.
  // The fire-control radar also needs the CMS, which hands it the track.
  if (lost || avionics.radar.effectiveness() === 0) avionics.radar.SetOn(false);
  if (lost || avionics.fireControl.effectiveness() === 0 || avionics.cms.effectiveness() === 0) avionics.fireControl.Disarm();
  // The jammer belongs to the EW suite: only that unit takes it down.
  if (lost || avionics.ew.effectiveness() === 0) ship.ew.jammer = false;
  syncFlightUnits(ship);
}
