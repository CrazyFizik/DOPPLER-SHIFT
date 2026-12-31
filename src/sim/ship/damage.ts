/** Section integrity, local equipment faults and ship loss. Durations use the simulation clock. */
import { VesselSection } from '../VesselSection';
import { orderCoast, setFlightEffectiveness } from './flightState';
import type { SpaceShip } from './spaceShip';
import { HULL_SECTIONS, type SubSystem, type UnitChange } from './subsystem';
import { allUnits, powerAvailable, unitById, unitsInSection } from './units';
import type { Vec2 } from '../vec';
import { SIM_DT } from '../clock';
import { eHitSide, eSection, eShipLoss, eUnitStatus } from './enums';
import { DAMAGE_TUNING } from './damageTuning';

export { DAMAGE_TUNING };

export function syncFlightUnits(ship: SpaceShip): void
{
    const { computer, tank, mainEngine, rcs } = ship.units.flight;
    const intact = !ship.Destroyed;
    if ((!intact || !computer.effectiveness()) && ship.helm.orderKind !== 'coast') orderCoast(ship.helm);
    const fed = intact && tank.effectiveness() > 0;
    // At the same throttle a damaged engine draws more propellant for less thrust.
    // F = flow × Ve. Install the same Ve in flight, fuel budgets and route forecasts.
    const exhaust = mainEngine.status === eUnitStatus.Damaged
        ? DAMAGE_TUNING.damagedThrust / DAMAGE_TUNING.damagedFlow : 1;
    setFlightEffectiveness(ship.helm, fed ? mainEngine.effectiveness() : 0, fed ? rcs.effectiveness() : 0, exhaust);
}

/** A tender restores structure as well as the installations. Leave operator switches alone. */
export function repairShip(ship: SpaceShip): void
{
    if (ship.Destroyed) return;
    for (const unit of allUnits(ship.units)) unit.Restore();
    ship.SetAirReserve(1, 0);
    applyUnitConsequences(ship);
}

export function needsRepair(ship: SpaceShip): boolean
{
    if (ship.Destroyed) return false;
    return ship.units.hull.structure.status === eUnitStatus.Damaged || ship.air < 1 || ship.airLossRate > 0
        || allUnits(ship.units).some(unit => unit.destroyed || unit.worn);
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
 * the integrity, and a beam hit by an even toss.
 */
function drawSide(ship: SpaceShip, random: () => number): eHitSide {
  const { maxIntegrity, sectionIntegrity } = ship.units.hull.structure.spec;
  let roll = random() * maxIntegrity;
  let section: eSection = HULL_SECTIONS[HULL_SECTIONS.length - 1];
  for (const candidate of HULL_SECTIONS) {
    roll -= sectionIntegrity[candidate];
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

/** Simultaneous on all fittings. A repaired unit runs again, DAMAGED until a yard or a repair ship restores it. */
export function stepUnitRepairs(ship: SpaceShip, dt: number): readonly UnitChange[]
{
    if (ship.Destroyed || dt <= 0) return NO_CHANGES;
    let changes: UnitChange[] | undefined;
    for (const unit of allUnits(ship.units))
    {
        if (unit.repair_s <= 0) continue;
        unit.AdvanceRepair(dt);
        if (unit.repair_s === 0) (changes ??= []).push(change(unit));
    }
    if (!changes) return NO_CHANGES;
    applyUnitConsequences(ship);
    return changes;
}

export function switchable(ship: SpaceShip, unit: SubSystem): boolean
{
    return !ship.Destroyed && !unit.destroyed && !unit.repair_s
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
    const fittings = unitsInSection(ship.units, section).filter(unit => unit !== ship.units.hull.structure && !unit.destroyed);
    const events = VesselSection.Faults(fittings, p, random);
    const { min, max } = DAMAGE_TUNING.repair_s;
    const factor = DAMAGE_TUNING.repairFactor[ship.repairDifficulty];
    const increment = () => factor * (min + random() * (max - min));
    const changed: UnitChange[] = [];
    for (const { unit, grave } of events)
    {
        const before = unit.status;
        unit.ApplyFault(grave ? increment() + increment() : increment());
        if (unit.status !== before) changed.push(change(unit));
    }
    return changed;
}

/** The burst pose and the section fraction both precede the hit. Structural overkill stays local. */
export function applyShipDamage(ship: SpaceShip, points: number, random: () => number, from?: Vec2,
    time = ship.helm.timeTicks * SIM_DT, pose = ship.helm.s): HitResult | null
{
    if (ship.Destroyed || !(points > 0)) return null;
    const structure = ship.units.hull.structure;
    const side = from ? hitSide(ship, from, pose) : drawSide(ship, random);
    const section = SECTION_OF_SIDE[side];
    const { structural, internal, failureProbability } = structure.TakeHit(section, points, random());
    const loss = lossOf(ship, section);
    if (loss) loseShip(ship, loss, time);
    const changed = !loss && failureProbability > 0 ? applyInternalDamage(ship, section, failureProbability, random) : [];
    const casualty = changed.find(item => item.status === eUnitStatus.Failure) ?? changed[0];
    ship.RecordHit(loss === eShipLoss.Reactor ? change(ship.units.flight.mainEngine)
        : casualty ?? { unit: structure.spec.installationId, section, status: structure.status });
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
  ship.Lose(loss, time);
}

/** A lasting effect of damage this tick, for the bridge's log. */
export type ShipEffect = { kind: 'airLow' } | { kind: 'loss'; loss: eShipLoss };

/** A struck tank leaks until it is restored: under repair, while coasting and when switched off. */
export function leakRate(ship: SpaceShip): number
{
    const tank = ship.units.flight.tank;
    return tank.worn && !tank.destroyed ? DAMAGE_TUNING.leakPerHour * tank.spec.capacity_t / 3_600 : 0;
}

/** Signed fraction per second. A sealed ship cannot lose air from a habitat fault alone. */
export function airDrain(ship: SpaceShip): number
{
    return (ship.airLossRate - ship.units.crew.habitat.effectiveness()) / DAMAGE_TUNING.airReserve_s;
}

const NO_EFFECTS: readonly ShipEffect[] = Object.freeze([]);

export function stepShipEffects(ship: SpaceShip, time: number, dt: number): readonly ShipEffect[]
{
    if (ship.Destroyed || dt <= 0) return NO_EFFECTS;
    const leak = leakRate(ship) * dt;
    if (leak > 0) ship.helm.s.propellant = Math.max(0, ship.helm.s.propellant - leak);
    const before = ship.air;
    if (before >= 1 && ship.airLossRate === 0) return NO_EFFECTS;
    const rate = airDrain(ship);
    ship.SetAirReserve(before <= 0 ? 0 : before - rate * dt);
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
  const lost = ship.Destroyed;
  // The ship-service plant and shared SCRAM interlock feed every powered unit: a shutdown or
  // lost plant disables them. The frame needs no power. The transponder and the distress beacon
  // share a battery of their own: a power loss leaves both as the captain set them.
  const powered = !lost && powerAvailable(ship.units);
  for (const unit of allUnits(ship.units)) {
    unit.powered = powered || unit === ship.units.hull.structure;
  }
  // The search and fire-control radars are separate units: each failure takes down only its own.
  // A failed CMS drops reception and automatic tracking. An already radiating aerial can keep its bearing.
  if (lost || avionics.radar.effectiveness() === 0) avionics.radar.SetOn(false);
  if (lost || avionics.fireControl.effectiveness() === 0) avionics.fireControl.Disarm();
  if (lost || avionics.cms.effectiveness() === 0) ship.StopReception();
  if (ship.Cmee.Busy && !ship.Cmee.effectiveness()) ship.Cmee.Abort();
  // The jammer and repeater belong to the EW suite: power loss drops jamming, failure aborts DRFM.
  if (lost || avionics.ew.effectiveness() === 0) ship.ew.jammer = false;
  if (lost || avionics.ew.status === eUnitStatus.Failure || avionics.ew.status === eUnitStatus.Destroyed) {
    ship.ew.drfm.ghosts = [];
    ship.ew.drfm.until = 0;
  }
  syncFlightUnits(ship);
}
