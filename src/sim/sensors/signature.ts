// What one object gives away on a tick, frozen in the encounter's
// snapshot after flight. Sensors read only this: radar cross-section, infrared, and the emitters
// it carries (radar on a channel, noise jammer, DRFM false targets).
import { angleOf, sub, wrapAngle, type Vec2 } from '../vec';
import type { EmitterParams } from './emission';
import type { Illumination } from './radarEquation';
import { SENSOR_TUNING } from './tuning';
import type { eEmitterKind, eBroadcastRole, eObjectKind, eSpectralClass } from './enums';
import type { CooperativeReport } from './picture/IContactPicture';

/**
 * One transmission on the air this tick: what ESM hears. Its power
 * sets how far it is heard; its parameters are the transmitting unit's own (model and fingerprint).
 */
export interface Transmission {
  kind: eEmitterKind;
  power: number;
  params: EmitterParams;
  /** A noise emitter's band, MHz: its noise raises every ESM channel inside it (LinkMargin.EsmJamToNoise). */
  bandwidth_MHz?: number;
  /** An addressed emission (a LOCK): only this receiver's ESM hears it. */
  receiverId?: number;
  /** A beam held on one receiver (an active seeker homing): that receiver hears this power, everyone else `power`. */
  boresight?: { receiverId: number; power: number };
}

/** One DRFM false target: offsets from the jamming ship, as our radar would measure them. */
export interface DrfmGhost {
  /** Stable association key of the false target: its tracks grow like real ones. */
  key: number;
  range_km: number;
  radial_kms: number;
  bearing: number;
}

export interface Signature {
  /** Private catalogue sample for an actual observation. A wreck retains only its design. */
  readonly blueprintId?: string;
  readonly wreck?: boolean;
  /** Public game label carried by an active radio transmission. Silent objects reveal no label. */
  broadcastRole?: eBroadcastRole;
  id: number;
  kind: eObjectKind;
  pos: Vec2;
  vel: Vec2;
  heading: number;
  /** Radar cross-section, m² (a ship's: in profile). */
  rcs: number;
  /** Apparent extent of a cloud of radar reflectors, km. Other echoes are points. */
  cloudRadius_km?: number;
  /** Ships only: the cross-section depends on aspect (nose 1×, beam 3×). */
  aspectDependent: boolean;
  /** Infrared relative to a full main-drive plume: the plume, or a flare, plus the radiators. */
  ir: number;
  /** The spectrum of its brightest heat source; null for a cold object. */
  irClass?: eSpectralClass | null;
  /** Everything it transmits this tick (ESM). */
  transmissions?: Transmission[];
  /** Its transponder's reply on the air: decoded by every ESM that hears the burst. */
  reply?: CooperativeReport;
  /** Main-drive throttle, 0–1: our own plume closes the stern cone (baffles). */
  throttle: number;
  /**
   * Its search transmitter on the air: `power` is its ESM power (radarEquation.esmPowerOf); the illumination (watts over the frame's solid angle) lights targets
   * for passive radar.
   */
  radar: ({ power: number; channel: number } & Illumination) | null;
  /** An addressed fire-control emission. Only this receiver's ESM samples it. */
  directedRadar?: { receiverId: number; power: number };
  /** Noise jammer on the air: its noise density, W/Hz of effective radiated power (radarEquation.jammerDensity); 0 off. */
  jammer: number;
  /** Active DRFM false targets, or null. */
  drfm: DrfmGhost[] | null;
  /** One repeater episode clock for all receivers. An untimed input describes a single sampled frame. */
  markerMotion?: { readonly age_s: number; readonly duration_s: number };
  /** A torpedo's launching ship: it knows its own torpedoes over the datalink, not as contacts. */
  ownerId?: number;
}

export const DEG = Math.PI / 180;

/** Swerling I threshold for a false-alarm probability: Pfa = exp(−T). */
export function thresholdFor(pfa: number): number {
  return -Math.log(pfa);
}

/** The SNR that gives Pd = 0.5 at the default threshold (a radar's quoted detection range). */
export const SNR_REF = thresholdFor(SENSOR_TUNING.radar.pfa) / Math.LN2 - 1;

/** Pd = exp(−T / (1 + SNR)), Swerling I with a square-law detector. */
export function detectionProbability(snr: number, threshold: number): number {
  return Math.exp(-threshold / (1 + snr));
}

/** Radar cross-section seen from `observer`, m²: aspect-dependent for ships (the profile is beam-on). */
export function crossSection(target: Signature, observer: Vec2): number {
  if (!target.aspectDependent) return target.rcs;
  const lineOfSight = angleOf(sub(observer, target.pos));
  const off = Math.abs(Math.sin(wrapAngle(lineOfSight - target.heading)));
  const { nose, beam } = SENSOR_TUNING.rcs;
  return target.rcs * (nose + (beam - nose) * off) / beam;
}

/** The error function (Abramowitz and Stegun 7.1.26, |error| < 1.5e-7). */
export function erf(x: number): number {
  const s = Math.sign(x);
  const t = 1 / (1 + 0.3275911 * Math.abs(x));
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return s * y;
}

/** The standard normal distribution function Φ(x). */
export function normalCdf(x: number): number {
  return 0.5 * (1 + erf(x / Math.SQRT2));
}

/** ln Φ(x), with the Mills-ratio tail below −5 where Φ itself loses its digits. */
export function lnNormalCdf(x: number): number {
  if (x > -5) return Math.log(normalCdf(x));
  return -0.5 * x * x - Math.log(-x * Math.sqrt(2 * Math.PI)) + Math.log(1 - 1 / (x * x));
}

/**
 * The IRST's false-alarm probability per resolution cell and look for a detection threshold in σ
 * of the star-field noise: Pfa = Φ(−T). With `irDetectionSnr` it converts the tunable threshold
 * (`ir.detectionSnr`) to and from a false-alarm rate, as the radar's `pfa` sets its threshold.
 */
export function irFalseAlarm(detectionSnr: number): number {
  return Math.exp(lnNormalCdf(-detectionSnr));
}

/** The detection threshold, in σ, that gives `pfa` per cell and look: Φ⁻¹(1 − pfa), by bisection. */
export function irDetectionSnr(pfa: number): number {
  let low = 0;
  let high = 40;
  for (let i = 0; i < 60; i++) {
    const mid = (low + high) / 2;
    if (irFalseAlarm(mid) > pfa) low = mid;
    else high = mid;
  }
  return (low + high) / 2;
}

/**
 * Range of a healthy reference IRST at the median threshold, clipped to its processing field.
 */
export function irstReach_km(intensity: number): number {
  const ir = SENSOR_TUNING.ir;
  return Math.min(ir.maxRange_km, ir.rangeRef_km * Math.sqrt(Math.max(0, intensity) / ir.detectionSnr));
}

/** One IR look's correlation with the last: ρ = exp(−look/integration) of the IRST's moving average. */
export function irCorrelation(): number {
  return Math.exp(-SENSOR_TUNING.ir.update_s / SENSOR_TUNING.ir.integration_s);
}

/** A standard normal deviate from a uniform stream (Box–Muller). */
export function gaussian(random: () => number): number {
  const u = Math.max(random(), Number.MIN_VALUE);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * random());
}

/** A Poisson count with mean λ (Knuth; λ is small here). */
export function poisson(lambda: number, random: () => number): number {
  if (!(lambda > 0)) return 0;
  const limit = Math.exp(-lambda);
  let count = 0;
  let product = random();
  while (product > limit) {
    count++;
    product *= random();
  }
  return count;
}

/** Is a bearing in our own stern cone while the drive burns? */
export function inBaffles(own: Signature, bearing: number): boolean {
  if (own.throttle <= 0) return false;
  const astern = wrapAngle(bearing - (own.heading + Math.PI));
  return Math.abs(astern) <= SENSOR_TUNING.baffle_deg * DEG;
}

/** Radial velocity of `target` seen from `own`, km/s, positive opening. */
export function radialVelocity(own: Signature, target: { pos: Vec2; vel: Vec2 }): number {
  const dx = target.pos.x - own.pos.x;
  const dy = target.pos.y - own.pos.y;
  const range = Math.hypot(dx, dy);
  if (range === 0) return 0;
  return ((target.vel.x - own.vel.x) * dx + (target.vel.y - own.vel.y) * dy) / range;
}
