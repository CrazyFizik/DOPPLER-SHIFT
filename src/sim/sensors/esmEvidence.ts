// ESM association evidence (sensor-model §7.1): what an intercept says about whether a track's
// contact sent it or some other source did. The same likelihood ratio that decides whether a radar
// plot joins a track (tracker.scoreGain): the bearing against the new-source density, plus, for a
// track with a range, the intercept's strength against the strength the track's contact would give
// there (amplitude as a feature: Lerro and Bar-Shalom, "Automated tracking with target amplitude
// information", 1990). Every number comes from the catalogues and the tuning already in use.

import equipmentLines from '../../../data/emSignatures.json';
import { FIRE_CONTROL, RADARS } from './radarBlueprints';
import { EW_SUITES } from './ewBlueprints';
import { eirp_W, esmPowerOf, esmPowerOfEirp, jammerEsmPower } from './radarEquation';
import { normalCdf } from './signature';
import { SENSOR_TUNING } from './tuning';
import { TORPEDOES, TORPEDO_TYPES } from '../weapons/torpedoBlueprints';
import { eEmitterKind } from './enums';

/** The ESM power a kind of emitter can have at full effectiveness, ln: its catalogue's weakest and strongest. */
export interface PowerSpan { lo: number; hi: number }

let spans: Record<eEmitterKind, PowerSpan> | undefined;

/**
 * Every kind's span from the catalogues, as the emitters transmit it (encounter.transmissionsOf):
 * search radars through their sidelobes and navigation beacons through their fan; fire control
 * through its main lobe (only the locked contact hears it); noise jammers of the EW suites and the
 * jammer buoy; the IFF interrogator and transponder; active seekers through sidelobes or main lobe;
 * module leakage from idle to full thrust.
 */
export function esmPowerSpans(): Readonly<Record<eEmitterKind, PowerSpan>> {
  if (spans) return spans;
  const t = SENSOR_TUNING;
  const span = (powers: number[]): PowerSpan => {
    const heard = powers.filter((power) => power > 0).map(Math.log);
    return { lo: Math.min(...heard), hi: Math.max(...heard) };
  };
  const lines = Object.values(equipmentLines as Record<string, Record<string, { band_GHz: number; eirp_W: number; thrustEirp_W: number }[]>>)
    .flatMap((models) => Object.values(models).flat());
  const seekers = TORPEDO_TYPES.flatMap((type) => {
    const seeker = TORPEDOES[type].seeker.active;
    if (!seeker) return [];
    const set = { peakPower_kW: seeker.peakPower_kW, aperture_m2: seeker.aperture_m2, emission: seeker.emission };
    return [esmPowerOf(set, false), esmPowerOf(set, true)];
  });
  spans = {
    [eEmitterKind.Radar]: span([...Object.values(RADARS).map((radar) => esmPowerOf(radar, false)),
      esmPowerOfEirp(eirp_W(t.beacon.peakPower_kW, t.beacon.gain_dBi), t.beaconEmission.band_GHz)]),
    [eEmitterKind.FireControl]: span(Object.values(FIRE_CONTROL).map((fc) => esmPowerOf(fc, true))),
    [eEmitterKind.Jammer]: span([...Object.values(EW_SUITES).map((suite) => jammerEsmPower(suite.jammer, suite.emission.band_GHz)),
      jammerEsmPower(t.buoyJammer, t.buoyEmission.band_GHz)]),
    [eEmitterKind.Iff]: span(Object.values(t.iff.interrogator).map((band) => esmPowerOfEirp(eirp_W(t.iff.interrogatorPower_kW, t.iff.interrogatorGain_dBi), band.band_GHz))),
    [eEmitterKind.Transponder]: span([esmPowerOfEirp(eirp_W(t.iff.transponderPower_kW, t.iff.transponderGain_dBi), t.iff.transponder.band_GHz)]),
    [eEmitterKind.Seeker]: span(seekers),
    [eEmitterKind.Equipment]: span([...lines.map((line) => esmPowerOfEirp(line.eirp_W, line.band_GHz)),
      ...lines.map((line) => esmPowerOfEirp(line.eirp_W + line.thrustEirp_W, line.band_GHz))]),
  };
  return spans;
}

/**
 * New sources per radian of bearing on one ESM look: the radar's density of new contacts
 * (`tracker.score.newTargets_km2`, per search frame) over one ESM update, out to the receiver's
 * instrumented limit (an area of R²/2 per radian).
 */
export function esmNewSourceDensity(): number {
  const t = SENSOR_TUNING;
  return t.tracker.score.newTargets_km2 * (t.esm.update_s / t.radar.scan_s) * t.esm.maxRange_km ** 2 / 2;
}

/** ln((1 − ε)·e^a + ε·e^b). */
function mixture(lnModel: number, lnFlat: number, epsilon: number): number {
  const a = Math.log(1 - epsilon) + lnModel;
  const b = Math.log(epsilon) + lnFlat;
  const top = Math.max(a, b);
  return top === -Infinity ? -Infinity : top + Math.log(Math.exp(a - top) + Math.exp(b - top));
}

/** ln of an even spread over [lo, hi] blurred by a normal of σ `sigma` (a normal when the spread is narrower than σ). */
function lnSpread(x: number, lo: number, hi: number, sigma: number): number {
  const width = hi - lo;
  if (width < 1e-3 * sigma) return -0.5 * ((x - (lo + hi) / 2) / sigma) ** 2 - Math.log(sigma * Math.sqrt(2 * Math.PI));
  const mass = normalCdf((hi - x) / sigma) - normalCdf((lo - x) / sigma);
  return Math.log(Math.max(mass, 1e-300) / width);
}

/**
 * ln p(x | another source): a source of this kind anywhere within the receiver's limit (evenly over
 * the area), its power evenly spread in ln over the kind's span, given that it is heard (x ≥ 0).
 * For one power p, x = p + ln(R_ref²/R²) and R² is even over [0, R_max²], so x − m is exponential
 * with m = p + 2·ln(R_ref/R_max); over the span [a, b] of m, f(x) = (e^(min(b, x) − x) − e^(a − x))/(b − a).
 */
function lnOther(x: number, span: PowerSpan, receiver: number): number {
  const shift = Math.log(receiver) + 2 * Math.log(SENSOR_TUNING.esm.rangeRef_km / SENSOR_TUNING.esm.maxRange_km);
  const a = span.lo + shift, b = span.hi + shift, w = b - a;
  // The share of these sources heard at all: ∫ f over x ≥ 0.
  const from = Math.max(0, a);
  const heard = w < 1e-9 ? Math.exp(a - from)
    : from >= b ? (Math.exp(b - from) - Math.exp(a - from)) / w
      : (b - from - Math.exp(a - from) + 1) / w;
  if (x < a || heard <= 0) return -Infinity;
  const f = w < 1e-9 ? Math.exp(a - x) : (Math.exp(Math.min(b, x) - x) - Math.exp(a - x)) / w;
  return Math.log(Math.max(f, 1e-300) / heard);
}

/**
 * Where a contact's emitters would be heard, as the shift of each kind's span in ln SNR:
 * x = p + shift with shift = ln(receiver) + 2·ln(R_ref/R), known to [lo, hi], blurred by σ.
 */
export interface AmplitudeShift { lo: number; hi: number; sigma: number }

/** The shift of a contact at a known range, blurred by what the range error makes of it (σ = 2σ_R/R). */
export function rangeShift(range_km: number, rangeSigma_km: number, receiver: number): AmplitudeShift {
  const r = Math.max(1, range_km);
  const shift = Math.log(receiver) + 2 * Math.log(SENSOR_TUNING.esm.rangeRef_km / r);
  return { lo: shift, hi: shift, sigma: Math.max(1e-3, 2 * rangeSigma_km / r) };
}

/** An intercept as amplitude evidence: its kind, its SNR and when it was heard. */
export interface HeardEmitter { kind: eEmitterKind; snr?: number; heard: number }

/**
 * The shift of a contact with no range, from what it was heard sending on its latest look: each
 * intercept of kind k at x_k puts the shift in [x_k − hi_k, x_k − lo_k], and all of them must hold
 * at once (a transponder, its power known, fixes it). Since that look the range may have changed
 * by the radial speed (`radial_kms`, plus the ESM's error on it) times the time gone, at most
 * 2·v·Δt/R in the shift, R the nearest range the shift allows. None, or intercepts that no one
 * contact explains (a group of two, a damaged transmitter): undefined, and strength says nothing.
 */
export function heardShift(heard: readonly HeardEmitter[], time: number, radial_kms: number, receiver: number): AmplitudeShift | undefined {
  const sounding = heard.filter((emitter) => (emitter.snr ?? 0) > 0);
  if (sounding.length === 0) return undefined;
  const latest = Math.max(...sounding.map((emitter) => emitter.heard));
  const spans = esmPowerSpans();
  let lo = -Infinity, hi = Infinity;
  for (const emitter of sounding) {
    if (emitter.heard < latest) continue;
    const x = Math.log(emitter.snr!);
    lo = Math.max(lo, x - spans[emitter.kind].hi);
    hi = Math.min(hi, x - spans[emitter.kind].lo);
  }
  if (lo > hi) return undefined;
  const nearest = SENSOR_TUNING.esm.rangeRef_km * Math.exp((Math.log(receiver) - hi) / 2);
  const speed = Math.abs(radial_kms) + SENSOR_TUNING.esm.radialSigma_kms;
  return { lo, hi, sigma: Math.max(1e-3, 2 * speed * Math.max(0, time - latest) / Math.max(1, nearest)) };
}

/**
 * ln p(x | the contact) − ln p(x | another source) for an intercept of `kind` at ln SNR `x` (§7.1).
 * The contact would be heard over its kind's span shifted by `shift`. Each hypothesis keeps the ESM
 * outlier share `classifier.epsilon.esm` (a damaged transmitter, a beam pattern the model does not
 * know), evenly over the heard strengths, so the strength alone never rules a contact out.
 */
export function esmAmplitudeRatio(kind: eEmitterKind, x: number, shift: AmplitudeShift, receiver: number): number {
  const span = esmPowerSpans()[kind];
  const epsilon = SENSOR_TUNING.classifier.epsilon.esm;
  const loudest = span.hi + Math.max(shift.hi, Math.log(receiver) + 2 * Math.log(SENSOR_TUNING.esm.rangeRef_km / SENSOR_TUNING.esm.maxRange_km));
  const flat = -Math.log(Math.max(1, Math.max(x, loudest) + 1));
  const contact = mixture(lnSpread(x, span.lo + shift.lo, span.hi + shift.hi, shift.sigma), flat, epsilon);
  const other = mixture(lnOther(x, span, receiver), flat, epsilon);
  return contact - other;
}
