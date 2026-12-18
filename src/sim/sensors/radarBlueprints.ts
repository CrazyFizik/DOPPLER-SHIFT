// Radar sets as built. Three search radars (data/radars.json) and three
// fire-control marks (data/fireControl.json); a ship blueprint names one of each, and fitRadar joins
// them into the installed radar fit. The ship installs a Radar and a FireControlRadar unit from it
// (ship/units.ts). Plain data, one entry per model, so balance changes stay in one place.

import { eRadarProcessing, eRangeDoppler, eSearchPattern } from './enums';
import { Waveform } from './Waveform';
import radars from '../../../data/radars.json';
import fireControl from '../../../data/fireControl.json';
import { checkShape, withIds } from '../data';
import { checkEmission, type Emission } from './emission';
import { averagePower_kW, beamWidth_deg, type SearchSet, type TrackSet } from './radarEquation';
import { TransmitterPower } from './TransmitterPower';

/**
 * A fire-control radar, a ship unit of its own (data/fireControl.json): it locks and illuminates
 * nothing beyond its range. Three marks: Mk I 15,000 km, Mk II 20,000 km, Mk III 30,000 km; "none"
 * for a set without one (a merchant).
 */
export interface FireControlBlueprint extends Omit<TrackSet, 'band_GHz'> {
  /** Outermost range for a detailed profile on a held contact, km. */
  profileRange_km: number;
  id: string;
  /** The LOCK dwell repeats this often, s (0: no fire-control radar). */
  lockInterval_s: number;
  /**
   * The PRFs the set can use, kHz, the tracking one first: it hops among them to avoid
   * eclipsing, and at acquisition all of them together resolve the Doppler ambiguity.
   */
  prfSchedule_kHz: readonly number[];
  /** Peak power of a pulse, kW (data); averagePower_kW is derived from it and the duty cycle on load. */
  peakPower_kW: number;
  /** Transmitter efficiency, RF out over electrical in; the draw is derived (TransmitterPower.Draw_MW). */
  transmitterEfficiency: number;
  /** Receiver, processor and cooling load while on, kW. */
  hotel_kW: number;
  name: string;
  description: string;
  mass_t: number;
  range_km: number;
  /** What its LOCK transmits: heard by the target's ESM and RWR. Its PRF is the schedule's first, derived on load. */
  emission: Emission;

  // Fire control is its own radar: the LOCK measures with these, never with the search set's.
  /** Derived on load: the diameter of a circular dish of the aperture, 2·√(A/π), m (0: no set). */
  arrayWidth_m: number;
  /** Derived on load from the band and the dish: the pencil beam, degrees (0: no set). */
  beamWidth_deg: number;
  /** Range resolution, km: the compressed pulse. A plain pulse resolves its own length, cτ/2. */
  rangeResolution_km: number;
  /** Derived on load: the blind zone while its pulse goes out, cτ/2, km. */
  minRange_km: number;
  /** Range accuracy, km: no LOCK plot is better (timing). */
  accuracy_km: number;
  /** Bearing accuracy, degrees: no LOCK plot is better (boresight). */
  bearingAccuracy_deg: number;
}

export type FireControlMark = keyof typeof fireControl;
checkShape('fireControl.json', fireControl, fireControl.mk2);
export const FIRE_CONTROL: Readonly<Record<FireControlMark, FireControlBlueprint>> = Object.fromEntries(Object.entries(withIds(fireControl))
  .map(([id, set]) => {
    const prfSchedule_kHz: readonly number[] = set.prfSchedule_kHz;
    // The LOCK tracks on the schedule's first PRF; the others resolve the Doppler ambiguity.
    const pulses = { ...set.emission, prf_kHz: prfSchedule_kHz[0] ?? 0 };
    const emission = checkEmission('fireControl.json', `${id}.emission`, { ...pulses,
      draw_MW: TransmitterPower.Draw_MW(averagePower_kW(set.peakPower_kW, pulses), set.transmitterEfficiency, set.hotel_kW) });
    const fitted = set.lockInterval_s > 0;
    if (!(set.profileRange_km >= 0 && set.profileRange_km <= set.range_km)) throw new Error(`fireControl.json: ${id}: invalid profile range`);
    const arrayWidth_m = fitted ? 2 * Math.sqrt(set.aperture_m2 / Math.PI) : 0;
    if (fitted) {
      if (!(set.aperture_m2 > 0) || !(set.rangeResolution_km > 0)) throw new Error(`fireControl.json: ${id}: a fitted set needs aperture_m2 and rangeResolution_km`);
      // A chirp compresses (τ·B > 1); a plain pulse resolves its own length (τ·B = 1).
      const timeBandwidth = emission.pulse_us * 1e-6 * Waveform.Bandwidth_Hz(set.rangeResolution_km);
      if (timeBandwidth < 0.99) throw new Error(`fireControl.json: ${id}: pulse ${emission.pulse_us} µs cannot resolve ${set.rangeResolution_km} km (τ·B = ${timeBandwidth.toFixed(2)})`);
    }
    return [id, { ...set, prfSchedule_kHz, emission, arrayWidth_m, averagePower_kW: averagePower_kW(set.peakPower_kW, emission),
      beamWidth_deg: fitted ? beamWidth_deg(arrayWidth_m, emission.band_GHz) : 0,
      minRange_km: Waveform.PulseLength_km(emission.pulse_us) }];
  })) as Record<FireControlMark, FireControlBlueprint>;

/** A search radar model (data/radars.json). */
export interface SearchRadarBlueprint extends SearchSet {
  /** How this display presents an ambiguous position. */
  searchPattern: eSearchPattern;
  /** Outermost range for a profile assembled over successive sweeps, km. */
  profileRange_km: number;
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
  /** Transmitter efficiency, RF out over electrical in; the draw is derived (TransmitterPower.Draw_MW). */
  transmitterEfficiency: number;
  /** Receiver, processor and cooling load while on, kW. */
  hotel_kW: number;

  // Coverage.
  /** Derived on load: the blind zone, cτ/2, km. The receiver is blanked while the pulse goes out. */
  minRange_km: number;
  /** The farthest instrumented range RANGE can select, km. */
  maxRange_km: number;

  // The waveform: the search PRF follows RANGE (Waveform.SearchPrf_Hz), the frame is the beam
  // positions times 2R/c (Waveform.SearchFrame_s), and an echo's RV is measured inside its pulse,
  // Doppler resolution λ / 2τ with τ the emission's pulse width. The data's PRF sets only the duty
  // cycle of the energy budget: long-pulse compression is the emulation's licence.
  /**
   * Full MTI rejection width as a fraction of one pulse's radial velocity resolution.
   * In debris fields the same fraction of each repeated PRF interval is blind to clutter.
   */
  mtiNotchShare: number;

  // Resolution: one look's error at SNR 1; it shrinks as 1/√(2·SNR).
  /** Range resolution, km (the pulse's compressed length). */
  rangeResolution_km: number;
  /**
   * The plot extractor and the chirp's range–Doppler coupling (Waveform.RangeDopplerCoupling_s):
   * corrected by the measured RV, left as a bias, or none for an unmodulated pulse.
   */
  rangeDoppler: eRangeDoppler;
  /** Echo processing: a coherent Doppler filter bank (RV, MTI) or one wide incoherent filter. */
  processing: eRadarProcessing;
  /**
   * The radial speeds the receiver passes, ±km/s: the bank's span, or the wide filter's window
   * (paid in noise, `filterLoss`). Faster echoes fade out within one bandwidth (Waveform).
   */
  dopplerCoverage_kms: number;
  /** Derived on load: the wide filter's noise over a matched one (1 for a filter bank). */
  filterLoss: number;
  /** The array's width across the azimuth beam, m; its height is the aperture over this width. */
  arrayWidth_m: number;
  /**
   * Derived on load from the band and the array width: the beam width, degrees. It sets the bearing
   * error, the search frame, the jammer's main lobe and the spread of a strobe.
   */
  beamWidth_deg: number;

  // Accuracy: what no echo and no number of looks removes (timing, boresight, calibration).
  /** Range accuracy, km: no plot is better, and no track settles below it. */
  accuracy_km: number;
  /** Bearing accuracy, degrees: the same across the line of sight (km grows with range). */
  bearingAccuracy_deg: number;

  /**
   * Refinement quality: how fast a track's first offset shrinks in ideal conditions. A strong look
   * a minute after the last keeps exp(−refinement) of the offset; weak or crowded looks
   * keep more.
   */
  refinement: number;

  /** What the search set transmits: band, pulse pattern and the power it draws. */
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
    const emission = checkEmission('radars.json', `${id}.emission`, { ...set.emission,
      draw_MW: TransmitterPower.Draw_MW(averagePower_kW(set.peakPower_kW, set.emission), set.transmitterEfficiency, set.hotel_kW) });
    const rangeDoppler = set.rangeDoppler as eRangeDoppler;
    const searchPattern = set.searchPattern as eSearchPattern;
    if (!Object.values(eSearchPattern).includes(searchPattern)) throw new Error(`radars.json: ${id}.searchPattern must be one of ${Object.values(eSearchPattern).join(', ')}`);
    if (!(set.profileRange_km >= 0 && set.profileRange_km <= set.maxRange_km)) throw new Error(`radars.json: ${id}: invalid profile range`);
    if (!Object.values(eRangeDoppler).includes(rangeDoppler)) throw new Error(`radars.json: ${id}.rangeDoppler must be one of ${Object.values(eRangeDoppler).join(', ')}`);
    const processing = set.processing as eRadarProcessing;
    if (!Object.values(eRadarProcessing).includes(processing)) throw new Error(`radars.json: ${id}.processing must be one of ${Object.values(eRadarProcessing).join(', ')}`);
    // The pulse and its resolution must agree: a chirp compresses (τ·B > 1), a plain pulse resolves
    // its own length (cτ/2 = ΔR).
    const bandwidth_Hz = Waveform.Bandwidth_Hz(set.rangeResolution_km);
    const timeBandwidth = emission.pulse_us * 1e-6 * bandwidth_Hz;
    if (rangeDoppler === eRangeDoppler.None ? Math.abs(timeBandwidth - 1) > 0.01 : timeBandwidth <= 1) {
      throw new Error(`radars.json: ${id}: pulse ${emission.pulse_us} µs and resolution ${set.rangeResolution_km} km give τ·B = ${timeBandwidth.toFixed(2)}; a chirp needs more than 1, a plain pulse 1 (within 1 %)`);
    }
    if (processing === eRadarProcessing.Incoherent && rangeDoppler === eRangeDoppler.Corrected) {
      throw new Error(`radars.json: ${id}: an incoherent set measures no RV to correct its chirp by`);
    }
    if (!(set.dopplerCoverage_kms > 0)) throw new Error(`radars.json: ${id}.dopplerCoverage_kms must be positive`);
    if (!(set.arrayWidth_m > 0)) throw new Error(`radars.json: ${id}.arrayWidth_m must be positive`);
    const filterLoss = processing === eRadarProcessing.Incoherent
      ? Waveform.WideFilterLoss(bandwidth_Hz, Waveform.DopplerShift_Hz(set.dopplerCoverage_kms, emission.band_GHz)) : 1;
    return [id, { ...set, searchPattern, rangeDoppler, processing, filterLoss, emission, averagePower_kW: averagePower_kW(set.peakPower_kW, emission),
      beamWidth_deg: beamWidth_deg(set.arrayWidth_m, emission.band_GHz), minRange_km: Waveform.PulseLength_km(emission.pulse_us) }];
  })) as Record<SearchRadarModel, SearchRadarBlueprint>;

/** A search radar with a fire-control mark beside it. */
export function fitRadar(search: SearchRadarBlueprint, fireControl: FireControlBlueprint): RadarBlueprint {
  return { ...search, fireControl };
}
