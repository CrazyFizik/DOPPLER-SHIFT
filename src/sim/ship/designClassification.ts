import { eOperatingRange, eDesignRank, eDesignFlag, eDesignShipType, eDesignHull, eDesignPrefix, eDesignSize, eOperatingLicense } from './designEnums';
import { eShipType, eService } from './enums';
import { SHIP_TYPES } from './registry';

// Use single precision for reproducible threshold and rounding decisions.
const float = Math.fround;

export function estimateOperatingRange(range: number): eOperatingRange {
  range = float(range);
  if (range >= 1500) return eOperatingRange.BlueWater;
  if (range >= 100) return eOperatingRange.GreenWater;
  return eOperatingRange.BrownWater;
}

export function estimateRank(displacement: number, range = eOperatingRange.BlueWater): eDesignRank {
  displacement = float(displacement);
  if (displacement >= 5000 && range >= eOperatingRange.BlueWater) return eDesignRank.I;
  if (displacement >= 1500 && range >= eOperatingRange.BlueWater) return eDesignRank.II;
  if (displacement >= 500 && range >= eOperatingRange.GreenWater) return eDesignRank.III;
  return eDesignRank.IV;
}

export function estimateFlag(displacement: number): eDesignFlag {
  displacement = float(displacement);
  if (displacement >= 30000) return eDesignFlag.R;
  if (displacement >= 15000) return eDesignFlag.C;
  if (displacement >= 7500) return eDesignFlag.D;
  if (displacement >= 500) return eDesignFlag.F;
  return eDesignFlag.P;
}

export function estimateShipType(displacement: number, range = eOperatingRange.BlueWater): eDesignShipType {
  displacement = float(displacement);
  if (displacement >= 8000 && range >= eOperatingRange.BlueWater) return eDesignShipType.Starcruiser;
  if (displacement >= 500 && range >= eOperatingRange.GreenWater) return eDesignShipType.Starship;
  return eDesignShipType.Starfighter;
}

/** Several hulls can meet these conditions. The first matching hull has priority. */
export function estimateHull(displacement: number, size = 150, speedIndex = 25, range = eOperatingRange.BlueWater): eDesignHull {
  displacement = float(displacement);
  speedIndex = float(speedIndex);
  if (displacement >= 8000 && range >= eOperatingRange.BlueWater && size >= 150) return eDesignHull.Cruiser;
  if (displacement >= 6000 && range >= eOperatingRange.BlueWater && size >= 95 && size <= 140) return eDesignHull.Destroyer;
  if (displacement >= 3000 && range >= eOperatingRange.BlueWater && size >= 75 && size <= 150) return eDesignHull.Frigate;
  if (displacement >= 1000 && range >= eOperatingRange.GreenWater && size >= 60 && size <= 100) return eDesignHull.Corvette;
  if (displacement >= 500 && range >= eOperatingRange.GreenWater && size >= 45 && size <= 85) return eDesignHull.PatrolShip;
  if (displacement >= 200 && range >= eOperatingRange.BrownWater && size <= 60 && speedIndex >= 25) return eDesignHull.MissileBoat;
  if (displacement >= 100 && range >= eOperatingRange.BrownWater && size <= 30 && speedIndex >= 35) return eDesignHull.TorpedoBoat;
  if (displacement >= 100 && range >= eOperatingRange.BrownWater && size <= 45) return eDesignHull.PatrolBoat;
  if (displacement >= 70 && range >= eOperatingRange.BrownWater && size <= 55) return eDesignHull.PatrolCraft;
  return eDesignHull.PatrolVessel;
}

export function estimatePrefix(displacement: number, hull: eDesignHull): eDesignPrefix {
  displacement = float(displacement);
  if (displacement >= 25000 && hull === eDesignHull.Cruiser) return eDesignPrefix.BC;
  if (displacement >= 15000 && hull === eDesignHull.Cruiser) return eDesignPrefix.CG;
  if (displacement >= 6500 && hull === eDesignHull.Cruiser) return eDesignPrefix.CL;
  if (displacement >= 6000 && hull === eDesignHull.Destroyer) return eDesignPrefix.DD;
  if (displacement >= 3000 && hull === eDesignHull.Frigate) return eDesignPrefix.FF;
  if (displacement >= 1000 && hull === eDesignHull.Corvette) return eDesignPrefix.FS;
  if (displacement >= 500 && hull >= eDesignHull.PatrolShip) return eDesignPrefix.PG;
  if (displacement >= 200 && hull === eDesignHull.MissileBoat) return eDesignPrefix.PT;
  if (displacement >= 100 && hull === eDesignHull.TorpedoBoat) return eDesignPrefix.PT;
  if (displacement >= 100 && hull === eDesignHull.PatrolBoat) return eDesignPrefix.PB;
  if (hull === eDesignHull.PatrolCraft) return eDesignPrefix.PC;
  return eDesignPrefix.PP;
}

export function estimateSize(displacement: number, shipType: eDesignShipType): eDesignSize {
  displacement = float(displacement);
  if (displacement >= eDesignSize.Heavy && shipType === eDesignShipType.Starcruiser) return eDesignSize.Heavy;
  if (displacement >= eDesignSize.Light && shipType === eDesignShipType.Starcruiser) return eDesignSize.Light;
  if (displacement >= eDesignSize.Large && shipType === eDesignShipType.Starship) return eDesignSize.Large;
  if (displacement >= eDesignSize.Medium && shipType === eDesignShipType.Starship) return eDesignSize.Medium;
  return eDesignSize.Small;
}

export function estimateLicense(hull: eDesignHull): eOperatingLicense {
  switch (hull) {
    case eDesignHull.Cruiser: return eOperatingLicense.Authority;
    case eDesignHull.Frigate: case eDesignHull.Corvette: case eDesignHull.Destroyer:
    case eDesignHull.MissileBoat: case eDesignHull.TorpedoBoat: return eOperatingLicense.Military;
    default: return eOperatingLicense.Private;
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
  shipType: eDesignShipType;
  hull: eDesignHull;
  sizeType: eDesignSize;
  prefix: eDesignPrefix;
  license: eOperatingLicense;
}

/** Default assignments for a new design. An author can supply existing tags. */
export const DEFAULT_DESIGN_TAGS: Readonly<AssignedDesignTags> = Object.freeze({
  shipType: eDesignShipType.Starfighter, hull: eDesignHull.PatrolBoat, sizeType: eDesignSize.Small,
  prefix: eDesignPrefix.PB, license: eOperatingLicense.Private,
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
  const shipType = forced || assigned.shipType === eDesignShipType.None ? estimateShipType(displacement, range) : assigned.shipType;
  const hull = forced || assigned.hull === eDesignHull.Unknown ? estimateHull(displacement, span_m, speedIndex, range) : assigned.hull;
  const sizeType = forced || assigned.sizeType === eDesignSize.None ? estimateSize(displacement, shipType) : assigned.sizeType;
  const prefix = forced || assigned.prefix === eDesignPrefix.IX ? estimatePrefix(displacement, hull) : assigned.prefix;
  const license = forced || assigned.license === eOperatingLicense.Private ? estimateLicense(hull) : assigned.license;
  return {
    span_m, speedIndex, rangeIndex, range, rank: estimateRank(displacement, range), flag: estimateFlag(displacement),
    shipType, hull, sizeType, prefix, license, modelDesignation: `${eDesignPrefix[prefix]}-${ship.techLevel}${ship.level}`,
  };
}

/** A zero-based design index starts at pennant number ten. */
export function designPennantNumber(flag: eDesignFlag, number: number): string {
  return `${eDesignFlag[flag]}${number + 10}`;
}

/**
 * Check the opening fleet's patrol roles against registered full-load tonnes and service.
 * The design study above uses volume. Specialist roles and DD need an explicit fleet class.
 */
export function classifyPatrolHull(fullMass_t: number, service: eService): eShipType | undefined
{
  if (!Number.isFinite(fullMass_t) || fullMass_t <= 0) return undefined;
  const candidates = service === eService.Formation
    ? [eShipType.PatrolBoat, eShipType.PatrolShip] as const
    : [eShipType.Corvette, eShipType.Frigate] as const;
  return candidates.find((kind) =>
  {
    const [minimum, maximum] = SHIP_TYPES[kind].mass_t;
    return fullMass_t >= minimum && (kind === eShipType.PatrolBoat ? fullMass_t < maximum : fullMass_t <= maximum);
  });
}
