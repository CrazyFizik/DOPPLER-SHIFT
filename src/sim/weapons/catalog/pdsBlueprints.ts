// Point defence sets as built. A ship blueprint names its set; the ship
// installs a PointDefence unit from it (ship/units.ts). Plain data, one entry per set.
//
// A PDS is a short-range automatic CIWS gun system: ready mounts engage incoming torpedoes
// round-robin in ascending time-to-impact order, covering an angular kinetic-fragment barrage
// sector about the measured aim, with a low kill rate per second of fire.
// A mount's magazine empties, then it reloads from the ship's reserve.

import pds from '../../../../data/pds.json';
import { checkShape, withIds } from '../../data';

export interface PdsBlueprint {
  id: string;
  description: string;
  /** Name on the damage board. */
  name: string;
  /** Installed mass, t (carved out of the blueprint's weapons mass). */
  mass_t: number;
  /** Independent automatic CIWS mounts: 1 on a freighter, 2 on a corvette, up to 16 on a capital ship. */
  mounts: number;
  /** Maximum reach in km, checked against the measured aim and separately against physical exposure. */
  range_km: number;
  /** Angular half-spread of the kinetic barrage cone about the measured aim, degrees. */
  patternSpread_deg: number;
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
for (const set of Object.values(PDS_SETS)) {
  if (set.patternSpread_deg < 0 || set.patternSpread_deg > 45 || (set.mounts > 0 && !set.patternSpread_deg))
    throw new Error('Invalid point-defence pattern on ' + set.id);
}
