/**
 * Reference estimates for comparing hull designs. Displacement supplies the design mass rating, and power is measured in engine units.
 * The longer of the two plan dimensions in metres is the hull span. Speed and range are indices.
 * Fleet registration uses the class explicitly assigned by the commissioned blueprint.
 */

export enum DesignShipType { None = 0, Starfighter = 1, Starship = 2, Starcruiser = 4 }

/** Operating ranges from local patrol to sustained deployment. */
export enum OperatingRange {
  BrownWater = 0, // Boats, gunboats and harbour minesweepers.
  GreenWater = 1, // Corvettes, small ships, missile boats and seagoing minesweepers.
  BlueWater = 2, // Cruisers, frigates, large ships, guard ships and patrol ships.
}

/** Four design ranks in descending order of capability. */
export enum DesignRank { I = 1, II = 2, III = 3, IV = 4 }

/** Size ratings for boats, ships and cruisers. */
export enum DesignSize { None = 0, Tiny = 50, Small = 500, Medium = 1250, Large = 3500, Light = 7500, Heavy = 25000 }

/** The displacement estimate assigns one of the five combatant flags. */
export enum DesignFlag {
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
export enum DesignHull {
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
export enum DesignPrefix {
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

/** Operating licence associated with a design. */
export enum OperatingLicense { Private = 0, Military = 1, Royal = 2 }
/** Design roles for defence, attack and support. */
export enum DesignRole { Patrol = 0, Escort = 1, Interceptor = 2, Destroyer = 3, Scout = 4, Support = 5 }

// Use single precision for reproducible threshold and rounding decisions.
const float = Math.fround;

export function estimateOperatingRange(range: number): OperatingRange {
  range = float(range);
  if (range >= 1500) return OperatingRange.BlueWater;
  if (range >= 100) return OperatingRange.GreenWater;
  return OperatingRange.BrownWater;
}

export function estimateRank(displacement: number, range = OperatingRange.BlueWater): DesignRank {
  displacement = float(displacement);
  if (displacement >= 5000 && range >= OperatingRange.BlueWater) return DesignRank.I;
  if (displacement >= 1500 && range >= OperatingRange.BlueWater) return DesignRank.II;
  if (displacement >= 500 && range >= OperatingRange.GreenWater) return DesignRank.III;
  return DesignRank.IV;
}

export function estimateFlag(displacement: number): DesignFlag {
  displacement = float(displacement);
  if (displacement >= 30000) return DesignFlag.R;
  if (displacement >= 15000) return DesignFlag.C;
  if (displacement >= 7500) return DesignFlag.D;
  if (displacement >= 500) return DesignFlag.F;
  return DesignFlag.P;
}

export function estimateShipType(displacement: number, range = OperatingRange.BlueWater): DesignShipType {
  displacement = float(displacement);
  if (displacement >= 8000 && range >= OperatingRange.BlueWater) return DesignShipType.Starcruiser;
  if (displacement >= 500 && range >= OperatingRange.GreenWater) return DesignShipType.Starship;
  return DesignShipType.Starfighter;
}

/** Several hulls can meet these conditions. The first matching hull has priority. */
export function estimateHull(displacement: number, size = 150, speedIndex = 25, range = OperatingRange.BlueWater): DesignHull {
  displacement = float(displacement);
  speedIndex = float(speedIndex);
  if (displacement >= 8000 && range >= OperatingRange.BlueWater && size >= 150) return DesignHull.Cruiser;
  if (displacement >= 6000 && range >= OperatingRange.BlueWater && size >= 95 && size <= 140) return DesignHull.Destroyer;
  if (displacement >= 3000 && range >= OperatingRange.BlueWater && size >= 75 && size <= 150) return DesignHull.Frigate;
  if (displacement >= 1000 && range >= OperatingRange.GreenWater && size >= 60 && size <= 100) return DesignHull.Corvette;
  if (displacement >= 500 && range >= OperatingRange.GreenWater && size >= 45 && size <= 85) return DesignHull.PatrolShip;
  if (displacement >= 200 && range >= OperatingRange.BrownWater && size <= 60 && speedIndex >= 25) return DesignHull.MissileBoat;
  if (displacement >= 100 && range >= OperatingRange.BrownWater && size <= 30 && speedIndex >= 35) return DesignHull.TorpedoBoat;
  if (displacement >= 100 && range >= OperatingRange.BrownWater && size <= 45) return DesignHull.PatrolBoat;
  if (displacement >= 70 && range >= OperatingRange.BrownWater && size <= 55) return DesignHull.PatrolCraft;
  return DesignHull.PatrolVessel;
}

export function estimatePrefix(displacement: number, hull: DesignHull): DesignPrefix {
  displacement = float(displacement);
  if (displacement >= 25000 && hull === DesignHull.Cruiser) return DesignPrefix.BC;
  if (displacement >= 15000 && hull === DesignHull.Cruiser) return DesignPrefix.CG;
  if (displacement >= 6500 && hull === DesignHull.Cruiser) return DesignPrefix.CL;
  if (displacement >= 6000 && hull === DesignHull.Destroyer) return DesignPrefix.DD;
  if (displacement >= 3000 && hull === DesignHull.Frigate) return DesignPrefix.FF;
  if (displacement >= 1000 && hull === DesignHull.Corvette) return DesignPrefix.FS;
  if (displacement >= 500 && hull >= DesignHull.PatrolShip) return DesignPrefix.PG;
  if (displacement >= 200 && hull === DesignHull.MissileBoat) return DesignPrefix.PT;
  if (displacement >= 100 && hull === DesignHull.TorpedoBoat) return DesignPrefix.PT;
  if (displacement >= 100 && hull === DesignHull.PatrolBoat) return DesignPrefix.PB;
  if (hull === DesignHull.PatrolCraft) return DesignPrefix.PC;
  return DesignPrefix.PP;
}

export function estimateSize(displacement: number, shipType: DesignShipType): DesignSize {
  displacement = float(displacement);
  if (displacement >= DesignSize.Heavy && shipType === DesignShipType.Starcruiser) return DesignSize.Heavy;
  if (displacement >= DesignSize.Light && shipType === DesignShipType.Starcruiser) return DesignSize.Light;
  if (displacement >= DesignSize.Large && shipType === DesignShipType.Starship) return DesignSize.Large;
  if (displacement >= DesignSize.Medium && shipType === DesignShipType.Starship) return DesignSize.Medium;
  return DesignSize.Small;
}

export function estimateLicense(hull: DesignHull): OperatingLicense {
  switch (hull) {
    case DesignHull.Cruiser: return OperatingLicense.Royal;
    case DesignHull.Frigate: case DesignHull.Corvette: case DesignHull.Destroyer:
    case DesignHull.MissileBoat: case DesignHull.TorpedoBoat: return OperatingLicense.Military;
    default: return OperatingLicense.Private;
  }
}

/** The displacement scalar uses the design volume in cubic metres. Antenna dimensions count elements. */
export interface HullDesignInputs {
  displacement: number;
  powerRating: number;
  planDimensions_m: readonly [number, number];
  antennaArray: readonly [number, number];
  antennaChannels: number;
  techLevel: number;
  level: number;
}

export interface AssignedDesignTags {
  shipType: DesignShipType;
  hull: DesignHull;
  sizeType: DesignSize;
  prefix: DesignPrefix;
  license: OperatingLicense;
}

/** Default assignments for a new design. An author can supply existing tags. */
export const DEFAULT_DESIGN_TAGS: Readonly<AssignedDesignTags> = Object.freeze({
  shipType: DesignShipType.Starfighter, hull: DesignHull.PatrolBoat, sizeType: DesignSize.Small,
  prefix: DesignPrefix.PB, license: OperatingLicense.Private,
});

/** Round halfway values to the nearest even integer. */
function roundToEven(value: number): number {
  const lower = Math.floor(value);
  if (value - lower === 0.5 && lower % 2 === 0) return lower;
  return Math.round(value);
}

/** Estimate range, rank and flag on every call. Set forced to derive the remaining assigned tags. */
export function classifyHullDesign(ship: HullDesignInputs, assigned: Readonly<AssignedDesignTags> = DEFAULT_DESIGN_TAGS, forced = false) {
  const displacement = float(ship.displacement);
  const powerPerDisplacement = float(float(float(ship.powerRating) * 4096) / displacement);
  const speedIndex = float(float(roundToEven(float(powerPerDisplacement / 5)) * 5) / 2);
  const [x, y] = ship.antennaArray;
  const arrayChannels = Math.imul(Math.imul(x, y), ship.antennaChannels);
  const ratio = float(displacement / float(arrayChannels));
  const rangeIndex = float(ratio * ratio);
  const range = estimateOperatingRange(rangeIndex);
  const span_m = Math.max(...ship.planDimensions_m);
  const shipType = forced || assigned.shipType === DesignShipType.None ? estimateShipType(displacement, range) : assigned.shipType;
  const hull = forced || assigned.hull === DesignHull.Unknown ? estimateHull(displacement, span_m, speedIndex, range) : assigned.hull;
  const sizeType = forced || assigned.sizeType === DesignSize.None ? estimateSize(displacement, shipType) : assigned.sizeType;
  const prefix = forced || assigned.prefix === DesignPrefix.IX ? estimatePrefix(displacement, hull) : assigned.prefix;
  const license = forced || assigned.license === OperatingLicense.Private ? estimateLicense(hull) : assigned.license;
  return {
    span_m, speedIndex, rangeIndex, range, rank: estimateRank(displacement, range), flag: estimateFlag(displacement),
    shipType, hull, sizeType, prefix, license, modelDesignation: `${DesignPrefix[prefix]}-${ship.techLevel}${ship.level}`,
  };
}

/** A zero-based design index starts at pennant number ten. */
export function designPennantNumber(flag: DesignFlag, number: number): string {
  return `${DesignFlag[flag]}${number + 10}`;
}
