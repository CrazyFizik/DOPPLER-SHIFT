import { FIRE_CONTROL, fitRadar, RADARS, type RadarBlueprint } from './radarBlueprints';
// The active radar (docs/sensors/sensor-model.md §3, §6): an electronically scanned array that
// gives every direction one dwell per frame. Each dwell can detect a target (Swerling I), and the
// frame also brings the ways a radar is fooled: thermal false alarms, clutter from debris fields
// (unless the MTI notch rejects it, together with whatever moves with the field), "running
// rabbits" from another radar on our channel, the noise strobe of a jammer, and a DRFM jammer's
// false targets. Every plot carries its errors; none carries the truth.
import { fieldOnBearing, type Environment } from '../environment';
import { angleOf, fromAngle, length, sub, wrapAngle, type Vec2 } from '../vec';
import {
  crossSection, DEG, detectionProbability, gaussian, poisson, radialVelocity, thresholdFor,
  type Signature,
} from './signature';
import { jamToNoise, jammingTowards, searchSnrPerM2, trackSnrPerM2 } from './radarEquation';
import { drfmGeometry } from './radarEcho';
import { SENSOR_TUNING } from './tuning';
import { eRangeSensor } from './enums';
import type { VelocityProjection } from './observation';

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
  /**
   * The object the LOCK's beam lies on this tick (see `illuminatedObject`), null with no LOCK or
   * nothing in the beam. It is physics, not knowledge: the object that hears the LOCK and answers it.
   */
  illuminated: number | null;
  /**
   * Someone watches this radar's own display (the player's ship): only then does it keep its raw
   * plots. No crew acts on the afterglow; an unwatched one would only fill memory.
   */
  display: boolean;
  /** The radar's own display: its raw plots within the afterglow, true and false alike, oldest first. */
  afterglow: { pos: Vec2; time: number }[];
  /** The arc the search swept on its last tick, null while it is off: the tracker's missed looks. */
  sweep?: { from: number; swept: number; blind_km: number; range_km: number; frame_s: number; beam: number } | null;
}

export function createRadar(channel = 0, spec: RadarBlueprint = fitRadar(RADARS.mr25, FIRE_CONTROL.mk2), display = false): RadarState {
  return { spec, range_km: spec.maxRange_km, on: false, fireControlOn: false, channel, mti: false, phase: 0, lock: null, lockPhase: 0, illuminated: null, display, afterglow: [] };
}

/**
 * Put this tick's radar plots on the radar's own display and let the expired ones fade. `error`
 * gives a plot the error its track's estimate still carries (the first-estimate offset, sensor-
 * model 7.2.1), so the echoes gather where the symbol is and close in on the contact with it,
 * instead of showing its true place.
 */
export function recordAfterglow(radar: RadarState, plots: readonly RadarPlot[], time: number,
  error: (plot: RadarPlot) => Vec2 = () => ({ x: 0, y: 0 })): void {
  if (!radar.display) return;
  for (const plot of plots) {
    if (plot.kind !== eRangeSensor.Radar) continue;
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
  return radar.spec.fireControl.lockInterval_s;
}

export function setRadarLock(radar: RadarState, number: number | null): void {
  if (radar.lock === number) return;
  radar.lock = number;
  radar.lockPhase = 0;
}

export const CHANNEL_NAMES = ['A', 'B', 'C', 'D'] as const;

export interface RadarPlot {
  kind: eRangeSensor;
  /** Receiver-local report index for one PCL illuminator in this update, not a target identity. */
  look?: number;
  /** A LOCK dwell's plot: a measurement of its own, apart from the search frame's (§7.1). */
  lock?: true;
  /** The hidden object (or DRFM false target) behind the plot, or null for noise and clutter. */
  objectId: number | null;
  pos: Vec2;
  /** Receiver radial velocity, km/s, positive opening, and one-sigma error; absent for bistatic plots. */
  radial?: number;
  errRadial?: number;
  /** Passive Doppler constrains a different world-velocity axis and is kept separate from receiver RV. */
  velocityProjection?: VelocityProjection;
  bearing: number;
  range: number;
  /** One-sigma errors along and across the line of sight, km. */
  errAlong: number;
  errCross: number;
  /** The SNR the plot was measured at (its errors follow from it). */
  snr: number;
  /**
   * The received power over the noise, as the detector measured it: above the threshold T, and
   * for a Swerling I echo of mean SNR s̄ it exceeds T by an exponential of mean 1 + s̄ (noise: of
   * mean 1). The CMS reads the echo's strength, and so its size, from this alone (§7.1).
   */
  amplitude: number;
  /**
   * Our own radar equation at the plot's range: the mean SNR a target of the reference cross-section
   * would give on this look (jamming noise and a LOCK's gain included). The CMS knows its own set,
   * so (amplitude − T − 1) / perRcs estimates the echo's cross-section (§7.6).
   */
  perRcs: number;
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

/** Receiver-known search calibration at an estimated position, including current frame and noise. */
export function searchSnrAt(radar: RadarState, own: Signature, others: readonly Signature[], pos: Vec2, effectiveness: number): number {
  if (!radar.on || effectiveness <= 0) return 0;
  const offset = sub(pos, own.pos);
  const range = length(offset);
  if (range <= 0 || range < radar.spec.minRange_km || range > radar.range_km) return 0;
  return searchSnrPerM2(radar.spec, range, radarFrame(radar), effectiveness)
    / (1 + jammingTowards(radar.spec, own.pos, others, angleOf(offset), radar.spec.beamWidth_deg * DEG / 2));
}

/**
 * False plots per km² per reference scan that interference and jamming strobes throw at `pos`
 * (§3.5, §6), from the same rates `stepRadar` draws them with: each strobe spreads its plots over
 * one beam width and evenly in range out to RANGE, so the density falls as 1/r. The receiver knows
 * where its strobes are; the tracker weighs a plot there against them before it gives the plot
 * to a track (tracker.ts, `associate`).
 */
export function strobeDensity(radar: RadarState, own: Signature, others: readonly Signature[], pos: Vec2): number {
  if (!radar.on) return 0;
  const t = SENSOR_TUNING.radar;
  const spec = radar.spec;
  const beam = spec.beamWidth_deg * DEG;
  const offset = sub(pos, own.pos);
  const range = length(offset);
  const blind = Math.min(spec.minRange_km, radar.range_km);
  if (range <= blind || range > radar.range_km) return 0;
  const bearing = angleOf(offset);
  // Plots per reference scan spread over one beam, evenly in range: per km² at this range.
  const perArea = 1 / (beam * (radar.range_km - blind) * range);
  const inStrobe = (other: Signature) => Math.abs(wrapAngle(angleOf(sub(other.pos, own.pos)) - bearing)) <= beam / 2;
  const [fewest, most] = t.interferencePlots;
  let density = 0;
  for (const emitter of others) {
    if (!emitter.radar || emitter.radar.channel !== radar.channel || emitter.radar.power <= 0 || !inStrobe(emitter)) continue;
    const dx = emitter.pos.x - own.pos.x;
    const dy = emitter.pos.y - own.pos.y;
    const extent = Math.max(Math.abs(dx), Math.abs(dy));
    if (extent > t.interferenceRange_km || (extent > t.interferenceRange_km / 2 && Math.hypot(dx, dy) > t.interferenceRange_km)) continue;
    density += (fewest + most) / 2 * perArea;
  }
  const threshold = thresholdFor(t.pfa);
  const framesPerScan = t.scan_s / radarFrame(radar);
  for (const jammer of others) {
    if (jammer.jammer <= 0 || !inStrobe(jammer)) continue;
    const noisePfa = Math.exp(-threshold / (1 + jamToNoise(spec, length(sub(jammer.pos, own.pos)), jammer.jammer)));
    const cells = SENSOR_TUNING.jamming.cellsPerBeam * radar.range_km / t.maxRange_km;
    density += cells * noisePfa * framesPerScan * perArea;
  }
  return density;
}

/** A target's echo before detection. */
interface Echo {
  id: number;
  range: number;
  bearing: number;
  radial: number;
  snr: number;
  /** The mean SNR of a reference cross-section at this range (the same for echoes in one cell). */
  perRcs: number;
}

/**
 * Unresolved targets (§5.3.1): echoes closer than the set's range resolution, beam width and
 * velocity resolution all at once fall in one cell and make one echo. Strongest first, each
 * echo joins the first cell whose leading echo it cannot be told from.
 */
function resolve(spec: RadarBlueprint, echoes: Echo[]): Echo[] {
  if (echoes.length < 2) return echoes;
  echoes.sort((a, b) => b.snr - a.snr);
  const beam = spec.beamWidth_deg * DEG;
  const cells: { lead: Echo; snr: number; range: number; bearing: number; radial: number }[] = [];
  for (const echo of echoes) {
    const cell = cells.find(({ lead }) => Math.abs(echo.range - lead.range) <= spec.rangeResolution_km
      && Math.abs(wrapAngle(echo.bearing - lead.bearing)) <= beam && Math.abs(echo.radial - lead.radial) <= spec.velocityResolution_kms);
    if (!cell) {
      cells.push({ lead: echo, snr: echo.snr, range: echo.range * echo.snr, bearing: 0, radial: echo.radial * echo.snr });
      continue;
    }
    cell.snr += echo.snr;
    cell.range += echo.range * echo.snr;
    cell.bearing += wrapAngle(echo.bearing - cell.lead.bearing) * echo.snr;
    cell.radial += echo.radial * echo.snr;
  }
  return cells.map(({ lead, snr, range, bearing, radial }) => ({
    id: lead.id, perRcs: lead.perRcs, snr, range: range / snr, bearing: wrapAngle(lead.bearing + bearing / snr), radial: radial / snr,
  }));
}

/** A measured plot at a true range and bearing, with errors from its SNR (§3.3). */
function measure(spec: RadarBlueprint, own: Signature, objectId: number | null, range: number, bearing: number, radial: number,
  snr: number, random: () => number, perRcs: number, signal: boolean): RadarPlot {
  // Errors shrink with SNR (the set's resolution) down to its accuracy (timing and boresight limits).
  const errAlong = Math.hypot(spec.accuracy_km, spec.rangeResolution_km / Math.sqrt(2 * snr));
  const errBearing = Math.hypot(spec.bearingAccuracy_deg * DEG, spec.beamWidth_deg * DEG / (1.6 * Math.sqrt(2 * snr)));
  const measuredRange = range + errAlong * gaussian(random);
  const measuredBearing = wrapAngle(bearing + errBearing * gaussian(random));
  const pos = fromAngle(measuredBearing, measuredRange);
  const errRadial = spec.velocityResolution_kms / Math.sqrt(2 * snr);
  // Above the threshold an exponential has no memory: the excess is exponential with the mean of
  // the echo's power, 1 + s̄ for a Swerling I echo, 1 for noise.
  const amplitude = thresholdFor(SENSOR_TUNING.radar.pfa) - (signal ? 1 + snr : 1) * Math.log(Math.max(random(), Number.MIN_VALUE));
  return {
    kind: eRangeSensor.Radar, objectId, pos: { x: own.pos.x + pos.x, y: own.pos.y + pos.y },
    radial: radial + errRadial * gaussian(random), errRadial,
    bearing: measuredBearing, range: measuredRange, errAlong, errCross: measuredRange * errBearing, snr, amplitude, perRcs,
    accuracy_km: Math.hypot(spec.accuracy_km, range * spec.bearingAccuracy_deg * DEG), refinement: spec.refinement,
  };
}

/**
 * A plot with no object: noise, clutter or interference. It crossed the threshold, so it carries
 * the errors of a plot at SNR = T, the weakest the detector passes.
 */
function falsePlot(spec: RadarBlueprint, own: Signature, range: number, bearing: number, radial: number, random: () => number,
  perRcs: number): RadarPlot {
  return measure(spec, own, null, range, bearing, radial, thresholdFor(SENSOR_TUNING.radar.pfa), random, perRcs, false);
}

/** The MTI notch: reject a plot moving with the debris field on its bearing (§3.4). */
function notched(radar: RadarState, own: Signature, environment: Environment, plot: RadarPlot): boolean {
  if (!radar.mti) return false;
  const field = fieldOnBearing(environment, own.pos, plot.bearing);
  if (!field) return false;
  const clutter = radialVelocity(own, { pos: field.center, vel: field.vel });
  return plot.radial !== undefined && Math.abs(plot.radial - clutter) < SENSOR_TUNING.radar.notch_kms;
}

/** The installed fit's angular acquisition cone: pencil beam plus the track's ±2σ search. */
export function fireControlBeam(spec: RadarBlueprint, from: Vec2, aim: { pos: Vec2; uncertainty: number }): { bearing: number; halfWidth: number } {
  const offset = sub(aim.pos, from);
  return { bearing: angleOf(offset), halfWidth: spec.beamWidth_deg * DEG / 2 + 2 * aim.uncertainty / Math.max(1, length(offset)) };
}

/**
 * The physical source answering the LOCK's observed gate (§3.7). The existing single-source
 * illumination model chooses the nearest eligible return; a DRFM delay can occupy the range gate
 * while its real source remains inside the angular beam. No eligible return means empty space.
 */
export function illuminatedObject(spec: RadarBlueprint, own: Signature, others: readonly Signature[],
  aim: { pos: Vec2; uncertainty: number }): number | null {
  const toAim = sub(aim.pos, own.pos);
  const aimRange = Math.max(1, length(toAim));
  const { bearing: aimBearing, halfWidth: cone } = fireControlBeam(spec, own.pos, aim);
  const window = 2 * aim.uncertainty + spec.rangeResolution_km;
  let best: number | null = null;
  let bestMiss = Infinity;
  for (const other of others) {
    if (other.id === own.id || other.ownerId === own.id) continue;
    const offset = sub(other.pos, own.pos);
    const range = length(offset);
    const bearing = angleOf(offset);
    if (Math.abs(wrapAngle(bearing - aimBearing)) > cone) continue;
    let miss = Math.abs(range - aimRange) <= window ? Math.hypot(other.pos.x - aim.pos.x, other.pos.y - aim.pos.y) : Infinity;
    // A range gate filters returned delays, not the outgoing beam: a repeater at another range
    // can answer in it. Only the physical source hears the illumination and gets an RWR warning.
    for (const ghost of other.drfm ?? []) {
      const echo = drfmGeometry(range, bearing, ghost);
      if (!echo || echo.range > spec.fireControl.range_km || Math.abs(echo.range - aimRange) > window
        || Math.abs(wrapAngle(echo.bearing - aimBearing)) > cone) continue;
      const at = fromAngle(echo.bearing, echo.range);
      miss = Math.min(miss, Math.hypot(own.pos.x + at.x - aim.pos.x, own.pos.y + at.y - aim.pos.y));
    }
    if (miss < bestMiss) {
      best = other.id;
      bestMiss = miss;
    }
  }
  return best;
}

/**
 * One tick of the radar's frame: the plots it produces. `lockKey` is the object the LOCK's beam
 * lies on (`illuminatedObject`), `lockAim` the estimate the dwell searches. Search and fire control
 * use their own equipment effectiveness; standalone callers may supply one strength for both.
 */
export function stepRadar(radar: RadarState, own: Signature, others: readonly Signature[], environment: Environment,
  effectiveness: number, dt: number, random: () => number, lockKey: number | null = null,
  lockAim?: { pos: Vec2; uncertainty: number }, fireControlEffectiveness = effectiveness): RadarPlot[] {
  radar.sweep = null;
  if (!radar.on && (!radar.fireControlOn || lockKey === null)) return [];
  const t = SENSOR_TUNING.radar;
  const spec = radar.spec;
  const frame = radarFrame(radar);
  const swept = 2 * Math.PI * dt / frame;
  const from = radar.phase;
  // The echo's SNR per square metre of cross-section: the search radar equation for this frame (§3.2).
  const perM2 = (range: number) => searchSnrPerM2(spec, range, frame, effectiveness);
  // Inside the blind zone nothing is seen; false plots fall anywhere between it and RANGE.
  const blind = Math.min(spec.minRange_km, radar.range_km);
  const anyRange = () => blind + (radar.range_km - blind) * random();
  // Thermal noise, clutter and interference keep their rate per second: a shorter range has fewer
  // range cells per frame and more frames per minute (§3.7).
  const perSecond = dt / t.scan_s;
  const threshold = thresholdFor(t.pfa);
  const jammers = others.filter((other) => other.jammer > 0);
  const plots: RadarPlot[] = [];

  // Targets: one dwell per frame each, jamming noise added to the receiver noise. Echoes in one
  // resolution cell (range, beam and Doppler: the set's own) are one echo: their power adds, and
  // the plot sits at their power-weighted centre, under the strongest one's name (§5.3.1).
  if (radar.on && effectiveness > 0) {
    radar.phase = wrapAngle(radar.phase + swept);
    radar.sweep = { from, swept, blind_km: blind, range_km: radar.range_km, frame_s: frame, beam: spec.beamWidth_deg * DEG };
    const echoes: Echo[] = [];
    for (const target of others) {
      const dx = target.pos.x - own.pos.x;
      const dy = target.pos.y - own.pos.y;
      if (Math.abs(dx) > radar.range_km || Math.abs(dy) > radar.range_km) continue;
      const bearing = Math.atan2(dy, dx);
      if (!inArc(bearing, from, swept)) continue;
      const range = Math.hypot(dx, dy);
      if (range < blind || range > radar.range_km) continue;
      const noise = 1 + jammingTowards(spec, own.pos, jammers, bearing, spec.beamWidth_deg * DEG / 2);
      const radial = radialVelocity(own, target);
      const perRcs = perM2(range) / noise;
      echoes.push({ id: target.id, range, bearing, radial, snr: perRcs * crossSection(target, own.pos), perRcs });
      // A DRFM jammer answers our pulse with its false targets at full repeater strength: each as
      // bright as the jamming ship in profile.
      for (const ghost of target.drfm ?? []) {
        const echo = drfmGeometry(range, bearing, ghost);
        if (!echo || echo.range < blind || echo.range > radar.range_km) continue;
        echoes.push({ id: ghost.key, range: echo.range, bearing: echo.bearing, radial: radial + ghost.radial_kms,
          snr: perRcs * target.rcs, perRcs });
      }
    }
    for (const echo of resolve(spec, echoes)) {
      if (random() < detectionProbability(echo.snr, threshold)) {
        plots.push(measure(spec, own, echo.id, echo.range, echo.bearing, echo.radial, echo.snr, random, echo.perRcs, true));
      }
    }
  }

  // LOCK: a long dwell on one target every lock interval (W.3, §3.7); it warns the target (RWR).
  // The dwell is the fire-control set's own: its transmitter, its antenna's gain and its dwell time
  // (the track radar equation).
  let fireControlPlot: RadarPlot | undefined;
  if (radar.fireControlOn && fireControlEffectiveness > 0 && lockKey !== null && spec.fireControl.lockInterval_s > 0) {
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
      const fireControl = { ...spec.fireControl, band_GHz: spec.fireControl.emission.band_GHz };
      // Angular footprint/resolution remain the installed fit's existing calibration; the FC
      // receiver's own aperture, temperature and losses determine its collected jammer noise.
      const perRcs = trackSnrPerM2(fireControl, range, fireControlEffectiveness)
        / (1 + jammingTowards(fireControl, own.pos, jammers, bearing, beam / 2)) / positions;
      const inBeam = off <= beam / 2 + spread;
      const aimRange = lockAim ? length(sub(lockAim.pos, own.pos)) : range;
      const window = lockAim ? 2 * lockAim.uncertainty + spec.rangeResolution_km : Infinity;
      let echo: Echo | null = inBeam && range >= spec.minRange_km && Math.abs(range - aimRange) <= window
        ? { id: target.id, range, bearing, radial: radialVelocity(own, target), snr: perRcs * crossSection(target, own.pos), perRcs } : null;
      if (inBeam) for (const ghost of target.drfm ?? []) {
        const geometry = drfmGeometry(range, bearing, ghost);
        if (!geometry || geometry.range < spec.minRange_km || geometry.range > spec.fireControl.range_km
          || Math.abs(geometry.range - aimRange) > window
          || (lockAim && Math.abs(wrapAngle(geometry.bearing - angleOf(sub(lockAim.pos, own.pos)))) > beam / 2 + spread)) continue;
        const snr = perRcs * target.rcs;
        if (!echo || snr > echo.snr) echo = { id: ghost.key, ...geometry, radial: radialVelocity(own, target) + ghost.radial_kms, snr, perRcs };
      }
      if (echo && random() < detectionProbability(echo.snr, threshold)) {
        fireControlPlot = { ...measure(spec, own, echo.id, echo.range, echo.bearing, echo.radial, echo.snr, random, echo.perRcs, true), lock: true };
        plots.push(fireControlPlot);
      }
    }
  }
  if (!radar.on || effectiveness <= 0) return plots;

  // Thermal false alarms: N_cells·Pfa per frame (§3.2).
  for (let i = poisson(t.cells * t.pfa * perSecond, random); i > 0; i--) {
    const range = anyRange();
    plots.push(falsePlot(spec, own, range, from + swept * random(), 0.5 * gaussian(random), random, perM2(range)));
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
      plots.push(falsePlot(spec, own, length(offset), angleOf(offset), clutterSpeed + 0.03 * gaussian(random), random, perM2(length(offset))));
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
      const range = anyRange();
      plots.push(falsePlot(spec, own, range, bearing + spec.beamWidth_deg * DEG * (random() - 0.5), 1.5 * gaussian(random), random, perM2(range)));
    }
  }
  // Jamming strobe: when the frame looks at a jammer, its noise crosses the threshold along the beam (§6).
  for (const jammer of jammers) {
    const offset = sub(jammer.pos, own.pos);
    const bearing = angleOf(offset);
    if (!inArc(bearing, from, swept)) continue;
    const noisePfa = Math.exp(-threshold / (1 + jamToNoise(spec, length(offset), jammer.jammer)));
    const cells = SENSOR_TUNING.jamming.cellsPerBeam * radar.range_km / t.maxRange_km;
    for (let i = poisson(cells * noisePfa, random); i > 0; i--) {
      const range = anyRange();
      // The CMS normalises by the noise it measures (CFAR), so the strobe's plots carry the
      // jamming in their equation, not in their amplitude.
      const noise = 1 + jamToNoise(spec, length(offset), jammer.jammer);
      plots.push(falsePlot(spec, own, range, bearing + spec.beamWidth_deg * DEG * (random() - 0.5), gaussian(random), random, perM2(range) / noise));
    }
  }
  return plots.filter((plot) => plot === fireControlPlot || !notched(radar, own, environment, plot));
}
