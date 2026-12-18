// Registered ship and fleet classifications, equipment states and naming categories.
// Keep serialized values stable across saved scenarios and replay fixtures.

/** Stable ship-project class keys; exact type designations are in SHIP_TYPES. */
export enum eShipType {
  PatrolCraft = 'patrolCraft',
  PatrolBoat = 'patrolBoat',
  TorpedoBoat = 'torpedoBoat',
  FastAttackCraft = 'fastAttackCraft',
  PatrolShip = 'patrolShip',
  Corvette = 'corvette',
  Frigate = 'frigate',
  Destroyer = 'destroyer',
  HeavyCruiser = 'heavyCruiser',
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
  /** Heavy cruiser. CC is not an exact type: it is the generic symbol for any cruiser, CL or CA. */
  CA = 'CA',
  /** Light cruiser. Shares C pennants with CA and fills the same cruiser slot. */
  CL = 'CL',
  /** Battleship. */
  BB = 'BB',
  /** Battlecruiser. A capital ship lighter than a battleship, serving in the battle line. */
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
  /** Light and heavy cruisers. */
  C = 'C',
  /** Battleships, battlecruisers and aircraft-carrying cruisers. */
  R = 'R',
  /** Fleet auxiliaries. */
  A = 'A',
  /** Civilian merchant registrations. */
  M = 'M',
}

/** The fleet's four mass ranks, also transmitted as Roman numerals in IFF. */
export enum eShipRank {
  /** Full-load design mass at least 5,000 t. */
  I = 'I',
  /** Full-load design mass from 1,500 t to below 5,000 t. */
  II = 'II',
  /** Full-load design mass from 500 t to below 1,500 t. */
  III = 'III',
  /** Full-load design mass below 500 t. */
  IV = 'IV',
}

/** Deployment eligibility of a registered type. Joining a group preserves the ship's type. */
export enum eService {
  /** May operate alone or in a group. */
  Independent = 'independent',
  /** Needs another ship in the group at deployment, including a ship under escort. */
  Formation = 'formation',
}

/** The size scale used to draw names from the ship-name catalogue. */
export enum eHullType {
  /** Ship-scale name pools, selected by registered mass. */
  Starship = 'starship',
  /** Cruiser-scale name pools, selected by registered mass. */
  Starcruiser = 'starcruiser',
}

/** Licensing of a design. Public yards can sell the same fitted project to any operator. */
export enum eShipyard {
  Public = 'public',
  Imperial = 'imperial',
  Royal = 'royal',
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
  /** Any cruiser (CC): a light or heavy cruiser. */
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
 * points to the enemy navy, or an unknown round. The standard HOSTILE is displayed as ENEMY
 * for a confirmed opponent. Active illumination is a separate RWR observation.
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
 * Coarse structural zones of the shadow-shield layout, not rooms: crew,
 * computers and sensors in the bow; propellant, bay and point defence amidships; plant and drive
 * aft. Values are stable hull-layout identifiers.
 */
export enum eSection {
  Bow = 'bow',
  Midships = 'mid',
  Stern = 'stern',
}

/**
 * The quadrant a burst came from, relative to the ship's heading: ahead
 * strikes the bow, astern the stern, either beam the middle. Values are the combat log's words.
 */
export enum eHitSide {
  Bow = 'bow',
  Port = 'port',
  Starboard = 'starboard',
  Stern = 'stern',
}

/**
 * How a ship was lost: the first section whose frame runs out decides it,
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

/** Stable layout units per position. The size catalogue supplies the label, scale and mass. */
export enum eTubeSize
{
    None = 0,
    Standard = 1,
    Medium = 2,
    Heavy = 4,
}

/** Local faults are independent of supply. An operator's switch never clears work. */
export enum eUnitStatus
{
    Normal = 'normal',
    Damaged = 'damaged',
    Failure = 'failure',
    Offline = 'offline',
    Destroyed = 'destroyed',
}

/** Scenario setting for the duration of each repair increment. */
export enum eRepairDifficulty
{
    Easy = 'easy',
    Normal = 'normal',
    Hard = 'hard',
}

/** Shared electrical interlock. A repairable reactor outage is distinct from destruction. */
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
