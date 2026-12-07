// Registered ship and fleet classifications, equipment states and naming categories.
// Dependency-free definitions. Stable values and usage guide: ../../ENUMS.md.

/** Stable ship-project class keys; exact type designations are in FLEET_CLASSES. */
export enum eFleetClass {
  PatrolCraft = 'patrolCraft',
  /** Historical patrol-boat catalogue key. */
  Boat = 'boat',
  TorpedoBoat = 'torpedoBoat',
  FastAttackCraft = 'fastAttackCraft',
  PatrolShip = 'patrolShip',
  Corvette = 'corvette',
  Frigate = 'frigate',
  Destroyer = 'destroyer',
  Cruiser = 'cruiser',
  LightCruiser = 'lightCruiser',
  Battleship = 'battleship',
  Battlecruiser = 'battlecruiser',
  Carrier = 'carrier',
  Auxiliary = 'auxiliary',
  /** Civilian merchant transport; a mission role independent of naval tonnage bands. */
  Merchant = 'merchant',
}

/** Exact ship designations carried in IFF. The blueprint assigns the type to its project. */
export enum eShipTypeCode {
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
  /** Merchant ship, registered separately from fleet auxiliaries. */
  MS = 'MS',
}

/** Letter preceding a vessel's assigned serial. Several exact types can share one numbering sequence. */
export enum ePennantFamily {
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
  /** Civilian merchant registrations. */
  M = 'M',
}

/** The fleet's four mass ranks, also transmitted as Roman numerals in IFF. */
export enum eRank {
  /** Full-load design mass at least 5,000 t. */
  I = 'I',
  /** Full-load design mass from 1,500 t to below 5,000 t. */
  II = 'II',
  /** Full-load design mass from 500 t to below 1,500 t. */
  III = 'III',
  /** Full-load design mass below 500 t. */
  IV = 'IV',
}

/** How the type is usually supplied on deployment. Each ship receives its actual assignment in the sector. */
export enum eService {
  /** Usually deploys with its own supplies. */
  Independent = 'independent',
  /** Usually receives support from its formation. */
  Formation = 'formation',
}

/** The size scale used to draw names from the ship-name catalogue. */
export enum eHullType {
  /** Ship-scale name pools, selected by registered mass. */
  Starship = 'starship',
  /** Cruiser-scale name pools, selected by registered mass. */
  Starcruiser = 'starcruiser',
}

/** Commissioning navy used to select a project roster, separate from observed contact affiliation. */
export enum eNavy {
  Imperial = 'imperial',
  Royal = 'royal',
}

/** Scenario assignments that accept related ship classes; values are stable fleet-roster keys. */
export enum eCombatSlot {
  SmallCraft = 'smallCraft',
  Corvette = 'corvette',
  Frigate = 'frigate',
  Destroyer = 'destroyer',
  Cruiser = 'cruiser',
  /** Battleships, battlecruisers and carriers share the capital assignment. */
  Capital = 'capital',
}

/** Actual fleet membership. Values also key IFF tuning and faction display tables. */
export enum eSide {
  /** Player's Imperial Fleet. */
  Blue = 'blue',
  /** Opposing Royal Fleet. */
  Red = 'red',
  /** Civilian traders and other non-belligerents. */
  Neutral = 'neutral',
}

/** Affiliation relative to an observer, inferred from the evidence on a contact. */
export enum eRelation {
  /** Same navy as the observer. */
  Friendly = 'friendly',
  /** Opposing navy or contact assessed as a threat. */
  Hostile = 'hostile',
  /** A civilian, or a relationship observed by a neutral ship. */
  Neutral = 'neutral',
  /** Insufficient affiliation evidence. */
  Unknown = 'unknown',
}

/**
 * Standard identity (APP-6 / STANAG 1241), its own axis beside the class. PENDING: not yet
 * evaluated. UNKNOWN: evaluated, nothing to say. ASSUMED FRIEND: the evidence points to our navy,
 * no IFF. FRIEND: a secure IFF reply. NEUTRAL: a trader by firm evidence. SUSPECT: the evidence
 * points to the enemy navy, or an unknown round. HOSTILE: the enemy navy by firm evidence, or
 * hostile behaviour (its LOCK on us). Serialized values are the display texts.
 */
export enum eStandardIdentity {
  Pending = 'PENDING',
  Unknown = 'UNKNOWN',
  AssumedFriend = 'ASSUMED FRIEND',
  Friend = 'FRIEND',
  Neutral = 'NEUTRAL',
  Suspect = 'SUSPECT',
  Hostile = 'HOSTILE',
}

/** Functional station responsible for an installed unit; values are blueprint identifiers. */
export enum eStation {
  Command = 'CMD',
  Helm = 'HELM',
  Sensors = 'SENS',
  Weapons = 'WEAP',
  Engineering = 'ENG',
}

/**
 * Coarse structural zones of the shadow-shield layout, not rooms (damage-system.md §2): crew,
 * computers and sensors in the bow; propellant, bay and point defence amidships; plant and drive
 * aft. Values are stable hull-layout identifiers.
 */
export enum eSection {
  Bow = 'bow',
  Midships = 'mid',
  Stern = 'stern',
}

/**
 * The quadrant a burst came from, relative to the ship's heading (damage-system.md §2): ahead
 * strikes the bow, astern the stern, either beam the middle. Values are the combat log's words.
 */
export enum eHitSide {
  Bow = 'bow',
  Port = 'port',
  Starboard = 'starboard',
  Stern = 'stern',
}

/**
 * How a ship was lost (damage-system.md §3): the first section whose frame runs out decides it,
 * unless the drive reactor went up first or the air ran out. Values are stable identifiers.
 */
export enum eShipLoss {
  /** The drive reactor was destroyed: a prompt explosion leaves only small fast fragments. */
  Reactor = 'reactor',
  /** The stern's frame failed: the crew abandons ship and the reactor goes up after a countdown. */
  Stern = 'stern',
  /** The middle's frame failed: the hull splits; the bow piece drifts, the stern piece goes up after a countdown. */
  Split = 'split',
  /** The bow's frame failed: the crew is killed; the rest drifts intact, a dark hulk. */
  Bow = 'bow',
  /** The air ran out: the crew abandoned an intact, silent hulk. */
  Derelict = 'derelict',
}

/** The whole fitted complement's outcome, independent of the lost hull and its later reactor blast. */
export enum eCrewStatus {
  Aboard = 'aboard',
  Evacuating = 'evacuating',
  Evacuated = 'evacuated',
  Dead = 'dead',
}

/**
 * Every unit's state, one enum for all (damage-system.md §5): ONLINE (green), DAMAGED (yellow),
 * REPAIRING and OFFLINE (grey), DESTROYED (red).
 */
export enum eUnitStatus {
  /** Operates at full rating, whatever hit points it has lost. */
  Online = 'online',
  /** A critical failure: works at max(health, 0) and waits for the damage control party. */
  Damaged = 'damaged',
  /** The damage control party is working on it: switched off until restored to full. */
  Repairing = 'repairing',
  /** Switched off from the ENG board, or not fitted. */
  Offline = 'offline',
  /** At −100 % health: only a repair tender or the SOS tug restores it. */
  Destroyed = 'destroyed',
}

/**
 * The ship's power: ON; SCRAM, the drive reactor shut down (switched off, under repair, or failed
 * at zero health), so the power plant on it has no heat and there is no thrust either; DOWN, the
 * power plant itself failed, under repair, switched off or destroyed. A destroyed drive reactor is not a SCRAM: it goes up with the ship.
 */
export enum ePowerState {
  /** Drive reactor and electrical plant are available. */
  On = 'on',
  /** Drive reactor is offline, removing both thrust and electrical supply. */
  Scram = 'scram',
  /** Electrical plant is offline or destroyed. */
  Down = 'down',
}

/** Reactor and exhaust cycle of a fitted main drive; these are equipment properties, not observed identification. */
export enum ePropulsionCycle {
  /** Fission heats hydrogen through a solid reactor core. */
  NuclearSolid = 'nuclear-solid',
  /** Gaseous fission fuel directly heats hydrogen; some reactor material can escape with the exhaust. */
  NuclearOpen = 'nuclear-open',
  /** A contained gas core radiatively heats hydrogen through the lightbulb wall. */
  NuclearClosed = 'nuclear-closed',
  /** A speculative fission chain reaction heats and expels a flowing nuclear salt-water solution. */
  NuclearSaltWater = 'nuclear-salt-water',
  /** Fusion products drive a magnetic exhaust, with added reaction mass where specified by the model. */
  Fusion = 'fusion',
}

/** Name pools indexed by hull scale and registered mass. */
export enum eSizeTag {
  /** Shared pool below either hull scale's first mass threshold. */
  SmallStarShip = 'SmallStarShip',
  MediumStarShip = 'MediumStarShip',
  LargeStarShip = 'LargeStarShip',
  LightStarCruiser = 'LightStarCruiser',
  HeavyStarCruiser = 'HeavyStarCruiser',
}

/** Which rendering a fleet uses: transliterated (Imperial) or English (Royal). */
export enum eNameStyle {
  /** Imperial rendering from the first member of each catalogue pair. */
  Transliterated = 'transliterated',
  /** Royal rendering from the second member of each catalogue pair. */
  English = 'english',
}
