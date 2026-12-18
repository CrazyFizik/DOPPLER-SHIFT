import { FIRE_CONTROL, fitRadar, RADARS, type RadarBlueprint } from './radarBlueprints';
// The active radar: an electronically scanned array that
// gives every direction one dwell per frame. Each dwell can detect a target (Swerling I), and the
// frame also brings the ways a radar is fooled: thermal false alarms, clutter from debris fields
// (unless the MTI notch rejects it, together with whatever moves with the field), "running
// rabbits" from another radar on our channel, the noise strobe of a jammer, and a DRFM jammer's
// false targets. Every plot carries its errors; none carries the truth.
import { clutterToNoise, fieldAt, largeBodies, shadowed, type DebrisField, type Environment, type SpaceObject } from '../environment';
import { add, angleOf, fromAngle, length, sub, wrapAngle, type Vec2 } from '../vec';
import { RangedGhostGate, type FalseLaw, type GhostGate } from './GhostSource';
import {
  crossSection, DEG, detectionProbability, gaussian, poisson, radialVelocity, thresholdFor,
  type Signature,
} from './signature';
import { bearingSigma_rad, jamToNoise, jammingTowards } from './radarEquation';
import { LinkMargin, type LinkTerms } from './LinkMargin';
import { drfmGeometry } from './radarEcho';
import { MarkerMotion } from './MarkerMotion';
import { SENSOR_TUNING } from './tuning';
import { Waveform } from './Waveform';
import { eBroadcastRole, eObjectKind, eObservationChannel, eRadarProcessing, eRangeDoppler, eRangeSensor } from './enums';
import type { VelocityProjection } from './observation';
import type { Look, LookLog, SensorCell } from './Look';

export interface RadarState {
  /** The installed set's blueprint. */
  spec: RadarBlueprint;
  /** The range scale of the search display, km. The frame scales with it. */
  range_km: number;
  /** Search sweep enabled. */
  on: boolean;
  /** The independent fire-control set is armed; it transmits only while holding a track. */
  fireControlOn: boolean;
  /** Channel 0–3 (A–D). */
  channel: number;
  /** Search MTI rejects radial drift against the local background. */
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
  sweep?: RadarSweep | null;
}

/** The arc a search frame swept on one tick, with the geometry the tracker needs for its missed looks. */
export interface RadarSweep { from: number; swept: number; blind_km: number; range_km: number; frame_s: number; beam: number }

export function createRadar(channel = 0, spec: RadarBlueprint = fitRadar(RADARS.mr25, FIRE_CONTROL.mk2), display = false): RadarState {
  return { spec, range_km: spec.maxRange_km, on: false, fireControlOn: false, channel, mti: false, phase: 0, lock: null, lockPhase: 0, illuminated: null, display, afterglow: [] };
}

/**
 * The radar display's raw returns on one pass, emulated rather than
 * measured. A detected search look of a source is drawn around the estimate of the contact it
 * feeds (`estimateOf`), with the look's own noise along and across its line of sight, so the echoes
 * gather where the symbol is and close in on the contact with it; a look whose contact has no
 * estimate shows its measured place. The false returns are drawn from the pass's false-plot laws:
 * thermal noise anywhere in the swept arc, clutter inside its field, strobes along the
 * interfering radar's or jammer's bearing.
 *
 * The display shows raw video, not the plot extractor's centroid (`paintedOffset`): each return
 * lands somewhere in the arc its echo painted, so the returns of one source smear into the arc of
 * the beam instead of stacking on one pixel.
 */
export function rawReturns(spec: RadarBlueprint, looks: readonly Look[], estimateOf: (look: Look) => Vec2 | null, laws: readonly FalseLaw[],
  random: () => number): Vec2[] {
  const out: Vec2[] = [];
  const painted = (at: Vec2, plot: RadarPlot): Vec2 => {
    const { along, across } = paintedOffset(spec, plot, random);
    const c = Math.cos(plot.bearing);
    const s = Math.sin(plot.bearing);
    return { x: at.x + along * c - across * s, y: at.y + along * s + across * c };
  };
  for (const look of looks) {
    if (look.Channel !== eObservationChannel.Search || !look.Detected || look.Plot === null) continue;
    const plot = look.Plot as RadarPlot;
    if (plot.kind !== eRangeSensor.Radar) continue;
    if (plot.paintOnly) {
      out.push(painted(plot.pos, plot));
      continue;
    }
    // Shared plot members have already contributed to one dot. Independent search images
    // keep their own paint even when they replace a pending observation in place.
    if (look.Source === null || (look.Absorbed && !plot.ghost)) continue;
    const estimate = estimateOf(look);
    if (estimate === null) {
      out.push(painted(plot.pos, plot));
      continue;
    }
    const along = plot.errAlong * gaussian(random);
    const across = plot.errCross * gaussian(random);
    const c = Math.cos(plot.bearing);
    const s = Math.sin(plot.bearing);
    out.push(painted({ x: estimate.x + along * c - across * s, y: estimate.y + along * s + across * c }, plot));
  }
  for (const law of laws) {
    for (let n = poisson(law.Plots, random); n > 0; n--) {
      const plot = law.Draw(random)?.Plot;
      if (plot && 'pos' in plot) out.push(painted(plot.pos, plot as RadarPlot));
    }
  }
  return out;
}

/**
 * Where in its painted cell one raw return shows, km along and across the line of sight from the
 * plot's centre. The sweeping beam paints an echo wherever its two-way pattern keeps it over the
 * threshold: with a Gaussian beam of 3 dB width θ_B the two-way gain is exp(−8 ln2 θ²/θ_B²), so an
 * echo of peak power A (in noise units, over the threshold T) paints ±θ_B √(ln(A/T) / (8 ln 2)),
 * the 3 dB two-way width at A = 2T. A bright echo blooms wider, a weak one (far, in clutter or under
 * jamming) shrinks to a speck. In range it fills one pulse, the range resolution.
 */
export function paintedOffset(spec: RadarBlueprint, plot: RadarPlot, random: () => number): { along: number; across: number } {
  const threshold = thresholdFor(SENSOR_TUNING.radar.pfa);
  const excess = Math.log(Math.max(1, (plot.amplitude ?? threshold) / threshold));
  const half = spec.beamWidth_deg * DEG * Math.sqrt(excess / (8 * Math.LN2));
  return {
    along: spec.rangeResolution_km * (random() - 0.5),
    across: plot.range * half * (2 * random() - 1),
  };
}

/** Put this pass's raw returns on the radar's own display and let the expired ones fade. */
export function recordAfterglow(radar: RadarState, returns: readonly Vec2[], time: number): void {
  if (!radar.display) return;
  for (const pos of returns) radar.afterglow.push({ pos: { ...pos }, time });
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

/** Search frame now, s: beam positions × 2R/c at the instrumented range R. */
export function radarFrame(radar: RadarState): number {
  return Waveform.SearchFrame_s(radar.spec.beamWidth_deg, radar.range_km);
}

/** The search chirp's range–Doppler coupling, km of range per km/s of RV (Waveform.RangeDopplerCoupling_s); 0 for a plain pulse. */
export function searchRangeDopplerCoupling(spec: RadarBlueprint): number {
  if (spec.rangeDoppler === eRangeDoppler.None) return 0;
  return Waveform.RangeDopplerCoupling_s(spec.emission.pulse_us, spec.emission.band_GHz, spec.rangeResolution_km);
}

/**
 * The search set's Doppler resolution: the RV measured inside one pulse, λ / 2τ, km/s.
 * Infinite for an incoherent set: it measures no RV, and Doppler tells none of its echoes apart.
 */
export function searchVelocityResolution(spec: RadarBlueprint): number {
  if (spec.processing === eRadarProcessing.Incoherent) return Infinity;
  return Waveform.DopplerResolution_kms(spec.emission.band_GHz, spec.emission.pulse_us * 1e-6);
}

/**
 * How the search receiver passes an echo of radial speed `radial` (eRadarProcessing): the share of
 * its power it keeps, and the radial speed of the filter that matched it (0 for the wide filter).
 * Beyond `dopplerCoverage_kms` an echo fades out within one bandwidth: a fast enough source is lost.
 */
export function searchDopplerResponse(spec: RadarBlueprint, radial: number): { gain: number; filter_kms: number } {
  const bandwidth = Waveform.Bandwidth_Hz(spec.rangeResolution_km);
  const shift = Waveform.DopplerShift_Hz(radial, spec.emission.band_GHz);
  const coverage = Waveform.DopplerShift_Hz(spec.dopplerCoverage_kms, spec.emission.band_GHz);
  if (spec.processing === eRadarProcessing.Incoherent) return { gain: Waveform.WideFilter(shift, bandwidth, coverage), filter_kms: 0 };
  const bank = Waveform.FilterBank(shift, bandwidth, coverage);
  return { gain: bank.Gain, filter_kms: radial * (shift === 0 ? 1 : bank.Filter_Hz / shift) };
}

/** Whether the set's MTI can work: only a coherent set sees the Doppler it would notch. */
function searchMtiOn(radar: RadarState): boolean {
  return radar.mti && radar.spec.processing === eRadarProcessing.Doppler;
}

/** The fire-control set's Doppler resolution over its dwell, λ / 2T, km/s. */
export function fireControlVelocityResolution(spec: RadarBlueprint): number {
  return Waveform.DopplerResolution_kms(spec.fireControl.emission.band_GHz, spec.fireControl.dwell_s);
}

/**
 * The RV a LOCK dwell reads. Its tracking PRF's Doppler repeats every λ·PRF/2, so the velocity
 * gate is centred on the track's own RV: the reading falls in the interval nearest that estimate,
 * right when the track's RV is right and wrong by whole spans when it is not. A track whose RV is
 * too coarse for the gate (3σ beyond half a span) or has none gets the whole schedule at once, whose
 * PRFs together resolve the ambiguity far beyond any closing speed.
 */
export function fireControlRadial(spec: RadarBlueprint, measured: number, truth: number, aim?: LockAim): number {
  const schedule = spec.fireControl.prfSchedule_kHz;
  if (schedule.length === 0 || aim?.radial === undefined || aim.radialSigma === undefined) return measured;
  const span = Waveform.RadialSpan_kms(schedule[0] * 1e3, spec.fireControl.emission.band_GHz);
  if (3 * aim.radialSigma > span / 2) return measured;
  return measured + Math.round((aim.radial - truth) / span) * span;
}

/** Whether a LOCK echo from `range_km` is eclipsed on every PRF of the set's schedule: hopping avoids the rest. */
export function fireControlEclipsed(spec: RadarBlueprint, range_km: number): boolean {
  const schedule = spec.fireControl.prfSchedule_kHz;
  if (schedule.length === 0) return false;
  const pulse_s = spec.fireControl.emission.pulse_us * 1e-6;
  for (const prf_kHz of schedule) {
    if (!Waveform.Eclipsed(range_km, prf_kHz * 1e3, pulse_s * prf_kHz * 1e3)) return false;
  }
  return true;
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
  /** A LOCK dwell's plot: a measurement of its own, apart from the search frame's. */
  lock?: true;
  /** The hidden object (or DRFM false target) behind the plot, or null for noise and clutter. */
  objectId: number | null;
  /**
   * A ghost echo's stable name: `drfm` for a DRFM false target (objectId is its key), or
   * a folded or reflected echo of a real source (objectId null). Absent for real echoes and noise.
   */
  ghost?: string;
  /** Private origin of a repeated image before the observer assigns its own history. */
  fold?: { readonly source: number; readonly trip: number };
  /** A transient paint mark that cannot feed a contact. */
  paintOnly?: true;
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
   * mean 1). The CMS reads the echo's strength, and so its size, from this alone.
   */
  amplitude: number;
  /**
   * Our own radar equation at the plot's range: the mean SNR a target of the reference cross-section
   * would give on this look (jamming noise and a LOCK's gain included). The CMS knows its own set,
   * so (amplitude − T − 1) / perRcs estimates the echo's cross-section.
   */
  perRcs: number;
  /** Fraction of a clean return available for comparing size and profile. */
  profileQuality?: number;
  /** The sensor's accuracy at this range, km: the error no number of plots removes. */
  accuracy_km: number;
  /** The sensor's refinement quality: how much of a track's offset one strong plot removes. */
  refinement: number;
}

/**
 * Ghost echoes of real sources, rolled on their own stream and
 * given to the contact picture only, not the plot tracker:
 * - a folded echo: a source beyond RANGE answers a later pulse, so it reads at `R − n·c/(2 PRF)`
 *   with the SNR of its true range;
 * - a multipath echo: a source near a large body also returns along target → body → own (and the
 *   reverse), so a ghost reads on the body's bearing at half the longer path. Against the direct
 *   echo its power is `2 σ_b R_t² / (4π d² R_b²)`, the body's cross-section over the spreading
 *   between them. It dies with the geometry.
 */
function ghostEchoes(radar: RadarState, own: Signature, others: readonly Signature[], bodies: readonly SpaceObject[], jammers: readonly Signature[],
  from: number, swept: number, blind: number, prf_Hz: number, duty: number, link: (range: number, interference: number) => number, random: () => number,
  mti: ReturnType<typeof searchMti> | null): RadarPlot[] {
  const spec = radar.spec;
  const threshold = thresholdFor(SENSOR_TUNING.radar.pfa);
  const beam = spec.beamWidth_deg * DEG;
  const out: RadarPlot[] = [];
  const echo = (name: string, range: number, bearing: number, radial: number, snr: number, perRcs: number, fold?: RadarPlot['fold']): void => {
    if (range < blind || range > radar.range_km || Waveform.Eclipsed(range, prf_Hz, duty)) return;
    if (mti?.(add(own.pos, fromAngle(bearing, range)), radial)) return;
    const response = searchDopplerResponse(spec, radial);
    if (random() >= detectionProbability(snr * response.gain, threshold)) return;
    const plot = measure(spec, own, null, range, bearing, radial, snr * response.gain, random, perRcs, true, searchVelocityResolution(spec),
      response.filter_kms);
    plot.ghost = name;
    if (fold) plot.fold = fold;
    out.push(plot);
  };
  for (const target of others) {
    // The diffuse cloud is already one aggregate patch. A second image on its parent
    // would repeatedly merge and split the rock after the particles have separated.
    if (target.rcs <= 0 || target.kind === eObjectKind.Ejecta) continue;
    const offset = sub(target.pos, own.pos);
    const range = length(offset);
    if (range <= 0) continue;
    const bearing = angleOf(offset);
    if (shadowed(bodies, own.pos, target.pos, target.id)) continue;
    const radial = radialVelocity(own, target);
    const noise = 1 + jammingTowards(spec, own.pos, jammers, bearing, beam / 2);
    if (range > radar.range_km) {
      if (!inArc(bearing, from, swept)) continue;
      const perRcs = link(range, noise);
      echo('fold:' + target.id, range % radar.range_km, bearing, radial, perRcs * crossSection(target, own.pos), perRcs,
        { source: target.id, trip: Math.floor(range / radar.range_km) });
      continue;
    }
    for (const body of bodies) {
      if (body.id === target.id) continue;
      const toBody = sub(body.pos, own.pos);
      const bodyBearing = angleOf(toBody);
      if (!inArc(bodyBearing, from, swept)) continue;
      const between = sub(target.pos, body.pos);
      const d = length(between);
      if (d <= (body.radius_km ?? 0)) continue;
      const bodyRange = length(toBody);
      const gain = 2 * body.rcs * range * range / (4 * Math.PI * (d * 1_000) ** 2 * bodyRange * bodyRange);
      const perRcs = link(range, noise);
      const pathRate = ((target.vel.x - body.vel.x) * between.x + (target.vel.y - body.vel.y) * between.y) / d;
      const ghostRadial = (radial + pathRate + radialVelocity(own, body)) / 2;
      echo('path:' + target.id + ':' + body.id, (range + d + bodyRange) / 2, bodyBearing, ghostRadial, perRcs * crossSection(target, own.pos) * gain, perRcs);
    }
  }
  return out;
}

/**
 * False plots per km² per frame at `pos`: thermal noise spread over the frame's
 * cells, the clutter of a debris field there (none with MTI), and the strobes of jammers and
 * radars on our channel (`strobeDensity`). A ghost's re-hit chance is this times its gate.
 */
export function falseDensity(radar: RadarState, own: Signature, others: readonly Signature[], environment: Environment, pos: Vec2): number {
  if (!radar.on) return 0;
  const t = SENSOR_TUNING.radar;
  const blind = Math.min(radar.spec.minRange_km, radar.range_km);
  const range = length(sub(pos, own.pos));
  if (range <= blind || range > radar.range_km) return 0;
  let perScan = t.cells * t.pfa / (2 * Math.PI * (radar.range_km - blind) * range);
  const field = searchMtiOn(radar) ? null : fieldAt(environment, pos);
  if (field) perScan += field.clutterPerFrame / (Math.PI * field.radius_km * field.radius_km);
  perScan += strobeDensity(radar, own, others, pos);
  return perScan * radarFrame(radar) / t.scan_s;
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
  return LinkMargin.Search(radar.spec, range, radarFrame(radar), effectiveness,
    1 + jammingTowards(radar.spec, own.pos, others, angleOf(offset), radar.spec.beamWidth_deg * DEG / 2));
}

/**
 * False plots per km² per reference scan that interference and jamming strobes throw at `pos`
 *, from the same rates `stepRadar` draws them with: each strobe spreads its plots over
 * one beam width and evenly in range out to RANGE, so the density falls as 1/r. The receiver knows
 * where its strobes are; the tracker weighs a plot there against them before it gives the plot
 * to a contact.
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
  /** The receiver's share of clean detail, independent of the echo's brightness. */
  profileQuality?: number;
  /** Weaker sources merged into this echo's cell, each with its own mean SNR. */
  merged?: { id: number; snr: number }[];
  /** A DRFM false target's echo. */
  drfm?: true;
}

/** The search radar's look: its frame and its range, beam and Doppler cell. */
export function searchCell(radar: RadarState): SensorCell {
  return { Revisit_s: radarFrame(radar), Range_km: radar.spec.rangeResolution_km, Bearing_rad: radar.spec.beamWidth_deg * DEG,
    Radial_kms: searchVelocityResolution(radar.spec) };
}

/**
 * The LOCK dwell's look: its interval and the fire-control set's own range, beam and Doppler cell.
 * The Doppler cell is the dwell's coherent resolution, λ/(2·dwell), far finer than the LOCK's
 * per-pulse velocity gate (`lockVelocityGate`). The CMS can separate two returns while
 * the cloud holds the lock. Identifying either return takes further observations.
 */
export function lockCell(radar: RadarState): SensorCell {
  const fireControl = radar.spec.fireControl;
  return { Revisit_s: lockInterval(radar), Range_km: fireControl.rangeResolution_km, Bearing_rad: fireControl.beamWidth_deg * DEG,
    Radial_kms: fireControlVelocityResolution(radar.spec) };
}

/**
 * Unresolved targets: echoes closer than the set's range resolution, beam width and
 * velocity resolution all at once fall in one cell and make one echo. Strongest first, each
 * echo joins the first cell whose leading echo it cannot be told from.
 */
function resolve(spec: RadarBlueprint, echoes: Echo[]): Echo[] {
  if (echoes.length < 2) return echoes;
  echoes.sort((a, b) => b.snr - a.snr);
  const beam = spec.beamWidth_deg * DEG;
  const doppler = searchVelocityResolution(spec);
  const cells: { lead: Echo; snr: number; range: number; bearing: number; radial: number; merged: { id: number; snr: number }[] }[] = [];
  for (const echo of echoes) {
    const cell = cells.find(({ lead }) => Math.abs(echo.range - lead.range) <= spec.rangeResolution_km
      && Math.abs(wrapAngle(echo.bearing - lead.bearing)) <= beam && Math.abs(echo.radial - lead.radial) <= doppler);
    if (!cell) {
      cells.push({ lead: echo, snr: echo.snr, range: echo.range * echo.snr, bearing: 0, radial: echo.radial * echo.snr, merged: [] });
      continue;
    }
    cell.merged.push({ id: echo.id, snr: echo.snr });
    cell.snr += echo.snr;
    cell.range += echo.range * echo.snr;
    cell.bearing += wrapAngle(echo.bearing - cell.lead.bearing) * echo.snr;
    cell.radial += echo.radial * echo.snr;
  }
  return cells.map(({ lead, snr, range, bearing, radial, merged }) => ({
    id: lead.id, perRcs: lead.perRcs, profileQuality: lead.profileQuality, snr, range: range / snr, bearing: wrapAngle(lead.bearing + bearing / snr), radial: radial / snr, merged,
    ...(lead.drfm ? { drfm: true as const } : {}),
  }));
}

/** The geometry a plot's errors come from: the measuring set's cell and accuracy. */
type MeasuringSet = Pick<RadarBlueprint, 'accuracy_km' | 'rangeResolution_km' | 'bearingAccuracy_deg' | 'beamWidth_deg'>;

/**
 * A measured plot at a true range and bearing, with errors from its SNR. `set` is the measuring
 * radar: the search set by default, the fire-control set for a LOCK plot.
 */
function measure(spec: RadarBlueprint, own: Signature, objectId: number | null, range: number, bearing: number, radial: number,
  snr: number, random: () => number, perRcs: number, signal: boolean, velocityResolution_kms = searchVelocityResolution(spec),
  filter_kms: number | null = null, set: MeasuringSet = spec): RadarPlot {
  // Errors shrink with SNR (the set's resolution) down to its accuracy (timing and boresight limits).
  const timing = Math.hypot(set.accuracy_km, set.rangeResolution_km / Math.sqrt(2 * snr));
  const errBearing = bearingSigma_rad(set.beamWidth_deg * DEG, set.bearingAccuracy_deg * DEG, snr);
  // An incoherent set measures no RV (infinite resolution): its plot carries none.
  const measuresRadial = Number.isFinite(velocityResolution_kms);
  const errRadial = measuresRadial ? velocityResolution_kms / Math.sqrt(2 * snr) : 0;
  const radialError = errRadial * gaussian(random);
  // The search chirp's range–Doppler coupling: a search echo matched in the filter at `filter_kms`
  // has its compressed peak moved by the Doppler that filter did not take out. A corrected
  // extractor removes it with the RV it measured, leaving the coupling times that RV's error (and
  // reports it); an uncorrected one keeps it as an unreported bias.
  const coupling = filter_kms === null ? 0 : searchRangeDopplerCoupling(spec);
  const corrected = spec.rangeDoppler === eRangeDoppler.Corrected && measuresRadial;
  const shift = coupling * (corrected ? -radialError : radial - (filter_kms ?? 0));
  const errAlong = corrected ? Math.hypot(timing, coupling * errRadial) : timing;
  const measuredRange = range + timing * gaussian(random) + shift;
  const measuredBearing = wrapAngle(bearing + errBearing * gaussian(random));
  const pos = fromAngle(measuredBearing, measuredRange);
  // Above the threshold an exponential has no memory: the excess is exponential with the mean of
  // the echo's power, 1 + s̄ for a Swerling I echo, 1 for noise.
  const amplitude = thresholdFor(SENSOR_TUNING.radar.pfa) - (signal ? 1 + snr : 1) * Math.log(Math.max(random(), Number.MIN_VALUE));
  return {
    kind: eRangeSensor.Radar, objectId, pos: { x: own.pos.x + pos.x, y: own.pos.y + pos.y },
    ...(measuresRadial ? { radial: radial + radialError, errRadial } : {}),
    bearing: measuredBearing, range: measuredRange, errAlong, errCross: measuredRange * errBearing, snr, amplitude, perRcs,
    accuracy_km: Math.hypot(set.accuracy_km, range * set.bearingAccuracy_deg * DEG), refinement: spec.refinement,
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

/**
 * A Doppler filter against clutter: its PRF folds every radial speed into λ·PRF/2, and it
 * cancels whatever folds within `notch_kms` of the clutter's own Doppler.
 */
interface DopplerFilter { prf_Hz: number; band_GHz: number; notch_kms: number }

/** Search resolves motion within one pulse. Only field clutter also repeats at the RANGE PRF. */
function searchMti(spec: RadarBlueprint, prf_Hz: number, own: Signature, environment: Environment)
{
    const band = spec.emission.band_GHz;
    const halfShare = spec.mtiNotchShare / 2;
    const drift = halfShare * searchVelocityResolution(spec);
    const blind = halfShare * Waveform.RadialSpan_kms(prf_Hz, band);
    const rest = { x: 0, y: 0 };
    return (pos: Vec2, radial: number) =>
    {
        // Both projections use the echo's line of sight, cancelling the observer's motion.
        const field = fieldAt(environment, pos);
        const background = radialVelocity(own, { pos, vel: field?.vel ?? rest });
        return Math.abs(radial - background) < drift
            || (field !== null && Waveform.BlindSpeedGap(radial, background, prf_Hz, band) < blind);
    };
}

/** Fire control's Doppler filter at its tracking PRF: the notch is its resolution over the dwell. */
function fireControlFilter(spec: RadarBlueprint): DopplerFilter | null {
  const prf_kHz = spec.fireControl.prfSchedule_kHz[0];
  return prf_kHz === undefined ? null : { prf_Hz: prf_kHz * 1e3, band_GHz: spec.fireControl.emission.band_GHz,
    notch_kms: fireControlVelocityResolution(spec) };
}

/** Whether `filter` cancels a source at `radial` together with the field's clutter: a blind speed. */
function blindSpeed(filter: DopplerFilter, own: Signature, field: DebrisField, radial: number): boolean {
  const clutter = radialVelocity(own, { pos: field.center, vel: field.vel });
  return Waveform.BlindSpeedGap(radial, clutter, filter.prf_Hz, filter.band_GHz) < filter.notch_kms;
}

/**
 * Debris masking: a source inside a debris field is looked at against the field's clutter
 * in its resolution cell, C/N. A Doppler filter removes the clutter unless the source sits in one
 * of its blind speeds, where the clutter stays.
 */
function clutterMasking(spec: Pick<RadarBlueprint, 'rangeResolution_km' | 'beamWidth_deg'>, own: Signature, field: DebrisField, range: number, radial: number,
  filter: DopplerFilter | null, threshold: number): number {
  if (filter && !blindSpeed(filter, own, field, radial)) return 0;
  return clutterToNoise(field, range, spec.rangeResolution_km, spec.beamWidth_deg * DEG, threshold);
}

/** The fire-control set's angular acquisition cone: its pencil beam plus the track's ±2σ search. */
export function fireControlBeam(spec: RadarBlueprint, from: Vec2, aim: { pos: Vec2; uncertainty: number }): { bearing: number; halfWidth: number } {
  const offset = sub(aim.pos, from);
  return { bearing: angleOf(offset), halfWidth: spec.fireControl.beamWidth_deg * DEG / 2 + 2 * aim.uncertainty / Math.max(1, length(offset)) };
}

/** Geometry shared by the physical beam and its receiver. A repeater changes the
 * measured delay and velocity. The link budget still uses the distance to the ship. */
function lockWindow(spec: RadarBlueprint, own: Signature, aim: LockAim)
{
    return { ...fireControlBeam(spec, own.pos, aim), aim, range: length(sub(aim.pos, own.pos)),
        radius: 2 * aim.uncertainty + spec.fireControl.rangeResolution_km };
}

function strongestReturn(spec: RadarBlueprint, own: Signature, source: Signature, range: number, bearing: number,
    gate?: ReturnType<typeof lockWindow>)
{
    if (gate && Math.abs(wrapAngle(bearing - gate.bearing)) > gate.halfWidth) return null;
    const aim = gate?.aim;
    const radial = radialVelocity(own, source);
    const fc = spec.fireControl;
    const inRange = (r: number) => r >= fc.minRange_km && r <= fc.range_km && (!gate || Math.abs(r - gate.range) <= gate.radius);
    let best = inRange(range) ? { id: source.id, range, bearing, radial,
        strength: crossSection(source, own.pos) * lockVelocityGate(spec, radial, aim),
        miss: aim ? length(sub(source.pos, aim.pos)) : 0 } : null;
    for (const marker of source.drfm ?? [])
    {
        const ghost = MarkerMotion.Sample(marker, source.markerMotion, fc.rangeResolution_km);
        if (!ghost) continue;
        const image = drfmGeometry(range, bearing, ghost);
        if (!image || !inRange(image.range) || gate && Math.abs(wrapAngle(image.bearing - gate.bearing)) > gate.halfWidth) continue;
        const speed = radial + ghost.radial_kms;
        const strength = source.rcs * lockVelocityGate(spec, speed, aim);
        const at = fromAngle(image.bearing, image.range);
        const miss = aim ? Math.hypot(own.pos.x + at.x - aim.pos.x, own.pos.y + at.y - aim.pos.y) : 0;
        if (!best || strength > best.strength || strength === best.strength && miss < best.miss)
            best = { id: ghost.key, ...image, radial: speed, strength, miss };
    }
    return best;
}

/**
 * The physical source answering the LOCK's gate: the strongest return inside it. The gate is the
 * beam around our estimate of the held track, a range window of that estimate's error and the
 * velocity gate around its radial speed; within it the tracking loop follows the strongest echo.
 * A skin return's power goes as σ/R⁴ (the radar equation; the set's own factors are common to
 * every return), times the velocity gate's response. A DRFM repeater answers with its ship's full
 * cross-section at its ship's range, as the dwell measures it, and may win the gate for its ship:
 * a range gate filters returned delays, not the outgoing beam, so a repeater can answer from
 * another range. Only the physical source hears the illumination and gets an RWR warning. Equal
 * returns go to the one nearest the estimate; no eligible return means empty space.
 */
export function illuminatedObject(spec: RadarBlueprint, own: Signature, others: readonly Signature[], aim: LockAim): number | null {
  const gate = lockWindow(spec, own, aim);
  let best: number | null = null;
  let bestPower = -Infinity;
  let bestMiss = Infinity;
  for (const other of others) {
    if (other.id === own.id || other.ownerId === own.id) continue;
    const offset = sub(other.pos, own.pos);
    const range = length(offset);
    const echo = strongestReturn(spec, own, other, range, angleOf(offset), gate);
    if (!echo) continue;
    const power = echo.strength / Math.max(1, range) ** 4;
    const miss = echo.miss;
    if (power > bestPower || power === bestPower && miss < bestMiss) {
      best = other.id;
      bestPower = power;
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
  effectiveness: number, dt: number, random: () => number, log?: LookLog, ghostRandom?: () => number): RadarPlot[] {
  radar.sweep = null;
  if (!radar.on || effectiveness <= 0) return [];
  const t = SENSOR_TUNING.radar;
  const spec = radar.spec;
  const frame = radarFrame(radar);
  const swept = 2 * Math.PI * dt / frame;
  const from = radar.phase;
  // The echo's SNR per square metre of cross-section: the search link for this frame, over the
  // interference the receiver collects in that direction (1 for the noise reference).
  const link = (range: number, interference: number) => LinkMargin.Search(spec, range, frame, effectiveness, interference);
  // Inside the blind zone nothing is seen; false plots fall anywhere between it and RANGE.
  const blind = Math.min(spec.minRange_km, radar.range_km);
  const anyRange = () => blind + (radar.range_km - blind) * random();
  // Thermal noise, clutter and interference keep their rate per second: a shorter range has fewer
  // range cells per frame and more frames per minute.
  const perSecond = dt / t.scan_s;
  const threshold = thresholdFor(t.pfa);
  const jammers = others.filter((other) => other.jammer > 0);
  const plots: RadarPlot[] = [];

  // Targets: one dwell per frame each, jamming noise added to the receiver noise. Echoes in one
  // resolution cell (range, beam and Doppler: the set's own) are one echo: their power adds, and
  // the plot sits at their power-weighted centre, under the strongest one's name.
  radar.phase = wrapAngle(radar.phase + swept);
  radar.sweep = { from, swept, blind_km: blind, range_km: radar.range_km, frame_s: frame, beam: spec.beamWidth_deg * DEG };
  const echoes: Echo[] = [];
  const absorbed: { plot: RadarPlot; merged: { id: number; snr: number }[]; draw: number }[] = [];
  const bodies = largeBodies(environment);
  // The waveform: the PRF that leaves RANGE unambiguous, and the pulse it sends.
  const prf_Hz = Waveform.SearchPrf_Hz(radar.range_km);
  const duty = spec.emission.pulse_us * 1e-6 * prf_Hz;
  const mti = searchMtiOn(radar) ? searchMti(spec, prf_Hz, own, environment) : null;
  for (const target of others) {
    const dx = target.pos.x - own.pos.x;
    const dy = target.pos.y - own.pos.y;
    if (Math.abs(dx) > radar.range_km || Math.abs(dy) > radar.range_km) continue;
    const bearing = Math.atan2(dy, dx);
    if (!inArc(bearing, from, swept)) continue;
    const range = Math.hypot(dx, dy);
    if (range < blind || range > radar.range_km) continue;
    // A source behind a large body is in its radio shadow, and an echo returning while the set
    // transmits is eclipsed: no look either way.
    if (shadowed(bodies, own.pos, target.pos, target.id) || Waveform.Eclipsed(range, prf_Hz, duty)) continue;
    const radial = radialVelocity(own, target);
    const suppressed = mti?.(target.pos, radial);
    if (suppressed) log?.Miss(eObservationChannel.Search, target.id, 0, bearing);
    if (suppressed && !target.drfm) continue;
    // Surviving MTI returns are clear of field clutter. An unfiltered search pays its noise cost.
    const field = mti ? null : fieldAt(environment, target.pos);
    const noise = (1 + jammingTowards(spec, own.pos, jammers, bearing, spec.beamWidth_deg * DEG / 2))
      * (1 + (field ? clutterToNoise(field, range, spec.rangeResolution_km, spec.beamWidth_deg * DEG, threshold) : 0));
    const perRcs = link(range, noise);
    // The receiver passes the echo by its Doppler (eRadarProcessing): a filter bank straddles, a
    // wide filter cuts off; beyond the window a fast source fades out.
    if (!suppressed) echoes.push({ id: target.id, range, bearing, radial, profileQuality: effectiveness / noise,
      snr: perRcs * crossSection(target, own.pos) * searchDopplerResponse(spec, radial).gain, perRcs });
    // A timed point shares the original mark until the display can show the separation.
    if (!target.drfm) continue;
    for (const marker of target.drfm) {
      const ghost = MarkerMotion.Sample(marker, target.markerMotion, spec.rangeResolution_km);
      if (!ghost) continue;
      const echo = drfmGeometry(range, bearing, ghost);
      if (!echo || echo.range < blind || echo.range > radar.range_km) continue;
      const apparent = radial + ghost.radial_kms;
      if (mti?.(add(own.pos, fromAngle(echo.bearing, echo.range)), apparent))
      {
          log?.Miss(eObservationChannel.Search, ghost.key, 0, echo.bearing);
          continue;
      }
      echoes.push({ id: ghost.key, range: echo.range, bearing: echo.bearing, radial: apparent,
        profileQuality: effectiveness / noise,
        snr: perRcs * target.rcs * searchDopplerResponse(spec, apparent).gain, perRcs, drfm: true });
    }
  }
  for (const echo of resolve(spec, echoes)) {
    const draw = random();
    if (draw < detectionProbability(echo.snr, threshold)) {
      const plot = measure(spec, own, echo.id, echo.range, echo.bearing, echo.radial, echo.snr, random, echo.perRcs, true,
        searchVelocityResolution(spec), searchDopplerResponse(spec, echo.radial).filter_kms);
      if (echo.profileQuality !== undefined) plot.profileQuality = echo.profileQuality;
      if (echo.drfm) plot.ghost = 'drfm';
      plots.push(plot);
      if (log && echo.merged?.length) absorbed.push({ plot, merged: echo.merged, draw });
    } else {
      log?.Miss(eObservationChannel.Search, echo.id, echo.snr, echo.bearing);
      for (const member of echo.merged ?? []) log?.Miss(eObservationChannel.Search, member.id, member.snr, echo.bearing);
    }
  }

  // Thermal false alarms: N_cells·Pfa per frame.
  for (let i = poisson(t.cells * t.pfa * perSecond, random); i > 0; i--) {
    const range = anyRange();
    plots.push(falsePlot(spec, own, range, from + swept * random(), 0.5 * gaussian(random), random, link(range, 1)));
  }
  // Clutter: each debris field in view throws its plots over the frame, at the field's speed.
  // MTI cancels them all.
  for (const field of mti ? [] : environment.fields) {
    const centre = length(sub(field.center, own.pos));
    if (centre - field.radius_km > radar.range_km) continue;
    for (let i = poisson(field.clutterPerFrame * perSecond, random); i > 0; i--) {
      const r = field.radius_km * Math.sqrt(random());
      const pos = add(field.center, fromAngle(2 * Math.PI * random(), r));
      const offset = sub(pos, own.pos);
      const clutterSpeed = radialVelocity(own, { pos, vel: field.vel });
      const range = length(offset);
      const plot = falsePlot(spec, own, range, angleOf(offset), clutterSpeed + 0.03 * gaussian(random), random, link(range, 1));
      if (range > blind && range <= radar.range_km && plot.range > blind && plot.range <= radar.range_km) plots.push(plot);
    }
  }
  // Mutual interference: another radar on our channel throws 4–16 plots a frame along its bearing.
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
      plots.push(falsePlot(spec, own, range, bearing + spec.beamWidth_deg * DEG * (random() - 0.5), 1.5 * gaussian(random), random, link(range, 1)));
    }
  }
  // Jamming strobe: when the frame looks at a jammer, its noise crosses the threshold along the beam.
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
      plots.push(falsePlot(spec, own, range, bearing + spec.beamWidth_deg * DEG * (random() - 0.5), gaussian(random), random, link(range, noise)));
    }
  }
  if (log) {
    // A charted navigation aid's echo is the chart's: the CMS knows the object there, no contact.
    const charted = new Set(others.filter((other) => other.broadcastRole === eBroadcastRole.Nav).map((other) => other.id));
    for (const plot of plots) if (plot.objectId === null || !charted.has(plot.objectId)) log.Hit(plot);
    // One draw per cell. Only a member that would clear the same draw on its own can
    // support an individual history. Its contribution still belongs to the shared plot.
    for (const { plot, merged, draw } of absorbed) for (const member of merged) {
      if (draw < detectionProbability(member.snr, threshold)) log.Absorbed(plot, member.id, member.snr);
      else log.Miss(eObservationChannel.Search, member.id, member.snr, plot.bearing);
    }
    if (ghostRandom) {
      for (const ghost of ghostEchoes(radar, own, others, bodies, jammers, from, swept, blind, prf_Hz, duty, link, ghostRandom, mti)) {
        log.Follow(ghost, null, ghost.snr);
      }
    }
  }
  return plots;
}

/**
 * The search radar's false-plot laws on this pass: the sources and rates
 * `stepRadar` throws its false plots by (thermal noise, debris clutter unless MTI, interference
 * and jamming strobes), each with the gate a ghost of it would have at its representative place,
 * `falseDensity` there. A noise ghost's apparent velocity is the tracker's velocity prior; a
 * clutter ghost moves with its field. Call after `stepRadar` on the same pass.
 */
export function searchFalseLaws(radar: RadarState, own: Signature, others: readonly Signature[], environment: Environment, dt: number,
  random: () => number): FalseLaw[] {
  const sweep = radar.sweep;
  if (!sweep) return [];
  const t = SENSOR_TUNING.radar;
  const spec = radar.spec;
  const frame = radarFrame(radar);
  const perSecond = dt / t.scan_s;
  const blind = sweep.blind_km;
  const v0 = SENSOR_TUNING.tracker.initialVelocitySigma_kms;
  const prior = (r: () => number): Vec2 => ({ x: v0 * gaussian(r), y: v0 * gaussian(r) });
  // A ghost's plots carry the mean excess of noise over the threshold (1), so its evidence per hit
  // is the law's, the same in the walk that drew it and in the picture that scores it.
  const plotAt = (pos: Vec2, vel: Vec2, r: () => number): RadarPlot => {
    const offset = sub(pos, own.pos);
    const range = length(offset);
    const plot = falsePlot(spec, own, range, angleOf(offset), radialVelocity(own, { pos, vel }), r, LinkMargin.Search(spec, range, frame, 1, 1));
    return { ...plot, amplitude: thresholdFor(t.pfa) + 1 };
  };
  const along = (bearing: number, range: number): Vec2 => add(own.pos, fromAngle(bearing, range));
  const law = (plots: number, place: Vec2, draw: (r: () => number) => { pos: Vec2; vel: Vec2 }): FalseLaw => {
    const typical = plotAt(place, { x: 0, y: 0 }, random);
    // Most passes draw no candidate. Build this law's covariance stages only if one occurs.
    let gate: GhostGate | undefined;
    return {
      Plots: plots, Typical: typical,
      get Gate() {
        return gate ??= RangedGhostGate(falseDensity(radar, own, others, environment, place), typical, frame);
      },
      Draw: (r) => {
        const { pos, vel } = draw(r);
        const dx = pos.x - own.pos.x;
        const dy = pos.y - own.pos.y;
        const distance2 = dx * dx + dy * dy;
        if (distance2 <= blind * blind || distance2 > sweep.range_km * sweep.range_km) return null;
        const plot = plotAt(pos, vel, r);
        if (plot.range <= blind || plot.range > sweep.range_km) return null;
        return { Plot: plot, Vel: vel };
      },
    };
  };
  const anyRange = (r: () => number) => blind + (radar.range_km - blind) * r();
  const middle = (blind + radar.range_km) / 2;
  const laws: FalseLaw[] = [];
  laws.push(law(t.cells * t.pfa * perSecond, along(sweep.from + sweep.swept / 2, middle),
    (r) => ({ pos: along(sweep.from + sweep.swept * r(), anyRange(r)), vel: prior(r) })));
  for (const field of searchMtiOn(radar) ? [] : environment.fields) {
    // A field can straddle either edge. Its representative must lie in the visible part,
    // where the background has nonzero density. Sample the full disc and clip each draw once.
    const offset = sub(field.center, own.pos);
    const distance = length(offset);
    const near = Math.max(blind, distance - field.radius_km);
    const far = Math.min(sweep.range_km, distance + field.radius_km);
    if (near >= far) continue;
    const place = distance > blind && distance < sweep.range_km ? field.center : along(angleOf(offset), (near + far) / 2);
    laws.push(law(field.clutterPerFrame * perSecond, place, (r) => ({
      pos: add(field.center, fromAngle(2 * Math.PI * r(), field.radius_km * Math.sqrt(r()))), vel: { ...field.vel },
    })));
  }
  const beam = spec.beamWidth_deg * DEG;
  const strobe = (plots: number, bearing: number) => laws.push(law(plots, along(bearing, middle),
    (r) => ({ pos: along(bearing + beam * (r() - 0.5), anyRange(r)), vel: prior(r) })));
  const [fewest, most] = t.interferencePlots;
  for (const emitter of others) {
    if (!emitter.radar || emitter.radar.channel !== radar.channel || emitter.radar.power <= 0) continue;
    const dx = emitter.pos.x - own.pos.x;
    const dy = emitter.pos.y - own.pos.y;
    const extent = Math.max(Math.abs(dx), Math.abs(dy));
    if (extent > t.interferenceRange_km || (extent > t.interferenceRange_km / 2 && Math.hypot(dx, dy) > t.interferenceRange_km)) continue;
    strobe((fewest + most) / 2 * perSecond, Math.atan2(dy, dx));
  }
  const threshold = thresholdFor(t.pfa);
  for (const jammer of others) {
    if (jammer.jammer <= 0) continue;
    const offset = sub(jammer.pos, own.pos);
    const bearing = angleOf(offset);
    if (!inArc(bearing, sweep.from, sweep.swept)) continue;
    const noisePfa = Math.exp(-threshold / (1 + jamToNoise(spec, length(offset), jammer.jammer)));
    strobe(SENSOR_TUNING.jamming.cellsPerBeam * radar.range_km / t.maxRange_km * noisePfa, bearing);
  }
  return laws;
}

/**
 * The fire-control radar's LOCK (STT): a long dwell on the held track every lock
 * interval, from the fire-control set's own stream. It needs only the fire-control set and the
 * CMS that hands it the track (`fireControlEffectiveness`), not the search radar, and the MTI
 * notch does not filter it.
 */
/**
 * Where the LOCK dwell looks: the held track's estimate and its uncertainty, km, and its RV and that
 * RV's one-sigma error, km/s, when the track has one: the velocity gate is centred on it.
 */
export interface LockAim { pos: Vec2; uncertainty: number; radial?: number; radialSigma?: number }

/**
 * The LOCK's velocity gate: its pulses are unmodulated, so the dwell is matched to one
 * Doppler. Centred on the track's RV, the gate steps over that RV's ±2σ as the beam steps over
 * the position, the dwell's energy shared among its steps (each one half-power width either side
 * of the last). An echo off its nearest step keeps sinc²(Δf·τ): a target whose RV left the gate,
 * by a hard manoeuvre or a stale velocity, breaks the lock.
 * The gate is the tracking loop's, pulse by pulse: one step is the pulse's matched-filter width
 * (about ±400 m/s for 4–8 µs), so it rejects no chaff cloud dropped at the eject speed. A cloud
 * stronger than the ship inside the range gate captures the LOCK and its semi-active rounds until
 * it leaves the range gate. This is intended: the CMS resolves the same dwell coherently
 * (`lockCell`, cm/s), so the picture shows the cloud parting from the ship while the LOCK follows
 * it, and command-guided rounds, steered on the CMS track, are not seduced through the LOCK.
 */
function lockVelocityGate(spec: RadarBlueprint, radial: number, aim?: LockAim): number {
  if (aim?.radial === undefined) return 1;
  const pulse_s = spec.fireControl.emission.pulse_us * 1e-6;
  const band = spec.fireControl.emission.band_GHz;
  const offset = Waveform.DopplerShift_Hz(radial - aim.radial, band);
  const step = 2 * Waveform.PulseHalfPower_Hz(pulse_s);
  const outer = Math.floor(Waveform.DopplerShift_Hz(2 * (aim.radialSigma ?? 0), band) / step);
  const index = Math.max(-outer, Math.min(outer, Math.round(offset / step)));
  return Waveform.PulseMismatch(offset - index * step, pulse_s) / (2 * outer + 1);
}

export function stepLockDwell(radar: RadarState, own: Signature, others: readonly Signature[], dt: number, random: () => number,
  lockKey: number | null, lockAim?: LockAim, fireControlEffectiveness = 1, log?: LookLog,
  environment?: Environment, bodies: readonly SpaceObject[] = []): RadarPlot[] {
  const spec = radar.spec;
  const threshold = thresholdFor(SENSOR_TUNING.radar.pfa);
  const jammers = others.filter((other) => other.jammer > 0);
  // The dwell is the fire-control set's own: its transmitter, its antenna's gain and its dwell time
  // (the track radar equation); it warns the target (RWR).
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
      const beam = spec.fireControl.beamWidth_deg * DEG;
      const gate = lockAim && lockWindow(spec, own, lockAim);
      const positions = gate ? Math.max(1, 2 * gate.halfWidth / beam - 1) : 1;
      const fireControl = { ...spec.fireControl, band_GHz: spec.fireControl.emission.band_GHz };
      // Its own beam, cell and receiver set the collected jammer noise and clutter.
      // Fire control's Doppler filter rejects clutter outside the notch, as MTI does.
      const field = environment && environment.fields.length > 0 ? fieldAt(environment, target.pos) : null;
      const masking = field ? clutterMasking(spec.fireControl, own, field, range, radialVelocity(own, target), fireControlFilter(spec), threshold) : 0;
      const detail: LinkTerms = { Equipment: 0, Signature: 0, Damage: 0, Interference: 0 };
      const perRcs = LinkMargin.Track(fireControl, range, fireControlEffectiveness,
        jammingTowards(fireControl, own.pos, jammers, bearing, beam / 2), masking, positions, detail);
      const echo = shadowed(bodies, own.pos, target.pos, target.id) ? null
        : strongestReturn(spec, own, target, range, bearing, gate);
      const snr = echo && !fireControlEclipsed(spec, echo.range) ? perRcs * echo.strength : 0;
      if (echo && snr > 0 && random() < detectionProbability(snr, threshold)) {
        const plot: RadarPlot = { ...measure(spec, own, echo.id, echo.range, echo.bearing, echo.radial, snr, random, perRcs, true,
          fireControlVelocityResolution(spec), null, spec.fireControl), lock: true, profileQuality: detail.Damage / detail.Interference };
        if (echo.id !== target.id) plot.ghost = 'drfm';
        plot.radial = fireControlRadial(spec, plot.radial!, echo.radial, lockAim);
        log?.Hit(plot);
        return [plot];
      }
      log?.Miss(eObservationChannel.FireControl, echo?.id ?? target.id, snr, echo?.bearing ?? bearing);
    }
  }
  return [];
}
