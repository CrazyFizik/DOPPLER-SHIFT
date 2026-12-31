// Numeric design-study classifications; distinct from the commissioned fleet register.
// Keep serialized values stable across saved scenarios and replay fixtures.

/**
 * Reference estimates for comparing hull designs. Displacement is design volume in m³. Power is measured in engine units.
 * The longer of the two plan dimensions in metres is the hull span. Speed and range are indices.
 * Fleet registration uses the class explicitly assigned by the commissioned blueprint.
 */

/** Reference-template scale; explicit numeric codes are retained for design-data compatibility. */
export enum eDesignShipType { None = 0, Starfighter = 1, Starship = 2, Starcruiser = 4 }

/** Operating ranges from local patrol to sustained deployment. */
export enum eOperatingRange {
  BrownWater = 0, // Boats, gunboats and harbour minesweepers.
  GreenWater = 1, // Corvettes, small ships, missile boats and seagoing minesweepers.
  BlueWater = 2, // Cruisers, frigates, large ships, guard ships and patrol ships.
}

/** Four design ranks in descending order of capability. */
export enum eDesignRank { I = 1, II = 2, III = 3, IV = 4 }

/** Size ratings for boats, ships and cruisers. */
export enum eDesignSize { None = 0, Tiny = 50, Small = 500, Medium = 1250, Large = 3500, Light = 7500, Heavy = 25000 }

/** The displacement estimate assigns one of the five combatant flags. */
export enum eDesignFlag {
  Y = 0, // Yard vessel.
  P = 1, // Patrol boat.
  F = 2, // Escort destroyer, frigate, corvette or sloop.
  D = 4, // Destroyer.
  C = 8, // Cruiser.
  R = 16, // Carrier.
  A = 32, // Auxiliary.
  M = 64, // Minesweeper.
  L = 128, // Assault ship.
  H = 256, // Survey vessel.
  K = 512, // Reserved K flag.
  S = 1024, // Special.
  X = 2048, // Experimental ship.
  G = 4096, // Guided missile.
}

/** Hull categories. Lengths and tonnages in the comments describe illustrative vessels. */
export enum eDesignHull {
  Unknown = 0,
  PatrolVessel = 1, // PP.
  PatrolCraft = 2, // PC, 35–55 m, 70–140 t.
  TorpedoBoat = 3, // PT, 20–30 m, 100–250 t.
  MissileBoat = 4, // PTG, 30–60 m, 250–500 t.
  PatrolBoat = 5, // PB, 20–45 m, 100–500 t.
  PatrolShip = 6, // PG, 45–85 m, 500–1,500 t.
  Corvette = 11, // FS, 60–100 m, 1,000–2,500 t.
  Frigate = 13, // FF, 75–150 m, 2,500–7,500 t.
  Destroyer = 14, // DD, 95–140 m, 5,000–15,000 t.
  Cruiser = 15, // CC, 140+ m, 10,000+ t.
  Carrier = 21, // CV.
  Battleship = 32, // BB.
}

/** Numeric designations for hull and equipment roles. */
export enum eDesignPrefix {
  IX = 0,
  PP = 1, // Patrol vessel.
  PC = 2, // Patrol craft.
  PT = 3, // Missile or torpedo boat.
  PB = 5, // Patrol boat.
  PG = 6, // Patrol ship or light corvette.
  FS = 11, // Corvette or light frigate.
  FFL = 12, // Light frigate.
  FF = 13, // Frigate.
  DD = 14, // Destroyer or heavy frigate.
  CL = 15, // Light cruiser.
  CG = 16, // Missile cruiser.
  CV = 21, // Carrier.
  BC = 31, // Battlecruiser.
  BB = 32, // Battleship.
  AA = 30, // Auxiliary ship.
  MM = 40, // Mine warfare vessel.
  LL = 50, // Assault ship.
  LC = 60, // Landing craft.
  YY = 70, // Service craft.
  TM = 80, // Merchant ship.
  TU = 90, // Fishing vessel.
}

/**
 * Operating licence associated with a design. Private: every captain and company. Military: warship
 * equipment, letters of marque and military charters. Authority: the Senate's licence, the highest.
 */
export enum eOperatingLicense { Private = 0, Military = 1, Authority = 2 }

/** Design roles for defence, attack and support. */
export enum eDesignRole { Patrol = 0, Escort = 1, Interceptor = 2, Destroyer = 3, Scout = 4, Support = 5 }
