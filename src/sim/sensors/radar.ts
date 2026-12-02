import { RADARS, type RadarBlueprint } from './radarBlueprints';
// The active radar (docs/sensors/sensor-model.md §3, §6): an electronically scanned array that
// gives every direction one dwell per frame. Each dwell can detect a target (Swerling I), and the
// frame also brings the ways a radar is fooled: thermal false alarms, clutter from debris fields
// (unless the MTI notch rejects it, together with whatever moves with the field), "running
// rabbits" from another radar on our channel, the noise strobe of a jammer, and a DRFM jammer's
// false targets. Every plot carries its errors; none carries the truth.
import { fieldOnBearing, type Environment } from '../environment';
import { angleOf, fromAngle, length, sub, wrapAngle, type Vec2 } from '../vec';
import {
  crossSection, DEG, detectionProbability, gaussian, poisson, radarSnr, radialVelocity, thresholdFor,
  type Signature,
} from './signature';
import { SENSOR_TUNING } from './tuning';

export interface RadarState {
  /** The installed set's blueprint. */
  spec: RadarBlueprint;
  /** Instrumented range set by RANGE, km: nothing beyond it is seen, and the frame scales with it. */
  range_km: number;
  /** Search sweep enabled. */
  on: boolean;
  /** The independent fire-control set is armed; it transmits only while holding a track. */
  fireControlOn: boolean;
  /** Channel 0–3 (A–D). */
  channel: number;
  /** Moving-target indicator: the Doppler notch at the clutter's speed. */
  mti: boolean;
  /** Where the frame's dwell sequence is, radians: directions are served in bearing order. */
  phase: number;
  /** Public number of the track being held. A newly acquired contact needs a new lock. */
  lock: number | null;
  lockPhase: number;
  /** The radar's own display: its raw plots within the afterglow, true and false alike, oldest first. */
  afterglow: { pos: Vec2; time: number }[];
}

export function createRadar(channel = 0, spec: RadarBlueprint = RADARS.corvette): RadarState {
  return { spec, range_km: spec.maxRange_km, on: false, fireControlOn: false, channel, mti: false, phase: 0, lock: null, lockPhase: 0, afterglow: [] };
}

/**
 * Put this tick's radar plots on the radar's own display and let the expired ones fade. `error`
 * gives a plot the error its track's estimate still carries (the first-estimate offset, sensor-
 * model 7.2.1), so the echoes gather where the symbol is and close in on the contact with it,
 * instead of showing its true place.
 */
export function recordAfterglow(radar: RadarState, plots: readonly RadarPlot[], time: number,
  error: (plot: RadarPlot) => Vec2 = () => ({ x: 0, y: 0 })): void {
  for (const plot of plots) {
    if (plot.kind !== 'radar') continue;
    const offset = error(plot);
    radar.afterglow.push({ pos: { x: plot.pos.x + offset.x, y: plot.pos.y + offset.y }, time });
  }
  // Plots arrive in time order: drop the expired head instead of rebuilding the list.
  let expired = 0;
  while (expired < radar.afterglow.length && time - radar.afterglow[expired].time > SENSOR_TUNING.radar.afterglow_s) expired++;
  if (expired > 0) radar.afterglow.splice(0, expired);
}

/** The shortest instrumented range RANGE can set, km. */
export const MIN_RADAR_RANGE_KM = 500;

/** RANGE: clamp the instrumented range to what the set can do. */
export function setRadarRange(radar: RadarState, km: number): void {
  radar.range_km = Math.min(radar.spec.maxRange_km, Math.max(MIN_RADAR_RANGE_KM, km));
}

/** Search frame now, s: beam positions × pulses × 2R/c at the instrumented range R (§3.7). */
export function radarFrame(radar: RadarState): number {
  return Math.max(radar.spec.minUpdate_s, radar.spec.frameAtMax_s * radar.range_km / radar.spec.maxRange_km);
}

/** LOCK dwell interval, s: the set's fire-control revisit. */
export function lockInterval(radar: RadarState): number {
  return radar.spec.lockInterval_s;
}

export function setRadarLock(radar: RadarState, number: number | null): void {
  if (radar.lock === number) return;
  radar.lock = number;
  radar.lockPhase = 0;
}

export const CHANNEL_NAMES = ['A', 'B', 'C', 'D'] as const;

export interface RadarPlot {
  kind: 'radar' | 'passive';
  /** The hidden object (or DRFM false target) behind the plot, or null for noise and clutter. */
  objectId: number | null;
  pos: Vec2;
  /** Measured radial velocity, km/s, positive opening. */
  radial: number;
  bearing: number;
  range: number;
  /** One-sigma errors along and across the line of sight, km. */
  errAlong: number;
  errCross: number;
  snr: number;
  /** The sensor's accuracy at this range, km: the error no number of plots removes (§7.2.1). */
  accuracy_km: number;
  /** The sensor's refinement quality: how much of a track's offset one strong plot removes (§7.2.1). */
  refinement: number;
}

/** Is `bearing` inside the arc the frame served this tick, from `from` turning by `swept`? */
export function inArc(bearing: number, from: number, swept: number): boolean {
  const ahead = wrapAngle(bearing - from);
  const positive = ahead < 0 ? ahead + 2 * Math.PI : ahead;
  return positive <= swept;
}

/** Jam-to-noise ratio a jammer of this power puts into our receiver from this range (main lobe). */
export function jamToNoise(range: number, power: number): number {
  const ratio = SENSOR_TUNING.jamming.rangeRef_km / range;
  return power * ratio * ratio;
}

/** Jamming noise in the direction `bearing`: full in the jammer's main lobe, a sidelobe share elsewhere. */
function jammingTowards(spec: RadarBlueprint, own: Signature, jammers: readonly Signature[], bearing: number): number {
  let noise = 0;
  for (const jammer of jammers) {
    const offset = sub(jammer.pos, own.pos);
    const off = Math.abs(wrapAngle(angleOf(offset) - bearing));
    const lobe = off <= spec.beamWidth_deg * DEG / 2 ? 1 : SENSOR_TUNING.jamming.sidelobe;
    noise += jamToNoise(length(offset), jammer.jammer) * lobe;
  }
  return noise;
}

/** A measured plot at a true range and bearing, with errors from its SNR (§3.3). */
function measure(spec: RadarBlueprint, own: Signature, objectId: number | null, range: number, bearing: number, radial: number,
  snr: number, random: () => number): RadarPlot {
  // Errors shrink with SNR (the set's resolution) down to its accuracy (timing and boresight limits).
  const errAlong = Math.hypot(spec.accuracy_km, spec.rangeResolution_km / Math.sqrt(2 * snr));
  const errBearing = Math.hypot(spec.bearingAccuracy_deg * DEG, spec.beamWidth_deg * DEG / (1.6 * Math.sqrt(2 * snr)));
  const measuredRange = range + errAlong * gaussian(random);
  const measuredBearing = wrapAngle(bearing + errBearing * gaussian(random));
  const pos = fromAngle(measuredBearing, measuredRange);
  return {
    kind: 'radar', objectId, pos: { x: own.pos.x + pos.x, y: own.pos.y + pos.y },
    radial: radial + spec.velocityResolution_kms / Math.sqrt(2 * snr) * gaussian(random),
    bearing: measuredBearing, range: measuredRange, errAlong, errCross: measuredRange * errBearing, snr,
    accuracy_km: Math.hypot(spec.accuracy_km, range * spec.bearingAccuracy_deg * DEG), refinement: spec.refinement,
  };
}

/**
 * A plot with no object: noise, clutter or interference. It crossed the threshold, so it carries
 * the errors of a plot at SNR = T, the weakest the detector passes.
 */
function falsePlot(spec: RadarBlueprint, own: Signature, range: number, bearing: number, radial: number, random: () => number): RadarPlot {
  return measure(spec, own, null, range, bearing, radial, thresholdFor(SENSOR_TUNING.radar.pfa), random);
}

/** The MTI notch: reject a plot moving with the debris field on its bearing (§3.4). */
function notched(radar: RadarState, own: Signature, environment: Environment, plot: RadarPlot): boolean {
  if (!radar.mti) return false;
  const field = fieldOnBearing(environment, own.pos, plot.bearing);
  if (!field) return false;
  const clutter = radialVelocity(own, { pos: field.center, vel: field.vel });
  return Math.abs(plot.radial - clutter) < SENSOR_TUNING.radar.notch_kms;
}

/** One tick of the radar's frame: the plots it produces. */
export function stepRadar(radar: RadarState, own: Signature, others: readonly Signature[], environment: Environment,
  effectiveness: number, dt: number, random: () => number, lockKey: number | null = null,
  lockAim?: { pos: Vec2; uncertainty: number }): RadarPlot[] {
  if (!radar.on && (!radar.fireControlOn || lockKey === null)) return [];
  const t = SENSOR_TUNING.radar;
  const spec = radar.spec;
  const frame = radarFrame(radar);
  const swept = 2 * Math.PI * dt / frame;
  const from = radar.phase;
  // The echo's SNR: what the transmitter sends times what the receiver can hear (§3.2).
  const power = effectiveness * spec.power * spec.sensitivity;
  // Inside the blind zone nothing is seen; false plots fall anywhere between it and RANGE.
  const blind = Math.min(spec.minRange_km, radar.range_km);
  const anyRange = () => blind + (radar.range_km - blind) * random();
  // Thermal noise, clutter and interference keep their rate per second: a shorter range has fewer
  // range cells per frame and more frames per minute (§3.7).
  const perSecond = dt / t.scan_s;
  const threshold = thresholdFor(t.pfa);
  const jammers = others.filter((other) => other.jammer > 0);
  const plots: RadarPlot[] = [];

  // Targets: one dwell per frame each, jamming noise added to the receiver noise.
  if (radar.on) {
    radar.phase = wrapAngle(radar.phase + swept);
    for (const target of others) {
      const dx = target.pos.x - own.pos.x;
      const dy = target.pos.y - own.pos.y;
      if (Math.abs(dx) > radar.range_km || Math.abs(dy) > radar.range_km) continue;
      const bearing = Math.atan2(dy, dx);
      if (!inArc(bearing, from, swept)) continue;
      const range = Math.hypot(dx, dy);
      if (range < blind || range > radar.range_km) continue;
      const noise = 1 + jammingTowards(spec, own, jammers, bearing);
      const snr = radarSnr(range, power, crossSection(target, own.pos)) / noise;
      const radial = radialVelocity(own, target);
      if (random() < detectionProbability(snr, threshold)) plots.push(measure(spec, own, target.id, range, bearing, radial, snr, random));
      // A DRFM jammer answers our pulse with its false targets at full repeater strength.
      for (const ghost of target.drfm ?? []) {
        const ghostSnr = radarSnr(range, power, 1) / noise;
        if (random() >= detectionProbability(ghostSnr, threshold)) continue;
        plots.push(measure(spec, own, ghost.key, range + ghost.range_km, bearing + ghost.bearing, radial + ghost.radial_kms, ghostSnr, random));
      }
    }
  }

  // LOCK: a long dwell on one target every lock interval (W.3, §3.7); it warns the target (RWR).
  // The dwell gathers `lockGain` times the energy of one search look.
  let fireControlPlot: RadarPlot | undefined;
  if (radar.fireControlOn && lockKey !== null && spec.lockInterval_s > 0) {
    radar.lockPhase += dt;
    const interval = Math.max(dt, lockInterval(radar));
    const target = radar.lockPhase >= interval ? others.find((other) => other.id === lockKey) : undefined;
    if (target) {
      radar.lockPhase = Math.min(radar.lockPhase - interval, interval);
      const offset = sub(target.pos, own.pos);
      const range = length(offset);
      const bearing = angleOf(offset);
      // The dwell searches our estimate of the target, not the target: the pencil beam steps over
      // the track's ±2σ around it (fire-control acquisition) and the energy is shared among those
      // beam positions. A target outside that area does not answer.
      const beam = spec.beamWidth_deg * DEG;
      let spread = 0;
      let off = 0;
      if (lockAim) {
        const toAim = sub(lockAim.pos, own.pos);
        spread = 2 * lockAim.uncertainty / Math.max(1, length(toAim));
        off = Math.abs(wrapAngle(angleOf(toAim) - bearing));
      }
      const positions = Math.max(1, 2 * spread / beam);
      const snr = spec.lockGain * radarSnr(range, power, crossSection(target, own.pos))
        / (1 + jammingTowards(spec, own, jammers, bearing)) / positions;
      const inBeam = off <= beam / 2 + spread;
      if (inBeam && range >= spec.minRange_km && random() < detectionProbability(snr, threshold)) {
        fireControlPlot = measure(spec, own, target.id, range, bearing, radialVelocity(own, target), snr, random);
        plots.push(fireControlPlot);
      }
    }
  }
  if (!radar.on) return plots;

  // Thermal false alarms: N_cells·Pfa per frame (§3.2).
  for (let i = poisson(t.cells * t.pfa * perSecond, random); i > 0; i--) {
    plots.push(falsePlot(spec, own, anyRange(), from + swept * random(), 0.5 * gaussian(random), random));
  }
  // Clutter: each debris field in view throws its plots over the frame, at the field's speed (§3.4).
  for (const field of environment.fields) {
    const centre = length(sub(field.center, own.pos));
    if (centre - field.radius_km > radar.range_km) continue;
    const clutterSpeed = radialVelocity(own, { pos: field.center, vel: field.vel });
    for (let i = poisson(field.clutterPerFrame * perSecond, random); i > 0; i--) {
      const r = field.radius_km * Math.sqrt(random());
      const at = fromAngle(2 * Math.PI * random(), r);
      const offset = sub({ x: field.center.x + at.x, y: field.center.y + at.y }, own.pos);
      plots.push(falsePlot(spec, own, length(offset), angleOf(offset), clutterSpeed + 0.03 * gaussian(random), random));
    }
  }
  // Mutual interference: another radar on our channel throws 4–16 plots a frame along its bearing (§3.5).
  const [fewest, most] = t.interferencePlots;
  const interferenceRate = (fewest + most) / 2 * perSecond;
  const interferenceRange = t.interferenceRange_km;
  const innerSquare = interferenceRange / 2;
  for (const emitter of others) {
    if (!emitter.radar || emitter.radar.channel !== radar.channel || emitter.radar.power <= 0) continue;
    const dx = emitter.pos.x - own.pos.x;
    const dy = emitter.pos.y - own.pos.y;
    const extent = Math.max(Math.abs(dx), Math.abs(dy));
    if (extent > interferenceRange || (extent > innerSquare && Math.hypot(dx, dy) > interferenceRange)) continue;
    const count = poisson(interferenceRate, random);
    if (count === 0) continue;
    const bearing = Math.atan2(dy, dx);
    for (let i = count; i > 0; i--) {
      plots.push(falsePlot(spec, own, anyRange(), bearing + spec.beamWidth_deg * DEG * (random() - 0.5), 1.5 * gaussian(random), random));
    }
  }
  // Jamming strobe: when the frame looks at a jammer, its noise crosses the threshold along the beam (§6).
  for (const jammer of jammers) {
    const offset = sub(jammer.pos, own.pos);
    const bearing = angleOf(offset);
    if (!inArc(bearing, from, swept)) continue;
    const noisePfa = Math.exp(-threshold / (1 + jamToNoise(length(offset), jammer.jammer)));
    const cells = SENSOR_TUNING.jamming.cellsPerBeam * radar.range_km / t.maxRange_km;
    for (let i = poisson(cells * noisePfa, random); i > 0; i--) {
      plots.push(falsePlot(spec, own, anyRange(), bearing + spec.beamWidth_deg * DEG * (random() - 0.5), gaussian(random), random));
    }
  }
  return plots.filter((plot) => plot === fireControlPlot || !notched(radar, own, environment, plot));
}
