// Radar sets as built (sensor-model §3.7). Three search radars (data/radars.json) and three
// fire-control marks (data/fireControl.json); a ship blueprint names one of each, and fitRadar joins
// them into the installed radar fit. The ship installs a Radar and a FireControlRadar unit from it
// (ship/units.ts). Plain data, one entry per model, so balance changes stay in one place.

import radars from '../../../data/radars.json';
import fireControl from '../../../data/fireControl.json';
import { checkShape, withIds } from '../data';
import { checkEmission, type Emission } from './emission';
import { averagePower_kW, type SearchSet, type TrackSet } from './radarEquation';

/**
 * A fire-control radar, a ship unit of its own (data/fireControl.json): it locks and illuminates
 * nothing beyond its range. Three marks: Mk I 15,000 km, Mk II 20,000 km, Mk III 30,000 km; "none"
 * for a set without one (a merchant).
 */
export interface FireControlBlueprint extends Omit<TrackSet, 'band_GHz'> {
  id: string;
  /** The LOCK dwell repeats this often, s (0: no fire-control radar). */
  lockInterval_s: number;
  /** Peak power of a pulse, kW (data); averagePower_kW is derived from it and the duty cycle on load. */
  peakPower_kW: number;
  name: string;
  description: string;
  mass_t: number;
  range_km: number;
  /** What its LOCK transmits (§5.2.1): heard by the target's ESM and RWR. */
  emission: Emission;
}

export type FireControlMark = keyof typeof fireControl;
checkShape('fireControl.json', fireControl, fireControl.mk2);
export const FIRE_CONTROL: Readonly<Record<FireControlMark, FireControlBlueprint>> = Object.fromEntries(Object.entries(withIds(fireControl))
  .map(([id, set]) => {
    const emission = checkEmission('fireControl.json', `${id}.emission`, set.emission);
    return [id, { ...set, emission, averagePower_kW: averagePower_kW(set.peakPower_kW, emission) }];
  })) as Record<FireControlMark, FireControlBlueprint>;

/** A search radar model (data/radars.json). */
export interface SearchRadarBlueprint extends SearchSet {
  id: string;
  description: string;
  /** Name on the damage board. */
  name: string;
  /** Installed mass, t (carved out of the blueprint's sensors mass). */
  mass_t: number;

  // Transmitter and receiver (SearchSet, radarEquation.ts): aperture, noise temperature, losses and
  // the searched band. The data quote the peak power of a pulse; the average power the radar
  // equation integrates is the peak times the duty cycle (PRF · pulse width), derived on load.
  // The peak sets how loud the set is to ESM.
  /** Peak power of a pulse, kW. */
  peakPower_kW: number;

  // Coverage.
  /** Blind zone, km: the receiver is blanked while the pulse goes out, so nothing nearer is seen. */
  minRange_km: number;
  /** The farthest instrumented range RANGE can select, km. */
  maxRange_km: number;

  // Pulse repetition: how often each direction is looked at.
  /** Search frame at `maxRange_km`, s. It scales with the selected range (every direction waits for its echo). */
  frameAtMax_s: number;
  /** No search frame is shorter than this, s (processing and display). */
  minUpdate_s: number;

  // Resolution: one look's error at SNR 1; it shrinks as 1/√(2·SNR) (§3.3).
  /** Range resolution, km (the pulse's compressed length). */
  rangeResolution_km: number;
  /** Beam width, degrees: bearing error, the jammer's main lobe and the spread of a strobe. */
  beamWidth_deg: number;
  /** Doppler resolution, km/s. */
  velocityResolution_kms: number;

  // Accuracy: what no echo and no number of looks removes (timing, boresight, calibration).
  /** Range accuracy, km: no plot is better, and no track settles below it. */
  accuracy_km: number;
  /** Bearing accuracy, degrees: the same across the line of sight (km grows with range). */
  bearingAccuracy_deg: number;

  /**
   * Refinement quality: how fast a track's first offset shrinks in ideal conditions. A strong look
   * a minute after the last keeps exp(−refinement) of the offset (§7.2.1); weak or crowded looks
   * keep more.
   */
  refinement: number;

  /** What the search set transmits (§5.2.1): band, pulse pattern and the power it draws. */
  emission: Emission;
}

/**
 * A ship's radar fit: its search radar and the fire-control mark beside it (ships.json `radar` and
 * `fireControl`). Both masses are carved out of the blueprint's sensors mass.
 */
export interface RadarBlueprint extends SearchRadarBlueprint {
  fireControl: FireControlBlueprint;
}

export type SearchRadarModel = keyof typeof radars;

/** The search radars as built: data/radars.json, one entry per model; its key is its id (edit there). */
checkShape('radars.json', radars, radars.mr25);
export const RADARS: Readonly<Record<SearchRadarModel, SearchRadarBlueprint>> = Object.fromEntries(Object.entries(withIds(radars))
  .map(([id, set]) => {
    const emission = checkEmission('radars.json', `${id}.emission`, set.emission);
    return [id, { ...set, emission, averagePower_kW: averagePower_kW(set.peakPower_kW, emission) }];
  })) as Record<SearchRadarModel, SearchRadarBlueprint>;

/** A search radar with a fire-control mark beside it. */
export function fitRadar(search: SearchRadarBlueprint, fireControl: FireControlBlueprint): RadarBlueprint {
  return { ...search, fireControl };
}
