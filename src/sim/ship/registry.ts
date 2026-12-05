import { eShipTypeCode, ePennantFamily, eService, eHullType, eFleetClass, eRank, eSide, eRelation, eStandardIdentity } from './enums';

export interface FleetClassEntry {
  name: string;
  prefix: eShipTypeCode;
  group: ePennantFamily;
  service: eService;
  hull: eHullType;
  /** Approximate design masses in tonnes. Zero and infinity leave an end open; null means no guideline. */
  mass_t: readonly [number, number] | null;
}

/**
 * The project catalogue supplies the exact type. Mass ranges give authors a starting point.
 * Corvettes are commonly around 500–1,250/1,500 t, with designs up to roughly 2,000–3,000 t.
 * Frigate and destroyer design ranges overlap. Only the registered rank is derived from mass.
 */
export const FLEET_CLASSES = {
  [eFleetClass.PatrolCraft]: { name: 'Patrol craft', prefix: eShipTypeCode.PC, group: ePennantFamily.P, service: eService.Formation, hull: eHullType.Starship, mass_t: [0, 500] },
  [eFleetClass.Boat]: { name: 'Patrol boat', prefix: eShipTypeCode.PB, group: ePennantFamily.P, service: eService.Formation, hull: eHullType.Starship, mass_t: [0, 500] },
  [eFleetClass.TorpedoBoat]: { name: 'Torpedo boat', prefix: eShipTypeCode.PT, group: ePennantFamily.P, service: eService.Formation, hull: eHullType.Starship, mass_t: [0, 500] },
  [eFleetClass.FastAttackCraft]: { name: 'Fast attack craft', prefix: eShipTypeCode.FAC, group: ePennantFamily.P, service: eService.Formation, hull: eHullType.Starship, mass_t: [0, 500] },
  [eFleetClass.PatrolShip]: { name: 'Patrol ship', prefix: eShipTypeCode.PG, group: ePennantFamily.P, service: eService.Formation, hull: eHullType.Starship, mass_t: [500, 1_500] },
  [eFleetClass.Corvette]: { name: 'Corvette', prefix: eShipTypeCode.FS, group: ePennantFamily.F, service: eService.Independent, hull: eHullType.Starship, mass_t: [500, 1_500] },
  [eFleetClass.Frigate]: { name: 'Frigate', prefix: eShipTypeCode.FF, group: ePennantFamily.F, service: eService.Independent, hull: eHullType.Starship, mass_t: [2_000, 8_000] },
  [eFleetClass.Destroyer]: { name: 'Destroyer', prefix: eShipTypeCode.DD, group: ePennantFamily.D, service: eService.Formation, hull: eHullType.Starship, mass_t: [3_000, 9_000] },
  [eFleetClass.Cruiser]: { name: 'Cruiser', prefix: eShipTypeCode.CC, group: ePennantFamily.C, service: eService.Independent, hull: eHullType.Starcruiser, mass_t: [5_000, 20_000] },
  [eFleetClass.LightCruiser]: { name: 'Light cruiser', prefix: eShipTypeCode.CL, group: ePennantFamily.C, service: eService.Independent, hull: eHullType.Starcruiser, mass_t: null },
  [eFleetClass.Battleship]: { name: 'Battleship', prefix: eShipTypeCode.BB, group: ePennantFamily.R, service: eService.Formation, hull: eHullType.Starcruiser, mass_t: null },
  [eFleetClass.Battlecruiser]: { name: 'Battlecruiser', prefix: eShipTypeCode.BC, group: ePennantFamily.R, service: eService.Formation, hull: eHullType.Starcruiser, mass_t: [25_000, Infinity] },
  [eFleetClass.Carrier]: { name: 'Aircraft-carrying cruiser', prefix: eShipTypeCode.CV, group: ePennantFamily.R, service: eService.Formation, hull: eHullType.Starcruiser, mass_t: null },
  [eFleetClass.Auxiliary]: { name: 'Fleet auxiliary', prefix: eShipTypeCode.AA, group: ePennantFamily.A, service: eService.Formation, hull: eHullType.Starship, mass_t: null },
  [eFleetClass.Merchant]: { name: 'Merchant', prefix: eShipTypeCode.MS, group: ePennantFamily.M, service: eService.Independent, hull: eHullType.Starship, mass_t: null },
} as const satisfies Readonly<Record<eFleetClass, FleetClassEntry>>;

/**
 * What a rank is worth: each rank up doubles it. The score for a kill and the commander's
 * weighing of forces both count in these units.
 */
export const RANK_VALUE: Readonly<Record<eRank, number>> = { [eRank.IV]: 1, [eRank.III]: 2, [eRank.II]: 4, [eRank.I]: 8 };

/**
 * Registration uses the full-load design mass. An echo estimate uses the observed ship's current mass.
 * The bands are I from 5,000 t, II from 1,500 t, III from 500 t and IV below 500 t.
 */
export function rankOf(mass_t: number): eRank {
  if (mass_t >= 5_000) return eRank.I;
  if (mass_t >= 1_500) return eRank.II;
  if (mass_t >= 500) return eRank.III;
  return eRank.IV;
}

/**
 * The three powers of the sector. The player's Imperial Fleet raids the Royal Fleet (HMS);
 * Traders are everyone else, minding their own business. Ship names follow shipNames.ts.
 */
export const FACTIONS: Readonly<Record<eSide, { name: string; short: string }>> = {
  [eSide.Blue]: { name: 'Imperial Fleet', short: 'IF' },
  [eSide.Red]: { name: 'Royal Fleet', short: 'RF' },
  [eSide.Neutral]: { name: 'Traders', short: 'TRD' },
};

export function relationTo(observer: eSide, observed?: eSide): eRelation {
  if (!observed) return eRelation.Unknown;
  if (observer === eSide.Neutral || observed === eSide.Neutral) return eRelation.Neutral;
  return observer === observed ? eRelation.Friendly : eRelation.Hostile;
}

/** The affiliation a standard identity gives a contact's symbol and the captains' rules. */
const RELATION_OF: Readonly<Record<eStandardIdentity, eRelation>> = {
  [eStandardIdentity.Pending]: eRelation.Unknown,
  [eStandardIdentity.Unknown]: eRelation.Unknown,
  [eStandardIdentity.AssumedFriend]: eRelation.Friendly,
  [eStandardIdentity.Friend]: eRelation.Friendly,
  [eStandardIdentity.Neutral]: eRelation.Neutral,
  // A suspect is not yet an enemy: neither the plot nor a captain treats it as one.
  [eStandardIdentity.Suspect]: eRelation.Unknown,
  [eStandardIdentity.Hostile]: eRelation.Hostile,
};

/**
 * Only evidence recorded on this particular track is available on the bridge: its standard
 * identity once the classifier has judged it, else what a hand-built view carries (IFF, a launch
 * declaration, a navy).
 */
export function trackRelation(observer: eSide, track: { identity?: eStandardIdentity; iff?: IffReply | null; lastIff?: IffReply; declaredSide?: eSide; idSide?: eSide }): eRelation {
  if (observer !== eSide.Neutral && track.identity !== undefined) return RELATION_OF[track.identity];
  return relationTo(observer, (track.iff ?? track.lastIff)?.side ?? track.declaredSide ?? track.idSide);
}

export interface ShipIdentity {
  /** Ship name with its operator prefix, such as Kestrel. */
  name: string;
  fleetClass: eFleetClass;
  /** Group letter and hull number, such as F11. */
  pennant: string;
  rank: eRank | null;
  side: eSide;
}

/** The group letter and the hull's number; the digits can be reused in another era. */
export function pennantOf(fleetClass: eFleetClass, hullNumber: number): string {
  return `${FLEET_CLASSES[fleetClass].group}${hullNumber}`;
}

/** "Kestrel · FS · F11 · II": ship, type prefix, pennant, rank. */
export function identityLabel(identity: ShipIdentity): string {
  const parts = [identity.name, FLEET_CLASSES[identity.fleetClass].prefix, identity.pennant];
  if (identity.rank) parts.push(identity.rank);
  return parts.join(' · ');
}

/** What a transponder answers an IFF interrogation with. Sensors read it from stage D on. */
export interface IffReply {
  name: string;
  fleetClass: eFleetClass;
  side: eSide;
  pennant: string;
  prefix: eShipTypeCode;
  /** The registered rank, when the identity carries one. */
  rank?: eRank;
}

export function iffReply({ name, fleetClass, side, pennant, rank }: ShipIdentity): IffReply {
  return { name, fleetClass, side, pennant, prefix: FLEET_CLASSES[fleetClass].prefix, ...(rank ? { rank } : {}) };
}
