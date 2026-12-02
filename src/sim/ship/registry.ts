// The fleet register: who a ship is. A multi-axis classification, after the owner's P22:
//   ship type   (FleetClass) by service and registered mass: what the ship is for
//   hull        star ship or star cruiser: which size scale names it (shipNames.ts)
//   rank        I–IV by registered mass alone: what the ship is worth (score, command, target card)
// with each type's prefix and pennant group and each hull's pennant number. The transponder
// answers IFF with this identity.

/**
 * Ship types by service and mass. Independent (cruising) operations: corvette 500–2,000 t,
 * frigate 2,000–8,000, cruiser 5,000–20,000. In formation: boat 100–500 and patrol ship
 * 500–1,500, destroyer 2,000–10,000, battlecruiser from 25,000. The fleet auxiliary (AA) is the
 * stores ship a convoy escorts, outside the warship scale.
 */
export type FleetClass = 'corvette' | 'frigate' | 'cruiser' | 'boat' | 'patrolShip' | 'destroyer' | 'battlecruiser' | 'auxiliary';
/** Who supplies the ship on an ordinary deployment. */
export type Service = 'independent' | 'formation';
/** Star ships (boats to destroyers) and star cruisers (cruisers, battlecruisers): P22's eTypeTag. */
export type HullType = 'starship' | 'starcruiser';
export type Rank = 'I' | 'II' | 'III' | 'IV';

export interface FleetClassEntry {
  name: string;
  /** Hull type prefix, such as FS. */
  prefix: string;
  /** Pennant group letter, such as F. */
  group: string;
  service: Service;
  hull: HullType;
  /** Registered mass band of the type, t: from, below (null: outside the warship scale). */
  mass_t: readonly [number, number] | null;
}

export const FLEET_CLASSES: Readonly<Record<FleetClass, FleetClassEntry>> = {
  corvette: { name: 'Corvette', prefix: 'FS', group: 'F', service: 'independent', hull: 'starship', mass_t: [500, 2_000] },
  frigate: { name: 'Frigate', prefix: 'FF', group: 'F', service: 'independent', hull: 'starship', mass_t: [2_000, 8_000] },
  cruiser: { name: 'Cruiser', prefix: 'CC', group: 'C', service: 'independent', hull: 'starcruiser', mass_t: [5_000, 20_000] },
  boat: { name: 'Patrol boat', prefix: 'PB', group: 'P', service: 'formation', hull: 'starship', mass_t: [100, 500] },
  patrolShip: { name: 'Patrol ship', prefix: 'PG', group: 'P', service: 'formation', hull: 'starship', mass_t: [500, 1_500] },
  destroyer: { name: 'Destroyer', prefix: 'DD', group: 'D', service: 'formation', hull: 'starship', mass_t: [2_000, 10_000] },
  battlecruiser: { name: 'Battlecruiser', prefix: 'BC', group: 'R', service: 'formation', hull: 'starcruiser', mass_t: [25_000, Infinity] },
  auxiliary: { name: 'Fleet auxiliary', prefix: 'AA', group: 'A', service: 'formation', hull: 'starship', mass_t: null },
};

/**
 * What a rank is worth: each rank up doubles it. The score for a kill and the commander's
 * weighing of forces both count in these units.
 */
export const RANK_VALUE: Readonly<Record<Rank, number>> = { IV: 1, III: 2, II: 4, I: 8 };

/**
 * Rank from the registered design mass, t: service-ready with standard payload and propellant.
 * As P22's CalculateRate, by displacement alone (the sector has no sea zones): I from 5,000,
 * II from 1,500, III from 500, IV below. Independent of the size tag that picks names.
 */
export function rankOf(registeredMass_t: number): Rank {
  if (registeredMass_t >= 5000) return 'I';
  if (registeredMass_t >= 1500) return 'II';
  if (registeredMass_t >= 500) return 'III';
  return 'IV';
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

/** Only evidence recorded on this particular track is available on the bridge. */
export function trackRelation(observer: Side, track: { iff?: IffReply | null; lastIff?: IffReply; declaredSide?: Side; idSide?: Side }): Relation {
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
  prefix: string;
  /** The registered rank, when the identity carries one. */
  rank?: Rank;
}

export function iffReply({ name, fleetClass, side, pennant, rank }: ShipIdentity): IffReply {
  return { name, fleetClass, side, pennant, prefix: FLEET_CLASSES[fleetClass].prefix, ...(rank ? { rank } : {}) };
}
