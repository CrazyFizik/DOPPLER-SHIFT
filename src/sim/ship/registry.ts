import { eShipTypeCode, ePennantFamily, eService, eHullType, eShipType, eShipRank, eSide, eRelation } from './enums';
import { ContactAffiliation, type AffiliationSource } from '../sensors/picture/ContactAffiliation';

export interface ShipTypeEntry {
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
 * Destroyers overlap frigates and light cruisers. Service and mission distinguish their roles.
 * Battlecruisers stay lighter than battleships, which start at 50,000 t.
 * Only the registered rank is derived from mass.
 */
export const SHIP_TYPES = {
  [eShipType.PatrolCraft]: { name: 'Patrol craft', prefix: eShipTypeCode.PC, group: ePennantFamily.P, service: eService.Formation, hull: eHullType.Starship, mass_t: [0, 500] },
  [eShipType.PatrolBoat]: { name: 'Patrol boat', prefix: eShipTypeCode.PB, group: ePennantFamily.P, service: eService.Formation, hull: eHullType.Starship, mass_t: [0, 500] },
  [eShipType.TorpedoBoat]: { name: 'Torpedo boat', prefix: eShipTypeCode.PT, group: ePennantFamily.P, service: eService.Formation, hull: eHullType.Starship, mass_t: [0, 500] },
  [eShipType.FastAttackCraft]: { name: 'Fast attack craft', prefix: eShipTypeCode.FAC, group: ePennantFamily.P, service: eService.Formation, hull: eHullType.Starship, mass_t: [0, 500] },
  [eShipType.PatrolShip]: { name: 'Patrol ship', prefix: eShipTypeCode.PG, group: ePennantFamily.P, service: eService.Formation, hull: eHullType.Starship, mass_t: [500, 1_500] },
  [eShipType.Corvette]: { name: 'Corvette', prefix: eShipTypeCode.FS, group: ePennantFamily.F, service: eService.Independent, hull: eHullType.Starship, mass_t: [500, 1_500] },
  [eShipType.Frigate]: { name: 'Frigate', prefix: eShipTypeCode.FF, group: ePennantFamily.F, service: eService.Independent, hull: eHullType.Starship, mass_t: [2_000, 8_000] },
  [eShipType.Destroyer]: { name: 'Destroyer', prefix: eShipTypeCode.DD, group: ePennantFamily.D, service: eService.Formation, hull: eHullType.Starship, mass_t: [3_000, 9_000] },
  [eShipType.HeavyCruiser]: { name: 'Heavy cruiser', prefix: eShipTypeCode.CA, group: ePennantFamily.C, service: eService.Independent, hull: eHullType.Starcruiser, mass_t: [15_000, 25_000] },
  [eShipType.LightCruiser]: { name: 'Light cruiser', prefix: eShipTypeCode.CL, group: ePennantFamily.C, service: eService.Independent, hull: eHullType.Starcruiser, mass_t: [7_000, 15_000] },
  [eShipType.Battleship]: { name: 'Battleship', prefix: eShipTypeCode.BB, group: ePennantFamily.R, service: eService.Formation, hull: eHullType.Starcruiser, mass_t: [50_000, Infinity] },
  [eShipType.Battlecruiser]: { name: 'Battlecruiser', prefix: eShipTypeCode.BC, group: ePennantFamily.R, service: eService.Formation, hull: eHullType.Starcruiser, mass_t: [25_000, 50_000] },
  [eShipType.Carrier]: { name: 'Aircraft-carrying cruiser', prefix: eShipTypeCode.CV, group: ePennantFamily.R, service: eService.Formation, hull: eHullType.Starcruiser, mass_t: null },
  [eShipType.Auxiliary]: { name: 'Fleet auxiliary', prefix: eShipTypeCode.AA, group: ePennantFamily.A, service: eService.Formation, hull: eHullType.Starship, mass_t: null },
  [eShipType.Merchant]: { name: 'Merchant', prefix: eShipTypeCode.MS, group: ePennantFamily.M, service: eService.Independent, hull: eHullType.Starship, mass_t: null },
} as const satisfies Readonly<Record<eShipType, ShipTypeEntry>>;

/**
 * What a rank is worth: each rank up doubles it. The score for a kill and the commander's
 * weighing of forces both count in these units.
 */
export const RANK_VALUE: Readonly<Record<eShipRank, number>> = { [eShipRank.IV]: 1, [eShipRank.III]: 2, [eShipRank.II]: 4, [eShipRank.I]: 8 };

/**
 * Registration uses the full-load design mass. An echo estimate uses the observed ship's current mass.
 * The bands are I from 5,000 t, II from 1,500 t, III from 500 t and IV below 500 t.
 */
export function rankOf(mass_t: number): eShipRank {
  if (mass_t >= 5_000) return eShipRank.I;
  if (mass_t >= 1_500) return eShipRank.II;
  if (mass_t >= 500) return eShipRank.III;
  return eShipRank.IV;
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

/** Tactical relation for mission decisions. The bridge also shows tentative affiliations. */
export function trackRelation(observer: eSide, track: AffiliationSource): eRelation {
  return new ContactAffiliation(track, observer).Relation;
}

export interface ShipIdentity {
  /** Ship name with its operator prefix, such as Kestrel. */
  name: string;
  shipType: eShipType;
  /** Group letter and hull number, such as F11. */
  pennant: string;
  rank: eShipRank | null;
  side: eSide;
}

/** The group letter and the hull's number; the digits can be reused in another era. */
export function pennantOf(shipType: eShipType, hullNumber: number): string {
  return `${SHIP_TYPES[shipType].group}${hullNumber}`;
}

/** "Kestrel · FS · F11 · II": ship, type prefix, pennant, rank. */
export function identityLabel(identity: ShipIdentity): string {
  const parts = [identity.name, SHIP_TYPES[identity.shipType].prefix, identity.pennant];
  if (identity.rank) parts.push(identity.rank);
  return parts.join(' ');
}

/** What a transponder answers an IFF interrogation with. Sensors read it from stage D on. */
export interface IffReply {
  /** A project explicitly declared in an open reply. */
  shipClass?: string;
  name: string;
  shipType: eShipType;
  side: eSide;
  pennant: string;
  prefix: eShipTypeCode;
  /** The registered rank, when the identity carries one. */
  rank?: eShipRank;
}

/** Provenance of a direct answer belongs to the receiving ship, never to a transmitted identity or a hull file. */
export interface InterrogationReply extends IffReply {
  readonly publicOnly?: true;
}

export function iffReply({ name, shipType, side, pennant, rank }: ShipIdentity): IffReply {
  return { name, shipType, side, pennant, prefix: SHIP_TYPES[shipType].prefix, ...(rank ? { rank } : {}) };
}
