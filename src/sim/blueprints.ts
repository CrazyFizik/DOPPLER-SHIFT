import { EwBlueprints, type IEwBlueprint } from './sensors/catalog/EwBlueprints';
import { CmeeBlueprints, type ICmeeBlueprint } from './weapons/catalog/CmeeBlueprints';
import { PDS_SETS, type PdsBlueprint } from './weapons/catalog/pdsBlueprints';
import { TORPEDO_TYPES, TorpedoCatalogue } from './weapons/catalog/TorpedoCatalogue';
import type { TorpedoType } from './weapons/catalog/TorpedoBlueprint';
import { RadarBlueprints, type IFireControlBlueprint, type IRadarBlueprint, type ISearchRadarBlueprint } from './sensors/catalog/RadarBlueprints';
import { deg } from './vec';
import type { InertialRatings } from './flight/inertial/dynamics';
import { RCS_CHANNEL_SHARE, type VernierRatings } from './flight/vernier/dynamics';

import { engineModel, hullLayoutId, type HullLayoutId } from './ship/equipment';
import ships from '../../data/ships.json';
import { checkOneOf, checkShape, dataError, freezeData } from './data';
import { eFaction, eShipType, eShipyard, eSide, eService, eTubeSize } from './ship/enums';
import { factionSide } from './factions';
import { SHIP_TYPES } from './ship/registry';

/**
 * Ship blueprint: every design parameter of a ship class, in human units (t, kN, km/s, MW,
 * degrees), grouped the way Atomic Rockets "Basic Design" breaks a spacecraft down by mass:
 *   propulsion bus — thruster system (engine, propellant tanks, RCS) + power plant;
 *   propellant     — the reaction mass in the tanks;
 *   structure      — spine, frames, mounts;
 *   payload        — what the ship is for: habitat and crew, command, sensors, weapons, cargo.
 * Dry and wet mass are not entered: massBudget() adds the groups up. The simulation uses the
 * derived ShipSpec.
 */
export interface ShipBlueprint {
  id: string;
  name: string;
  role: string;
  /** Fleet class; the rank follows from the registered mass (ship/registry.ts). */
  shipType: eShipType;
  /** Construction licence, independent of the current fleet rosters. */
  shipyard: eShipyard;
  /** Independent cruising or formation service; checked against the registered fleet role. */
  service: eService;
  /** Installed equipment and its position in the structural sections. */
  layout: HullLayoutId;
  thruster: {
    engine: ReturnType<typeof engineModel>;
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
  /** Frame of each section, by what it bears and how well it is protected. Its points follow from it. */
  structure: { bow_t: number; mid_t: number; stern_t: number };
  payload: {
    crew: number; habitat_t: number; command_t: number; sensors_t: number; weapons_t: number;
    /** Freight, service stores and handling gear. Carried mass is fixed; transfers are not simulated. */
    cargo_t: number;
  };
  /** The installed radar set (its mass is part of `payload.sensors_t`). */
  radar: IRadarBlueprint;
  /** The installed EW suite: jammer and DRFM (its mass is part of `payload.sensors_t`). */
  ew: IEwBlueprint;
  /** Initial magazine by torpedo family. The installed tubes determine the size. */
  loadout: Partial<Record<TorpedoType, number>>;
  /** Number of installed tubes, each with its own loader. */
  tubes: number;
  /** Layout units per position. The same fit applies to all families aboard. */
  tubeSize: eTubeSize;
  /** The point defence set (its mass is part of `payload.weapons_t`). */
  pds: PdsBlueprint;
  /** The loaded broadside dispenser is included in weapons_t. */
  cmee: ICmeeBlueprint;
}

// A loadout may use any subset of the catalogue, including families absent from the active fleet.
/** The only side a restricted design can serve; a public design may serve any. */
export function shipyardFaction(bp: ShipBlueprint): eFaction | undefined
{
    switch (bp.shipyard)
    {
        case eShipyard.MartianRepublic: return eFaction.MartianRepublic;
        case eShipyard.SolarEmpire: return eFaction.SolarEmpire;
        case eShipyard.Public: return undefined;
    }
}

/** Only a restricted design identifies a unique possible operator. */
export function exclusiveOperator(bp: ShipBlueprint): eSide | undefined
{
    const faction = shipyardFaction(bp);
    return faction === undefined ? undefined : factionSide(faction);
}

export function canCommission(bp: ShipBlueprint, side: eSide): boolean
{
    return bp.shipyard === eShipyard.Public || exclusiveOperator(bp) === side;
}

type RawShip = Omit<(typeof ships.ships)[keyof typeof ships.ships], 'loadout'> & { loadout?: ShipBlueprint['loadout'] };

/** Sailing stock is inside weapons_t. Reloading and launching do not change flight dry mass. */
export function loadoutMass_t(bp: Pick<ShipBlueprint, 'loadout' | 'tubeSize'>): number
{
    if (bp.tubeSize === eTubeSize.None) return 0;
    let kg = 0;
    for (const type of TORPEDO_TYPES) kg += (bp.loadout[type] ?? 0) * TorpedoCatalogue.Get(type, bp.tubeSize).fullMass_kg;
    return kg / 1_000;
}

/** The whole frame, t. */
export function structureMass_t(bp: Pick<ShipBlueprint, 'structure'>): number
{
    return bp.structure.bow_t + bp.structure.mid_t + bp.structure.stern_t;
}

function checkMeasurements(record: object, path: string): void {
  for (const [field, value] of Object.entries(record)) {
    if (field === 'note' || field === 'loadout') continue;
    const at = `${path}.${field}`;
    if (typeof value === 'number' && (!Number.isFinite(value) || value < 0))
      dataError('ships.json', at, 'expected a finite non-negative measurement');
    if (value !== null && typeof value === 'object') checkMeasurements(value, at);
  }
}

/**
 * The ships as built: data/ships.json (one entry per design; edit there). Components are named by
 * model keys. The fleet registers select these designs by navy and ship type.
 */
export function readShipBlueprints(raw: Readonly<Record<string, RawShip>>): Readonly<Record<string, ShipBlueprint>> {
  checkShape('ships.json', raw, ships.ships.burevestnik, ['loadout']);
  const component = <T>(set: Readonly<Record<string, T>>, file: string, id: string, at: string): T =>
    Object.hasOwn(set, id) ? set[id] : dataError('ships.json', at, `no "${id}" in data/${file}`);
  const built = Object.fromEntries(Object.entries(raw).map(([key, entry]) => [key, {
    ...entry,
    id: key,
    layout: hullLayoutId(entry.layout, `${key}.layout`),
    thruster: { ...entry.thruster, engine: engineModel(entry.thruster.engine, `${key}.thruster.engine`) },
    shipType: checkOneOf('ships.json', `${key}.shipType`, entry.shipType, Object.values(eShipType)),
    shipyard: checkOneOf('ships.json', `${key}.shipyard`, entry.shipyard, Object.values(eShipyard)),
    service: checkOneOf('ships.json', `${key}.service`, entry.service, Object.values(eService)),
    radar: RadarBlueprints.Fit(component<ISearchRadarBlueprint>(RadarBlueprints.Search, 'radars.json', entry.radar, `${key}.radar`),
      component<IFireControlBlueprint>(RadarBlueprints.FireControl, 'fireControl.json', entry.fireControl, `${key}.fireControl`)),
    ew: component<IEwBlueprint>(EwBlueprints, 'ew.json', entry.ew, `${key}.ew`),
    cmee: component<ICmeeBlueprint>(CmeeBlueprints, 'cmee.json', entry.cmee, `${key}.cmee`),
    pds: component<PdsBlueprint>(PDS_SETS, 'pds.json', entry.pds, `${key}.pds`),
    loadout: (entry.loadout === undefined ? {} : entry.loadout) as ShipBlueprint['loadout'],
  } satisfies ShipBlueprint]));
  for (const [key, ship] of Object.entries(built)) {
    checkMeasurements(raw[key], key);
    if (ship.service !== SHIP_TYPES[ship.shipType].service)
      dataError('ships.json', `${key}.service`, 'service does not match the registered fleet class');
    if (ship.thruster.rcs.exhaustVelocity_kms <= 0) dataError('ships.json', `${key}.thruster.rcs.exhaustVelocity_kms`, 'expected a positive exhaust velocity');
    if (ship.massGeometry.dryLength_m <= 0) dataError('ships.json', `${key}.massGeometry.dryLength_m`, 'expected a positive dry length');
    const mass = massBudget(ship);
    if (!(mass.dry > 0) || !Number.isFinite(mass.wet)) dataError('ships.json', key, 'expected positive dry mass and finite registered mass');
    if (!Number.isSafeInteger(ship.payload.crew)) dataError('ships.json', `${key}.payload.crew`, 'expected a non-negative crew count');
    if (!Number.isSafeInteger(ship.tubes) || ship.tubes < 0) dataError('ships.json', `${key}.tubes`, 'expected a non-negative tube count');
    const size = ship.tubeSize;
    const valid = ship.tubes === 0 ? size === eTubeSize.None
      : ship.tubes === 1 ? size === eTubeSize.Standard
      : ship.tubes === 2 ? [eTubeSize.Standard, eTubeSize.Medium, eTubeSize.Heavy].includes(size)
      : ship.tubes === 4 && (size === eTubeSize.Standard || size === eTubeSize.Medium);
    if (!valid) dataError('ships.json', `${key}.tubeSize`, 'incompatible tube count and size');
    if (ship.loadout === null || typeof ship.loadout !== 'object' || Array.isArray(ship.loadout))
      dataError('ships.json', `${key}.loadout`, 'expected a map of torpedo counts');
    for (const [type, count] of Object.entries(ship.loadout)) {
      checkOneOf('ships.json', `${key}.loadout.${type}`, type, TORPEDO_TYPES);
      if (!Number.isSafeInteger(count) || count < 0) dataError('ships.json', `${key}.loadout.${type}`, 'expected a non-negative round count');
      if (count > 0 && !ship.tubes) dataError('ships.json', `${key}.loadout.${type}`, 'stock requires a fitted tube');
    }
    if (ship.payload.sensors_t < ship.radar.mass_t + ship.radar.fireControl.mass_t + ship.ew.mass_t)
      dataError('ships.json', `${key}.payload.sensors_t`, 'installed electronics exceed the sensor mass budget');
    const defence = ship.pds.mass_t + ship.cmee.mass_t;
    if (ship.payload.weapons_t < defence)
      dataError('ships.json', `${key}.payload.weapons_t`, 'installed point defence and CMEE exceed the weapons mass budget');
    if (ship.payload.weapons_t < defence + loadoutMass_t(ship))
      dataError('ships.json', `${key}.loadout`, 'sailing stock exceeds the remaining mission bay allowance');
  }
  return freezeData(built);
}

export const SHIPS = readShipBlueprints(ships.ships);

/** Reference designs use the same full blueprint checks but cannot enter a fleet roster. */
export const REFERENCE_PROJECTS = readShipBlueprints(ships.referenceProjects);
for (const id of Object.keys(REFERENCE_PROJECTS))
{
  if (Object.hasOwn(SHIPS, id))
    dataError('ships.json', `referenceProjects.${id}`, 'already registered as an active design');
}

/** Burevestnik: the player's corvette (still KESTREL_BLUEPRINT in code). */
export const KESTREL_BLUEPRINT: ShipBlueprint = SHIPS.burevestnik;
/** Hardy: an unarmed merchant sharing Swift's drive and ship-service power plant. */
export const TRADER_BLUEPRINT: ShipBlueprint = SHIPS.trader;

/**
 * Mass breakdown, Atomic Rockets notation (t):
 *   M_TS thruster system, M_PP power plant, M_PS = M_TS + M_PP propulsion system,
 *   M_ST structure, M_PL payload, M_I = M_PS + M_ST inert, M_E = M_I + M_PL dry,
 *   M_PT propellant, M = M_E + M_PT wet; R = M / M_E mass ratio,
 *   λ = M_PL / M payload fraction, δ = M_I / M inert fraction.
 * Dry mass includes carried cargo and service fuel; only the flight tank is consumed by M8.
 */
export function massBudget(bp: ShipBlueprint) {
  const t = bp.thruster;
  const thruster = t.engine.mass_t + t.tanks_t + t.rcs.mass_t;
  const powerPlant = bp.powerPlant.mass_t;
  const propulsion = thruster + powerPlant;
  const structure = structureMass_t(bp);
  const p = bp.payload;
  const payload = p.habitat_t + p.command_t + p.sensors_t + p.weapons_t + p.cargo_t;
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

/** Full-load main-drive acceleration of a design, km/s²: the default ceiling on commanded
 * acceleration. Draining tanks raise the drive's capability above it; the ceiling stays. */
export function designAcceleration(bp: ShipBlueprint): number {
  const spec = specFromBlueprint(bp);
  return spec.maxThrust / (1000 * (spec.dryMass + spec.propellantCapacity));
}

/** Transverse mass properties for M5/M6, assuming the payload is centred on the thrust axis. */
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

/** Main engine and verniers share the blueprint's mass budget; propellant species are not tracked. */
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
