import { EW_SUITES, type EwBlueprint } from './sensors/ewBlueprints';
import { PDS_SETS, type PdsBlueprint } from './weapons/pdsBlueprints';
import type { TorpedoType } from './weapons/torpedoBlueprints';
import { RADARS, type RadarBlueprint } from './sensors/radarBlueprints';
import { deg } from './vec';
import type { InertialRatings } from './flight/inertial/dynamics';
import { RCS_CHANNEL_SHARE, type VernierRatings } from './flight/vernier/dynamics';
import { FLEET_CLASSES, type FleetClass } from './ship/registry';
import ships from '../../data/ships.json';
import { checkOneOf, checkShape, dataError } from './data';

/**
 * Ship blueprint: every design parameter of a ship class, in human units (t, kN, km/s, MW,
 * degrees), grouped the way Atomic Rockets "Basic Design" breaks a spacecraft down by mass
 * (DOPPLER SHIFT/docs/design/ship_design.md):
 *   propulsion bus — thruster system (engine, propellant tanks, RCS) + power plant;
 *   propellant     — the reaction mass in the tanks;
 *   structure      — spine, frames, mounts;
 *   payload        — what the ship is for: habitat and crew, command, sensors, weapons.
 * Dry and wet mass are not entered: massBudget() adds the groups up. The simulation uses the
 * derived ShipSpec.
 */
export interface ShipBlueprint {
  id: string;
  name: string;
  role: string;
  /** Fleet class; the rank follows from the registered mass (ship/registry.ts). */
  fleetClass: FleetClass;
  thruster: {
    engine: { name: string; mass_t: number; thrust_kN: number; exhaustVelocity_kms: number };
    /** Empty propellant tanks. */
    tanks_t: number;
    rcs: {
      mass_t: number;
      /** Rated at full main tank. The inertial models use this rating to size the torque. */
      angularAccel_degs2: number;
      maxTurnRate_degs: number;
      /** Installed RCS force rating before the M7/M8 channel split. */
      translationThrust_kN: number;
      exhaustVelocity_kms: number;
    };
  };
  /** Electricity for the ship's systems, with its radiators. */
  powerPlant: { mass_t: number; electric_MW: number };
  propellant: { kind: string; capacity_t: number };
  /** Centred dry rod and centred cylindrical propellant distribution for pitch/yaw. */
  massGeometry: { dryLength_m: number; tankLength_m: number; tankRadius_m: number };
  structure: { mass_t: number };
  payload: { crew: number; habitat_t: number; command_t: number; sensors_t: number; weapons_t: number };
  /** The installed radar set (its mass is part of `payload.sensors_t`). */
  radar: RadarBlueprint;
  /** The installed EW suite: jammer, DRFM and decoys (its mass is part of `payload.sensors_t`). */
  ew: EwBlueprint;
  /** Torpedoes carried, by type (torpedoBlueprints.ts): the magazine when the ship sails. */
  loadout: Partial<Record<TorpedoType, number>>;
  /** Torpedo tubes, each with its own loader: 4 on a corvette, more on bigger classes. */
  tubes: number;
  /** The point defence set (its mass is part of `payload.weapons_t`). */
  pds: PdsBlueprint;
}

type RawShip = (typeof ships.ships)[keyof typeof ships.ships];

/**
 * The ships as built: data/ships.json (one entry per design; edit there). Components are named by
 * their set's key in data/radars.json, data/ew.json and data/pds.json; `royalFleet` names the
 * Royal Fleet's design for each class (fleetBlueprints.ts).
 */
export const SHIPS: Readonly<Record<string, ShipBlueprint>> = (() => {
  const raw = ships.ships as Record<string, RawShip>;
  checkShape('ships.json', raw, raw.burevestnik, ['loadout']);
  const component = <T>(set: Readonly<Record<string, T>>, file: string, id: string, at: string): T =>
    set[id] ?? dataError('ships.json', at, `no "${id}" in data/${file}`);
  const built = Object.fromEntries(Object.entries(raw).map(([key, entry]) => [key, {
    ...entry,
    id: key,
    fleetClass: checkOneOf('ships.json', `${key}.fleetClass`, entry.fleetClass, Object.keys(FLEET_CLASSES) as FleetClass[]),
    radar: component<RadarBlueprint>(RADARS, 'radars.json', entry.radar, `${key}.radar`),
    ew: component<EwBlueprint>(EW_SUITES, 'ew.json', entry.ew, `${key}.ew`),
    pds: component<PdsBlueprint>(PDS_SETS, 'pds.json', entry.pds, `${key}.pds`),
    loadout: entry.loadout as ShipBlueprint['loadout'],
  } satisfies ShipBlueprint]));
  // A design's registered mass falls in its ship type's band.
  for (const [key, ship] of Object.entries(built)) {
    const band = FLEET_CLASSES[ship.fleetClass].mass_t;
    const mass = massBudget(ship).wet;
    if (band && (mass < band[0] || mass >= band[1])) {
      dataError('ships.json', key, `${mass} t is outside the ${FLEET_CLASSES[ship.fleetClass].name.toLowerCase()} band ${band[0]}–${band[1]} t`);
    }
  }
  return built;
})();

/** Burevestnik: the player's corvette (still KESTREL_BLUEPRINT in code). */
export const KESTREL_BLUEPRINT: ShipBlueprint = SHIPS.burevestnik;
/** A raider: the Kestrel hull with a patrol array. */
export const RAIDER_BLUEPRINT: ShipBlueprint = SHIPS.raider;
/** A merchant: the Kestrel hull with a navigation radar. */
export const TRADER_BLUEPRINT: ShipBlueprint = SHIPS.trader;

/**
 * Mass breakdown, Atomic Rockets notation (t):
 *   M_TS thruster system, M_PP power plant, M_PS = M_TS + M_PP propulsion system,
 *   M_ST structure, M_PL payload, M_I = M_PS + M_ST inert, M_E = M_I + M_PL dry,
 *   M_PT propellant, M = M_E + M_PT wet; R = M / M_E mass ratio,
 *   λ = M_PL / M payload fraction, δ = M_I / M inert fraction.
 */
export function massBudget(bp: ShipBlueprint) {
  const t = bp.thruster;
  const thruster = t.engine.mass_t + t.tanks_t + t.rcs.mass_t;
  const powerPlant = bp.powerPlant.mass_t;
  const propulsion = thruster + powerPlant;
  const structure = bp.structure.mass_t;
  const p = bp.payload;
  const payload = p.habitat_t + p.command_t + p.sensors_t + p.weapons_t;
  const inert = propulsion + structure;
  const dry = inert + payload;
  const propellant = bp.propellant.capacity_t;
  const wet = dry + propellant;
  return {
    thruster,
    powerPlant,
    propulsion,
    structure,
    payload,
    inert,
    dry,
    propellant,
    wet,
    massRatio: wet / dry,
    payloadFraction: payload / wet,
    inertFraction: inert / wet,
  };
}

/** Ratings shared by the installed flight models, in t, kN, km/s and radians. */
export interface ShipSpec {
  dryMass: number;
  propellantCapacity: number;
  exhaustVelocity: number;
  maxThrust: number;
  maxAngAccel: number;
  maxAngRate: number;
  rcsThrust: number;
  rcsExhaustVelocity: number;
}

export function specFromBlueprint(bp: ShipBlueprint): ShipSpec {
  const t = bp.thruster;
  return {
    dryMass: massBudget(bp).dry,
    propellantCapacity: bp.propellant.capacity_t,
    exhaustVelocity: t.engine.exhaustVelocity_kms,
    maxThrust: t.engine.thrust_kN,
    maxAngAccel: deg(t.rcs.angularAccel_degs2),
    maxAngRate: deg(t.rcs.maxTurnRate_degs),
    rcsThrust: t.rcs.translationThrust_kN,
    rcsExhaustVelocity: t.rcs.exhaustVelocity_kms,
  };
}

export const KESTREL: ShipSpec = specFromBlueprint(KESTREL_BLUEPRINT);

/** Transverse mass properties for M5/M6, using the centred design in docs/flight/angular-dynamics.md. */
export function inertialRatingsFromBlueprint(bp: ShipBlueprint): InertialRatings {
  const spec = specFromBlueprint(bp);
  const geometry = bp.massGeometry;
  const dryInertia = spec.dryMass * 1000 * geometry.dryLength_m ** 2 / 12;
  // Remaining fuel occupies the same envelope at all fills (symmetric draw).
  const propellantInertiaPerTonne = 1000 * (geometry.tankLength_m ** 2 + 3 * geometry.tankRadius_m ** 2) / 12;
  const fullInertia = dryInertia + spec.propellantCapacity * propellantInertiaPerTonne;
  return {
    dryMass: spec.dryMass,
    propellantCapacity: spec.propellantCapacity,
    thrust: spec.maxThrust,
    exhaustVelocity: spec.exhaustVelocity,
    maxTurnRate: spec.maxAngRate,
    dryInertia,
    propellantInertiaPerTonne,
    maxTorque: fullInertia * spec.maxAngAccel,
  };
}

/** The main engine and verniers draw from the same blueprint hydrogen load. */
export function vernierRatingsFromBlueprint(bp: ShipBlueprint): VernierRatings {
  const ratings = inertialRatingsFromBlueprint(bp);
  const rcs = bp.thruster.rcs;
  return {
    ...ratings,
    rcsThrust: rcs.translationThrust_kN,
    rcsExhaustVelocity: rcs.exhaustVelocity_kms,
  };
}

/** Derived performance figures of a blueprint (for docs, tests and the HUD). */
export function blueprintSummary(bp: ShipBlueprint) {
  const spec = specFromBlueprint(bp);
  const fullMass = spec.dryMass + spec.propellantCapacity;
  const engine = bp.thruster.engine;
  // A rest-to-rest half turn reaches either the triangular peak or the rate cap.
  const peakRate = Math.min(Math.sqrt(Math.PI * spec.maxAngAccel), spec.maxAngRate);
  let flipTime = Infinity;
  if (peakRate > 0) {
    flipTime = Math.PI / peakRate + peakRate / spec.maxAngAccel;
  }
  return {
    deltaV_kms: spec.exhaustVelocity * Math.log(fullMass / spec.dryMass),
    accelFull_ms2: spec.maxThrust / fullMass,
    accelDry_ms2: spec.maxThrust / spec.dryMass,
    fullBurnTime_s: spec.propellantCapacity / (spec.maxThrust / spec.exhaustVelocity / 1000),
    /** Jet (thrust) power F·Ve/2: what the reactor must put into the exhaust; it sets the plume. */
    jetPower_GW: (spec.maxThrust * spec.exhaustVelocity) / 2 / 1000, // kN·km/s = MW
    /** Engine thrust-to-weight F / (m_engine·g₀). */
    engineThrustToWeight: engine.thrust_kN / (engine.mass_t * 9.80665),
    flipTime_s: flipTime,
    /** M7/M8 sideways acceleration at launch, with the translation channel fully open. */
    rcsAccelFull_ms2: RCS_CHANNEL_SHARE * spec.rcsThrust / fullMass,
  };
}
