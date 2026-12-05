// What one object gives away on a tick (docs/sensors/sensor-model.md §2), frozen in the encounter's
// snapshot after flight. Sensors read only this: radar cross-section, infrared, and the emitters
// it carries (radar on a channel, noise jammer, DRFM false targets).
import { angleOf, sub, wrapAngle, type Vec2 } from '../vec';
import type { EmitterParams } from './emission';
import type { Illumination } from './radarEquation';
import { SENSOR_TUNING } from './tuning';
import type { eEmitterKind, eBroadcastRole, eObjectKind, eSpectralClass } from './enums';

/**
 * One transmission on the air this tick (contact-picture study §5.2): what ESM hears. Its power
 * sets how far it is heard; its parameters are the transmitting unit's own (model and fingerprint).
 */
export interface Transmission {
  kind: eEmitterKind;
  power: number;
  params: EmitterParams;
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
  /** Public game label carried by an active radio transmission. Silent objects reveal no label. */
  broadcastRole?: eBroadcastRole;
  id: number;
  kind: eObjectKind;
  pos: Vec2;
  vel: Vec2;
  heading: number;
  /** Radar cross-section, m² (a ship's: in profile). */
  rcs: number;
  /** Ships only: the cross-section depends on aspect (nose 1×, beam 3×). */
  aspectDependent: boolean;
  /** Infrared relative to a full main-drive plume: the plume, or a flare, plus the radiators. */
  ir: number;
  /** The spectrum of its brightest heat source; null for a cold object. */
  irClass?: eSpectralClass | null;
  /** Everything it transmits this tick (ESM). */
  transmissions?: Transmission[];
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

/** Pd = exp(−T / (1 + SNR)), Swerling I with a square-law detector (§3.2). */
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

/**
 * ESM SNR: 1 at the range where an emitter of this power is just heard, R_esm = R_esm_ref·√P (§3.6);
 * 0 beyond the receiver's instrumented limit (esm.maxRange_km).
 */
export function esmSnr(range: number, power: number): number {
  if (range > SENSOR_TUNING.esm.maxRange_km) return 0;
  const ratio = SENSOR_TUNING.esm.rangeRef_km / range;
  return power * ratio * ratio;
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

/** Is a bearing in our own stern cone while the drive burns (§4)? */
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
