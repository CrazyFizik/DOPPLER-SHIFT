/** Exact naval designations carried in IFF. The blueprint assigns the type to its project. */
export enum ShipTypeCode {
  /** Patrol craft. A small vessel in the patrol pennant family. */
  PC = 'PC',
  /** Patrol boat. Existing boat projects keep this designation. */
  PB = 'PB',
  /** Torpedo boat. A small P-family design with the torpedo-boat role. */
  PT = 'PT',
  /** Fast attack craft. */
  FAC = 'FAC',
  /** Patrol ship, generally larger than the other P-family craft. */
  PG = 'PG',
  /** Corvette. Local patrol and independent picket work, usually from about 500 t. */
  FS = 'FS',
  /** Frigate. A design for sustained patrol or escort, with tonnage overlapping DD. */
  FF = 'FF',
  /** Destroyer. Formation escort in family D, typically around 3,000–9,000 t. */
  DD = 'DD',
  /** Cruiser. */
  CC = 'CC',
  /** Light cruiser. Shares C pennants with CC and can fill the same fleet assignment. */
  CL = 'CL',
  /** Battleship. */
  BB = 'BB',
  /** Battlecruiser. */
  BC = 'BC',
  /** Aircraft-carrying cruiser. In this setting its capital-ship pennant is R. */
  CV = 'CV',
  /** Fleet auxiliary. */
  AA = 'AA',
}

/** Letter preceding a vessel's assigned serial. Several exact types can share one numbering sequence. */
export enum PennantFamily {
  /** Patrol ships and boats. */
  P = 'P',
  /** Corvettes and frigates. */
  F = 'F',
  /** Destroyers. */
  D = 'D',
  /** Cruisers and light cruisers. */
  C = 'C',
  /** Battleships, battlecruisers and aircraft-carrying cruisers. */
  R = 'R',
  /** Fleet auxiliaries. */
  A = 'A',
}

/** How the type is usually supplied on deployment. Each ship receives its actual assignment in the sector. */
export enum Service {
  /** Usually deploys with its own supplies. */
  Independent = 'independent',
  /** Usually receives support from its formation. */
  Formation = 'formation',
}
/** The size scale used to draw names from the ship-name catalogue. */
export enum HullType {
  Starship = 'starship',
  Starcruiser = 'starcruiser',
}
/** The fleet's four mass ranks, also transmitted as Roman numerals in IFF. */
export enum Rank {
  I = 'I',
  II = 'II',
  III = 'III',
  IV = 'IV',
}

export interface FleetClassEntry {
  name: string;
  prefix: ShipTypeCode;
  group: PennantFamily;
  service: Service;
  hull: HullType;
  /** Approximate design masses in tonnes. Zero and infinity leave an end open; null means no guideline. */
  mass_t: readonly [number, number] | null;
}

/**
 * The project catalogue supplies the exact type. Mass ranges give authors a starting point.
 * Corvettes are commonly around 500–1,250/1,500 t, with designs up to roughly 2,000–3,000 t.
 * Frigate and destroyer design ranges overlap. Only the registered rank is derived from mass.
 */
export const FLEET_CLASSES = {
  patrolCraft: { name: 'Patrol craft', prefix: ShipTypeCode.PC, group: PennantFamily.P, service: Service.Formation, hull: HullType.Starship, mass_t: [0, 500] },
  boat: { name: 'Patrol boat', prefix: ShipTypeCode.PB, group: PennantFamily.P, service: Service.Formation, hull: HullType.Starship, mass_t: [0, 500] },
  torpedoBoat: { name: 'Torpedo boat', prefix: ShipTypeCode.PT, group: PennantFamily.P, service: Service.Formation, hull: HullType.Starship, mass_t: [0, 500] },
  fastAttackCraft: { name: 'Fast attack craft', prefix: ShipTypeCode.FAC, group: PennantFamily.P, service: Service.Formation, hull: HullType.Starship, mass_t: [0, 500] },
  patrolShip: { name: 'Patrol ship', prefix: ShipTypeCode.PG, group: PennantFamily.P, service: Service.Formation, hull: HullType.Starship, mass_t: [500, 1_500] },
  corvette: { name: 'Corvette', prefix: ShipTypeCode.FS, group: PennantFamily.F, service: Service.Independent, hull: HullType.Starship, mass_t: [500, 1_500] },
  frigate: { name: 'Frigate', prefix: ShipTypeCode.FF, group: PennantFamily.F, service: Service.Independent, hull: HullType.Starship, mass_t: [2_000, 8_000] },
  destroyer: { name: 'Destroyer', prefix: ShipTypeCode.DD, group: PennantFamily.D, service: Service.Formation, hull: HullType.Starship, mass_t: [3_000, 9_000] },
  cruiser: { name: 'Cruiser', prefix: ShipTypeCode.CC, group: PennantFamily.C, service: Service.Independent, hull: HullType.Starcruiser, mass_t: [5_000, 20_000] },
  lightCruiser: { name: 'Light cruiser', prefix: ShipTypeCode.CL, group: PennantFamily.C, service: Service.Independent, hull: HullType.Starcruiser, mass_t: null },
  battleship: { name: 'Battleship', prefix: ShipTypeCode.BB, group: PennantFamily.R, service: Service.Formation, hull: HullType.Starcruiser, mass_t: null },
  battlecruiser: { name: 'Battlecruiser', prefix: ShipTypeCode.BC, group: PennantFamily.R, service: Service.Formation, hull: HullType.Starcruiser, mass_t: [25_000, Infinity] },
  carrier: { name: 'Aircraft-carrying cruiser', prefix: ShipTypeCode.CV, group: PennantFamily.R, service: Service.Formation, hull: HullType.Starcruiser, mass_t: null },
  auxiliary: { name: 'Fleet auxiliary', prefix: ShipTypeCode.AA, group: PennantFamily.A, service: Service.Formation, hull: HullType.Starship, mass_t: null },
} as const satisfies Readonly<Record<string, FleetClassEntry>>;

/** Stable project-data keys, including the historical boat and patrolShip keys. */
export type FleetClass = keyof typeof FLEET_CLASSES;

/**
 * What a rank is worth: each rank up doubles it. The score for a kill and the commander's
 * weighing of forces both count in these units.
 */
export const RANK_VALUE: Readonly<Record<Rank, number>> = { IV: 1, III: 2, II: 4, I: 8 };

/**
 * Registration uses the full-load design mass. An echo estimate uses the observed ship's current mass.
 * The bands are I from 5,000 t, II from 1,500 t, III from 500 t and IV below 500 t.
 */
export function rankOf(mass_t: number): Rank {
  if (mass_t >= 5_000) return Rank.I;
  if (mass_t >= 1_500) return Rank.II;
  if (mass_t >= 500) return Rank.III;
  return Rank.IV;
}

export type Side = 'blue' | 'red' | 'neutral';

/**
 * The three powers of the sector. The player's Imperial Fleet raids the Royal Fleet (HMS);
 * Traders are everyone else, minding their own business. Ship names follow shipNames.ts.
 */
export const FACTIONS: Readonly<Record<Side, { name: string; short: string }>> = {
  blue: { name: 'Imperial Fleet', short: 'IF' },
  red: { name: 'Royal Fleet', short: 'RF' },
  neutral: { name: 'Traders', short: 'TRD' },
};
export type Relation = 'friendly' | 'hostile' | 'neutral' | 'unknown';

export function relationTo(observer: Side, observed?: Side): Relation {
  if (!observed) return 'unknown';
  if (observer === 'neutral' || observed === 'neutral') return 'neutral';
  return observer === observed ? 'friendly' : 'hostile';
}

/**
 * Standard identity (APP-6 / STANAG 1241), its own axis beside the class. PENDING: not yet
 * evaluated. UNKNOWN: evaluated, nothing to say. ASSUMED FRIEND: the evidence points to our navy,
 * no IFF. FRIEND: a secure IFF reply. NEUTRAL: a trader by firm evidence. SUSPECT: the evidence
 * points to the enemy navy, or an unknown round. HOSTILE: the enemy navy by firm evidence, or
 * hostile behaviour (its LOCK on us). Serialized values are the display texts.
 */
export enum StandardIdentity {
  Pending = 'PENDING',
  Unknown = 'UNKNOWN',
  AssumedFriend = 'ASSUMED FRIEND',
  Friend = 'FRIEND',
  Neutral = 'NEUTRAL',
  Suspect = 'SUSPECT',
  Hostile = 'HOSTILE',
}

/** The affiliation a standard identity gives a contact's symbol and the captains' rules. */
const RELATION_OF: Readonly<Record<StandardIdentity, Relation>> = {
  [StandardIdentity.Pending]: 'unknown',
  [StandardIdentity.Unknown]: 'unknown',
  [StandardIdentity.AssumedFriend]: 'friendly',
  [StandardIdentity.Friend]: 'friendly',
  [StandardIdentity.Neutral]: 'neutral',
  [StandardIdentity.Suspect]: 'hostile',
  [StandardIdentity.Hostile]: 'hostile',
};

/**
 * Only evidence recorded on this particular track is available on the bridge: its standard
 * identity once the classifier has judged it, else what a hand-built view carries (IFF, a launch
 * declaration, a navy).
 */
export function trackRelation(observer: Side, track: { identity?: StandardIdentity; iff?: IffReply | null; lastIff?: IffReply; declaredSide?: Side; idSide?: Side }): Relation {
  if (observer !== 'neutral' && track.identity !== undefined) return RELATION_OF[track.identity];
  return relationTo(observer, (track.iff ?? track.lastIff)?.side ?? track.declaredSide ?? track.idSide);
}

export interface ShipIdentity {
  /** Ship name with its operator prefix, such as Kestrel. */
  name: string;
  fleetClass: FleetClass;
  /** Group letter and hull number, such as F11. */
  pennant: string;
  rank: Rank | null;
  side: Side;
}

/** The group letter and the hull's number; the digits can be reused in another era. */
export function pennantOf(fleetClass: FleetClass, hullNumber: number): string {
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
  fleetClass: FleetClass;
  side: Side;
  pennant: string;
  prefix: ShipTypeCode;
  /** The registered rank, when the identity carries one. */
  rank?: Rank;
}

export function iffReply({ name, fleetClass, side, pennant, rank }: ShipIdentity): IffReply {
  return { name, fleetClass, side, pennant, prefix: FLEET_CLASSES[fleetClass].prefix, ...(rank ? { rank } : {}) };
}
