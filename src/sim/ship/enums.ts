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
  /** Martian yards build for the Martian Republic only. */
  MartianRepublic = 'martianRepublic',
  /** Earth's yards build for the Solar Empire only. */
  SolarEmpire = 'solarEmpire',
}

/**
 * A faction of the setting: the military and political side a ship, a yard or a radio net serves.
 * Members are the factions' concept names, fixed in code and documents; the game shows each
 * faction's official name from data/factions.json. Each faction but Independent is the face of
 * one party. Separate from the encounter side and from observed contact affiliation.
 */
export enum eFaction {
  /** The default, first so that it takes 0 in the C# port: no faction, acting on its own. */
  Independent = 'independent',
  /** Earth's formal empire: the face of the BlueParty. */
  SolarEmpire = 'solarEmpire',
  /** Mars, on the brink of its war of independence: the face of the RedParty. */
  MartianRepublic = 'martianRepublic',
  /** The network union of traders, miners and mercenaries: the face of the GreenParty. */
  TradeUnion = 'tradeUnion',
  /** The Technate of Venus, ruled by scientists and engineers: the face of the WhiteParty. Not yet in a scenario. */
  VenusTechnate = 'venusTechnate',
  /** Pirates, gangs and revolutionaries: the face of the BlackParty. Not yet in a scenario. */
  SpacePirates = 'spacePirates',
}

/** A party of the setting: a group of Earth's elites, named by its colour. */
export enum eParty {
  /** Aristocrats: the old aristocracy and its hereditary bureaucracy. Seated on Earth. */
  BlueParty = 'blueParty',
  /** The military. Seated on Mars. */
  RedParty = 'redParty',
  /** Traders: merchants and craftsmen. Seated on the Moon. */
  GreenParty = 'greenParty',
  /** Scientists: research and expeditions. Seated on Venus. */
  WhiteParty = 'whiteParty',
  /** Against all: pirates, separatists and anarchists. Unofficial, with no seat in the Senate. */
  BlackParty = 'blackParty',
}

/**
 * A corporation of the setting: a body that builds, hauls, sells or fights. The game shows its
 * official name and the faction it serves from data/corporations.json. Not yet in a scenario.
 */
export enum eCorporation {
  /** Rent on the mining of fissile ores and rare-earth metals. */
  VestalTrust = 'vestalTrust',
  /** Banks and investment funds; the currency and credit of Earth. */
  SolidusBank = 'solidusBank',
  /** Land rent: Earth's estates and its orbital slots. */
  AgerPublicus = 'agerPublicus',
  /** All the industry of Mars and the administration of its colonists' lives. */
  MartianCorporation = 'martianCorporation',
  /** A lunar merchant house: hulls, freighters, banking and insurance. */
  SeleneGroup = 'seleneGroup',
  /** The network union: mining craft, tugs, crews and mercenaries. */
  TradeUnion = 'tradeUnion',
  /** The largest chartered company: the fuel and chemistry of the Saturn system. */
  JohnCompany = 'johnCompany',
  /** A league of self-governing moons of Jupiter and beyond. */
  RingLeague = 'ringLeague',
  /** The system's greatest laboratory, on Venus. */
  LomonosovInstitute = 'lomonosovInstitute',
  /** The regulated monopoly on interplanetary links. */
  MaxwellLabs = 'maxwellLabs',
  /** Optics and infrared sensors. */
  MuranoOptics = 'muranoOptics',
  /** The interplanetary scientific body: orbit catalogue, names, quarantine. */
  ResearchCommittee = 'researchCommittee',
  /** The pirates' own body, before it splits into clans, gangs and brotherhoods. */
  SpacePirates = 'spacePirates',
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
  /** The player's side: the Martian Republic at Ceres. */
  Blue = 'blue',
  /** The opposing side: the Solar Empire at Ceres. */
  Red = 'red',
  /** Civilian traders and other non-belligerents. */
  Neutral = 'neutral',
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
export enum ePowerState
{
  /** Drive reactor and electrical plant are available. */
  On = 'on',
  /** Drive reactor is offline, removing both thrust and electrical supply. */
  Scram = 'scram',
  /** Electrical plant is offline or destroyed. */
  Down = 'down',
}

/** Reactor and exhaust cycle of a fitted main drive; these are equipment properties, not observed identification. */
export enum ePropulsionCycle
{
  /** Fission heats hydrogen through a solid reactor core. */
  NuclearSolid = 'nuclear-solid',           // Solid-Core NTR
  /** Fission heats the propellant through a liquid core. */
  NuclearLiquid = 'nuclear-liquid',         // Liquid-Core NTR
  /** Fission heats the propellant through a vapor core. */
  NuclearVapor = 'nuclear-vapor',           // Vapor-Core NTR
  /** Gaseous fission fuel directly heats hydrogen; some reactor material can escape with the exhaust. */
  NuclearOpen = 'nuclear-open',             // Gas-Core NTR
  /** A contained gas core radiatively heats hydrogen through the lightbulb wall. */
  NuclearClosed = 'nuclear-closed',         // Gas-Core NTR
  /** A speculative fission chain reaction heats and expels a flowing nuclear salt-water solution. */
  NuclearSaltWater = 'nuclear-salt-water',  // NSWR
  /** Fusion products drive a magnetic exhaust, with added reaction mass where specified by the model. */
  Fusion = 'fusion',
}

/**
 * Drive class of a fitted engine, as the Atomic Rockets Drive Table codes its engines
 * (https://projectrho.com/public_html/rocket/engineintro.php#id--The_Drive_Table).
 * Values are the table's codes verbatim and are stable serialized identifiers.
 */
export enum eDriveCode
{
    /** Other chemical propellants: metastable and free-radical. */
    Chem = 'CHEM',
    /** Liquid chemical propellants. */
    ChemLiq = 'CHEM LIQ',
    /** Solid chemical propellant. */
    ChemSolid = 'CHEM SOLID',
    /** Electrostatic thrusters: ion, Hall, colloid. */
    Estat = 'ESTAT',
    /** Electromagnetic plasma thrusters: MPD, VASIMR. */
    Emag = 'EMAG',
    /** Electrothermal thrusters: resistojet, arcjet, microwave. */
    Etherm = 'ETHERM',
    /** Beamed or collected power heats the propellant: laser or solar thermal. */
    Beam = 'BEAM',
    /** Fission heats the propellant through a solid core. */
    NtrSolid = 'NTR SOLID',
    /** Fission heats the propellant through molten fuel. */
    NtrLiquid = 'NTR LIQUID',
    /** Fission heats the propellant through fuel vapour. */
    NtrVapor = 'NTR VAPOR',
    /** Closed-cycle gas core: fissioning plasma behind a transparent wall. */
    NtrGasClosed = 'NTR GAS CL',
    /** Open-cycle gas core, nuclear salt water included: fuel leaves with the exhaust. */
    NtrGasOpen = 'NTR GAS OP',
    /** Fission fragments are the exhaust. */
    NtrFrag = 'NTR FRAG',
    /** Steady or quasi-steady fusion: magnetic, electrostatic or flow-stabilized pinch confinement. */
    Fusion = 'FUSION',
    /** Separate explosions or pulses: nuclear pulse, pulsed pinch and inertial fusion, antimatter-catalysed. */
    Pulse = 'PULSE',
    /** Antimatter heats the propellant through a solid core. */
    AmSolid = 'AM SOLID',
    /** Antimatter heats a plasma. */
    AmPlasma = 'AM PLASMA',
    /** Annihilation products are the exhaust. */
    AmBeam = 'AM BEAM',
    /** Any other reaction drive, such as a mass driver. */
    Other = 'OTHER',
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

/** Which rendering a fleet uses: transliterated (Martian Republic) or English (Solar Empire). */
export enum eNameStyle {
  /** Martian rendering from the first member of each catalogue pair. */
  Transliterated = 'transliterated',
  /** Earth rendering from the second member of each catalogue pair. */
  English = 'english',
}
