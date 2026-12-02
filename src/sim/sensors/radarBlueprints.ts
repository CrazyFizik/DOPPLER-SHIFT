// Radar sets as built (sensor-model §3.7). A ship blueprint names its set; the ship installs a Radar
// unit from it (ship/units.ts), and its radar state reads the installed unit's blueprint. Plain
// data, one entry per set, so balance changes stay in one place.

import radars from '../../../data/radars.json';
import fireControl from '../../../data/fireControl.json';
import { checkOneOf, checkShape, withIds } from '../data';

/**
 * A fire-control radar, a ship unit of its own (data/fireControl.json): it locks and illuminates
 * nothing beyond its range. Three marks: Mk I 15,000 km, Mk II 20,000 km, Mk III 30,000 km; "none"
 * for a set without one (a merchant).
 */
export interface FireControlBlueprint {
  id: string;
  name: string;
  mass_t: number;
  range_km: number;
}

export type FireControlMark = keyof typeof fireControl;
export const FIRE_CONTROL: Readonly<Record<FireControlMark, FireControlBlueprint>> = withIds(fireControl);
checkShape('fireControl.json', fireControl, fireControl.mk2);

export interface RadarBlueprint {
  id: string;
  /** Name on the damage board. */
  name: string;
  /** Installed mass, t (carved out of the blueprint's sensors mass). */
  mass_t: number;
  /**
   * The set's fire-control radar, a separate unit: its mark (data/fireControl.json), resolved on
   * load. Its mass is also carved out of the sensors mass.
   */
  fireControl: FireControlBlueprint;

  // Transmitter and receiver.
  /**
   * Transmitter power relative to the reference set. It sets how far the echoes carry (the radar
   * equation, SNR ∝ power) and how loud the set is to everyone's ESM and RWR.
   */
  power: number;
  /**
   * Receiver sensitivity (gain) relative to the reference set: the weakest echo it detects is
   * 1/sensitivity of the reference's. It multiplies the echo's SNR like power does, but the set
   * is no louder for it.
   */
  sensitivity: number;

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

  // Fire control.
  /** The LOCK dwell repeats this often, s (0: the set has no fire-control mode). */
  lockInterval_s: number;
  /** A LOCK dwell's SNR over one search look (its longer dwell on one target). */
  lockGain: number;
}

/** The sets as built: data/radars.json, one entry per set; its key is its id (edit there). */
checkShape('radars.json', radars, radars.corvette);
const marks = Object.keys(FIRE_CONTROL) as FireControlMark[];
export const RADARS: Readonly<Record<keyof typeof radars, RadarBlueprint>> = Object.fromEntries(Object.entries(withIds(radars))
  .map(([id, set]) => [id, { ...set, fireControl: FIRE_CONTROL[checkOneOf('radars.json', `${id}.fireControl`, set.fireControl, marks)] }])) as Record<keyof typeof radars, RadarBlueprint>;
