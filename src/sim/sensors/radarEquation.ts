// The radar equation in physical units. Every set is described by what it is
// built from: average transmitter power, antenna aperture, system noise temperature, losses, and
// the solid angle its search frame covers. Targets are measured in square metres.
//
//   Search (energy spread over the frame's solid angle Ω):
//     SNR = cal · P_av · A_e · T_frame · σ / (4π · Ω · R⁴ · k · T_sys · L)
//   Track (a fire-control dwell τ on one beam position, gain G = 4π·A_e/λ²):
//     SNR = cal · P_av · τ · G · A_e · σ / ((4π)² · R⁴ · k · T_sys · L)
//   Bistatic track (a LOCK's dwell τ at gain G_t, heard on another receiver's aperture A_r):
//     SNR = cal · P_av · τ · G_t · A_r · σ / ((4π)² · R_t² · R_r² · k · T_sys · L), receiver's T_sys and L
//   Bistatic (passive receiver of aperture A_r; the illuminator's search energy per steradian):
//     SNR = cal · loss · P_av · T_frame · σ · A_r / (4π · Ω · R_t² · R_r² · k · T_sys · L)
//   ESM (one way: the pulse's peak power through the antenna's gain toward the listener):
//     S = P_peak · G_toward / (4π · R²) · G_rx · λ² / 4π,  heard when S ≥ the receiver's threshold
//   Noise jamming (density P_j·G_j / B_j on the air, collected over the victim's aperture):
//     J/N = P_j · G_j · A_e / (B_j · 4π · R² · k · T_sys · L)
//
// `SENSOR_TUNING.radar.calibration` multiplies the three echo equations: 1 is the physical value.

import { SENSOR_TUNING } from './tuning';
import { TransmitterPower } from './TransmitterPower';
import { angleOf, length, sub, wrapAngle, type Vec2 } from '../vec';
import type { Signature } from './signature';

/** Boltzmann's constant, J/K. */
export const BOLTZMANN = 1.380649e-23;
/** Speed of light, m/s. */
const LIGHT_SPEED = 299_792_458;
const KM = 1_000;
const FOUR_PI = 4 * Math.PI;

/** What every set's receiver is built from. */
export interface Receiver {
  /** Effective antenna aperture, m². */
  aperture_m2: number;
  /** System noise temperature, K. */
  noiseTemperature_K: number;
  /** Total system losses (transmit, receive, processing), dB. */
  losses_dB: number;
}

/** A search set's transmitter and the sky it covers. */
export interface SearchSet extends Receiver {
  /** Average transmitted power, kW. */
  averagePower_kW: number;
  /** Half-height of the searched band above and below the ecliptic, degrees. */
  elevation_deg: number;
  /**
   * The receiver filter's noise over a matched one, ≥ 1 (an incoherent set's wide filter,
   * Waveform.WideFilterLoss): the echo's SNR is divided by it. Absent: matched.
   */
  filterLoss?: number;
}

/** A fire-control set: its own transmitter, antenna and dwell on one target. */
export interface TrackSet extends Receiver {
  averagePower_kW: number;
  /** One LOCK dwell, s: the energy it puts on one target. */
  dwell_s: number;
  /** Carrier frequency, GHz: it sets the antenna's gain (G = 4π·A_e/λ²). */
  band_GHz: number;
}

/** A power ratio from decibels. */
export const dbToRatio = (db: number): number => 10 ** (db / 10);

/** Receiver noise energy per look, J: k·T_sys·L. */
function noiseEnergy(set: Receiver): number {
  return BOLTZMANN * set.noiseTemperature_K * dbToRatio(set.losses_dB);
}

/** The solid angle a search frame covers, sr: a band of ±elevation round the sky, 4π·sin(θ). */
export function searchSolidAngle(set: Pick<SearchSet, 'elevation_deg'>): number {
  return FOUR_PI * Math.sin(Math.min(90, Math.max(0, set.elevation_deg)) * Math.PI / 180);
}

/** Search SNR of one square metre at `range_km`, for one frame of `frame_s` at `effectiveness`. */
export function searchSnrPerM2(set: SearchSet, range_km: number, frame_s: number, effectiveness = 1): number {
  const r = range_km * KM;
  return SENSOR_TUNING.radar.calibration * effectiveness * set.averagePower_kW * KM * set.aperture_m2 * frame_s
    / (FOUR_PI * searchSolidAngle(set) * r ** 4 * noiseEnergy(set) * (set.filterLoss ?? 1));
}

/** Range at which a target of `sigma_m2` gives `snr` for one search frame, km (the inverse of searchSnrPerM2). */
export function searchRange(set: SearchSet, frame_s: number, sigma_m2: number, snr: number, effectiveness = 1): number {
  return (searchSnrPerM2(set, 1, frame_s, effectiveness) * sigma_m2 / snr) ** 0.25;
}

/**
 * Half-power beamwidth of a uniformly illuminated aperture of width D across the beam,
 * θ = 0.886 λ/D, degrees.
 */
export function beamWidth_deg(width_m: number, band_GHz: number): number {
  const lambda = LIGHT_SPEED / (band_GHz * 1e9);
  return 0.886 * lambda / width_m * 180 / Math.PI;
}

/**
 * Monopulse (or amplitude-comparison) bearing error, rad: the beam over 1.6·√(2 SNR), the
 * slope of a sum-and-difference pattern (Barton, Radar System Analysis and Modeling), never
 * better than the set's calibration floor.
 */
export function bearingSigma_rad(beam_rad: number, floor_rad: number, snr: number): number {
  return Math.hypot(floor_rad, beam_rad / (1.6 * Math.sqrt(2 * snr)));
}

/** A tracking antenna's gain, G = 4π·A_e/λ². */
export function antennaGain(set: Pick<TrackSet, 'aperture_m2' | 'band_GHz'>): number {
  const lambda = LIGHT_SPEED / (set.band_GHz * 1e9);
  return FOUR_PI * set.aperture_m2 / lambda ** 2;
}

/** Track SNR of one square metre at `range_km` for one dwell at `effectiveness`. */
export function trackSnrPerM2(set: TrackSet, range_km: number, effectiveness = 1): number {
  const r = range_km * KM;
  return SENSOR_TUNING.radar.calibration * effectiveness * set.averagePower_kW * KM * set.dwell_s * antennaGain(set) * set.aperture_m2
    / (FOUR_PI ** 2 * r ** 4 * noiseEnergy(set));
}

/**
 * Bistatic SNR of one square metre lit by a fire-control dwell at `illuminatorToTarget_km` and heard
 * on `receiver` at `targetToReceiver_km`: a semi-active seeker's echo of its launcher's LOCK.
 */
export function bistaticTrackSnrPerM2(set: TrackSet, receiver: Receiver, illuminatorToTarget_km: number, targetToReceiver_km: number,
  effectiveness = 1): number {
  const rt = illuminatorToTarget_km * KM;
  const rr = targetToReceiver_km * KM;
  return SENSOR_TUNING.radar.calibration * effectiveness * set.averagePower_kW * KM * set.dwell_s * antennaGain(set) * receiver.aperture_m2
    / (FOUR_PI ** 2 * rt ** 2 * rr ** 2 * noiseEnergy(receiver));
}

/** A radar transmitter as ESM hears it: its average power, its antenna and its pulse pattern. */
export interface Transmitter {
  /** Peak power of a pulse, kW (a CW or noise transmitter: its power). */
  peakPower_kW: number;
  aperture_m2: number;
  emission: { band_GHz: number; prf_kHz: number; pulse_us: number };
}

/** Duty cycle PRF·τ of a pulse pattern; 1 for a continuous (CW or noise) transmitter. */
export function dutyCycle(emission: { prf_kHz: number; pulse_us: number }): number {
  return TransmitterPower.DutyCycle(emission.prf_kHz, emission.pulse_us);
}

/** Average power, kW: the peak over the duty cycle. Data quote the peak; the radar equation needs the average. */
export function averagePower_kW(peakPower_kW: number, emission: { prf_kHz: number; pulse_us: number }): number {
  return TransmitterPower.Average_kW(peakPower_kW, emission.prf_kHz, emission.pulse_us);
}

/** Peak power of the pulses, W. */
export function peakPower_W(set: Pick<Transmitter, 'peakPower_kW'>): number {
  return set.peakPower_kW * KM;
}

/** Effective isotropic radiated power, W, of a transmitter of `power_kW` through an antenna of `gain_dBi`. */
export function eirp_W(power_kW: number, gain_dBi: number): number {
  return power_kW * KM * dbToRatio(gain_dBi);
}

/** Fixed reference threshold, W, for transmitter power normalization; never an observer's fit. */
function esmThreshold_W(): number {
  return dbToRatio(SENSOR_TUNING.esm.referenceSensitivity_dBm) * 1e-3;
}

/** Convert reference-normalized received power to this receiver's signal/threshold margin. */
export function esmReceiverGain(sensitivity_dBm: number): number {
  return dbToRatio(SENSOR_TUNING.esm.referenceSensitivity_dBm - sensitivity_dBm);
}

/** A physical intercept receiver, independent of the shared transmitter-power encoding. */
export interface RfReceiver {
  sensitivity_dBm: number;
  maxRange_km: number;
  gain_dBi: number;
}

/** Decode reference-normalized RF power into this receiver's signal/threshold margin. */
export function rfReceiverMargin(range_km: number, power: number, receiver: RfReceiver): number {
  if (!(range_km > 0) || range_km > receiver.maxRange_km) return 0;
  const ratio = SENSOR_TUNING.esm.rangeRef_km / range_km;
  // The encoding's reference gain/threshold cancel; the installed receiver sets reception.
  return power * ratio * ratio * esmReceiverGain(receiver.sensitivity_dBm)
    * dbToRatio(receiver.gain_dBi - SENSOR_TUNING.esm.receiverGain_dBi);
}

/**
 * The ESM power of an emitter (LinkMargin.Esm): the power it puts into the ESM receiver at
 * esm.rangeRef_km over the fixed reference threshold. Receiver fitting changes reception via
 * esmReceiverGain, never this transmitter quantity or the catalogue power priors.
 * `eirp_W` is its peak power times its antenna's gain toward the listener. A continuous noise
 * emitter of `noiseBandwidth_MHz` is integrated over the ESM sample (esm.update_s): the
 * radiometer gain √(B·τ) lowers its threshold.
 */
export function esmPowerOfEirp(eirp_W: number, band_GHz: number, noiseBandwidth_MHz = 0): number {
  const e = SENSOR_TUNING.esm;
  const lambda = LIGHT_SPEED / (band_GHz * 1e9);
  const receiverAperture = dbToRatio(e.receiverGain_dBi) * lambda ** 2 / FOUR_PI;
  const r = e.rangeRef_km * KM;
  const integration = noiseBandwidth_MHz > 0 ? Math.sqrt(noiseBandwidth_MHz * 1e6 * e.update_s) : 1;
  return eirp_W / (FOUR_PI * r ** 2) * receiverAperture * integration / esmThreshold_W();
}

/** Reference healthy ESM reach, km, within the instrumented limit; no unknown observer fitting. */
export function esmReach_km(power: number): number {
  return Math.min(SENSOR_TUNING.esm.maxRange_km, SENSOR_TUNING.esm.rangeRef_km * Math.sqrt(Math.max(0, power)));
}

/**
 * The ESM power of a radar. A search set reaches a listener through its sidelobes (its main lobe
 * passes over it only for milliseconds a frame, and the ESM is instrumented on the sidelobe level);
 * a LOCK holds its main lobe on its target.
 */
export function esmPowerOf(set: Transmitter, mainLobe: boolean, effectiveness = 1): number {
  const gain = antennaGain({ aperture_m2: set.aperture_m2, band_GHz: set.emission.band_GHz })
    * (mainLobe ? 1 : dbToRatio(SENSOR_TUNING.esm.sidelobe_dB));
  return esmPowerOfEirp(effectiveness * peakPower_W(set) * gain, set.emission.band_GHz);
}

/** A noise jammer as built: its power, antenna gain and the band it spreads its noise over. */
export interface NoiseJammer {
  power_kW: number;
  gain_dBi: number;
  bandwidth_MHz: number;
}

/** A jammer's noise density on the air toward its victim, W/Hz of effective radiated power (Signature.jammer). */
export function jammerDensity(jammer: NoiseJammer, effectiveness = 1): number {
  return jammer.bandwidth_MHz > 0 ? effectiveness * eirp_W(jammer.power_kW, jammer.gain_dBi) / (jammer.bandwidth_MHz * 1e6) : 0;
}

/** A noise jammer's ESM power: its whole power through its gain, integrated over its band. */
export function jammerEsmPower(jammer: NoiseJammer, band_GHz: number, effectiveness = 1): number {
  return esmPowerOfEirp(effectiveness * eirp_W(jammer.power_kW, jammer.gain_dBi), band_GHz, jammer.bandwidth_MHz);
}

/**
 * Jam-to-noise ratio in a radar receiver's main lobe, from a jammer of this noise density at
 * `range_km`: the noise it collects over its aperture, J₀ = density · A_e / (4πR²), over its own
 * noise density k·T_sys·L. It adds to the receiver noise of every echo.
 */
export function jamToNoise(receiver: Receiver, range_km: number, density: number): number {
  const r = range_km * KM;
  return density * receiver.aperture_m2 / (FOUR_PI * r ** 2) / noiseEnergy(receiver);
}

/**
 * Noise collected in this receiver's look direction. The existing jammer is reactive/tunable:
 * Signature.jammer is the density delivered in the addressed receiving channel. Its emission
 * band is an ESM reference fingerprint, not a fixed-band cutoff or a spectral power-sharing model.
 */
export function jammingTowards(receiver: Receiver, from: Vec2, jammers: readonly Signature[], bearing: number, halfBeam: number): number {
  let noise = 0;
  for (const jammer of jammers) {
    if (jammer.jammer <= 0) continue;
    const offset = sub(jammer.pos, from);
    const off = Math.abs(wrapAngle(angleOf(offset) - bearing));
    const lobe = off <= halfBeam ? 1 : SENSOR_TUNING.jamming.sidelobe;
    noise += jamToNoise(receiver, Math.max(1e-6, length(offset)), jammer.jammer) * lobe;
  }
  return noise;
}

/** What a passive receiver knows of an illuminator: its search energy per steradian per frame, J/sr. */
export interface Illumination {
  /** Average power on the air, W. */
  power_W: number;
  /** The frame's solid angle, sr. */
  solidAngle_sr: number;
  /** Search frame, s. */
  frame_s: number;
  /** Carrier, GHz: a passive receiver's beam on this echo follows it. */
  band_GHz: number;
}

/** Bistatic SNR of one square metre, lit at `illuminatorToTarget` km and heard at `targetToReceiver` km. */
export function bistaticSnrPerM2(illumination: Illumination, illuminatorToTarget_km: number, targetToReceiver_km: number,
  effectiveness = 1): number {
  const p = SENSOR_TUNING.passive;
  const rt = illuminatorToTarget_km * KM;
  const rr = targetToReceiver_km * KM;
  return SENSOR_TUNING.radar.calibration * p.bistaticLoss * effectiveness * illumination.power_W * illumination.frame_s * p.aperture_m2
    / (FOUR_PI * illumination.solidAngle_sr * rt ** 2 * rr ** 2 * noiseEnergy(p));
}
