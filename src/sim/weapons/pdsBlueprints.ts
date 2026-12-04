// Point defence sets as built (doppler-shift.md §5). A ship blueprint names its set; the ship
// installs a PointDefence unit from it (ship/units.ts). Plain data, one entry per set.
//
// A PDS is a short-range automatic gun system: each mount engages one incoming torpedo at a time,
// nearest first, beyond the torpedoes' fragment fields, with a low kill rate per second of fire.
// A mount's magazine empties, then it reloads from the ship's reserve.

import pds from '../../../data/pds.json';
import { checkShape, withIds } from '../data';

export interface PdsBlueprint {
  id: string;
  description: string;
  /** Name on the damage board. */
  name: string;
  /** Installed mass, t (carved out of the blueprint's weapons mass). */
  mass_t: number;
  /** Mounts, each engaging one torpedo: 2 on a corvette, up to 16 on a capital ship. */
  mounts: number;
  /** Engagement range, km: beyond the fragment field of a torpedo's burst. */
  range_km: number;
  /** Kill rate per second of fire on one torpedo: P(kill in t s) = 1 − exp(−rate·t). */
  killRate_s: number;
  /** Seconds of fire in one mount's magazine. */
  magazine_s: number;
  /** Time to reload an empty mount from the reserve, s. */
  reload_s: number;
  /** Seconds of fire in the ship's reserve, shared by all mounts. */
  reserve_s: number;
}

/** The sets as built: data/pds.json, one entry per set; its key is its id (edit there). */
export const PDS_SETS: Readonly<Record<keyof typeof pds, PdsBlueprint>> = withIds(pds);
checkShape('pds.json', pds, pds.corvette);
