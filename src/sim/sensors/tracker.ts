// Tracker (docs/sensors/sensor-model.md §7): plots become tracks with a life cycle, a constant-
// velocity α-β filter for tracks with range, and sources R (radar), P (passive radar), E (ESM)
// and I (infrared). A plot of a real object, or of a DRFM false target, is tied to its track by a
// hidden key (§7.1). Noise, clutter and interference plots have none: each joins a false track
// inside its gate or starts a tentative one, so a dense clutter field can grow false tracks.
// Every time is in game seconds.
import { add, fromAngle, length, scale, sub, wrapAngle, type Vec2 } from '../vec';
import type { IffReply, Rank, Side } from '../ship/registry';
import type { BearingPlot, EmitterKind } from './passive';
import type { RadarPlot } from './radar';
import type { Signature } from './signature';
import { SENSOR_TUNING } from './tuning';

export type TrackStatus = 'tentative' | 'confirmed' | 'coasting' | 'lost';
/** Battle damage assessment: struck, missing in action (silent and cold since), killed in action (seen to blow). */
export type Assessment = 'HIT' | 'MIA' | 'KIA';
export type TrackSource = 'R' | 'P' | 'E' | 'I';

export interface Track {
  /** Track number shown to the player. */
  number: number;
  /** Hidden association key: an object or DRFM id, or a negative key for a noise track. */
  key: number;
  status: TrackStatus;
  sources: TrackSource[];
  /** Game time of the last plot from each source: the view lists only the sources heard recently. */
  sourceSeen: Partial<Record<TrackSource, number>>;
  /** Filtered position and velocity; null for a bearing-only (ESM or IR) track. */
  pos: Vec2 | null;
  vel: Vec2;
  /** Latest measured radial velocity in km/s. Positive means opening. */
  radial: number;
  /** One-sigma position errors along and across the last line of sight, km (bearing-only: radians across). */
  errAlong: number;
  errCross: number;
  /** Last line of sight from the observer, radians. */
  bearing: number;
  /** Where the observer was for the last bearing. */
  origin: Vec2;
  /** ESM: what it hears. */
  emitter?: EmitterKind;
  broadcastRole?: Signature['broadcastRole'];
  /** Times of the plots in the confirmation windows. */
  rangePlots: number[];
  bearingPlots: number[];
  lastRange: number;
  lastBearing: number;
  lastUpdate: number;
  /** The contact's IFF reply; null when it stays silent; undefined before interrogation. */
  iff?: IffReply | null;
  /** Last signed reply during this track's lifetime. */
  lastIff?: IffReply;
  /**
   * Battle damage assessment, from what this ship observed (sensor-model §7.5): HIT, one of our
   * rounds struck it; MIA, since then no drive plume and no transmission for a while; KIA, our IRST
   * saw its reactor go up. Unset: no evidence.
   */
  assessment?: Assessment;
  /** When our round struck it, s (for MIA). */
  hitAt?: number;
  /** When it was judged MIA, s: a plume or a transmission heard after that brings it back to HIT. */
  miaAt?: number;
  /** Radar looks at its echo so far, each worth min(1, SNR / lookSnr) (identification, 7.6). */
  looks?: number;
  /** The rank its echo gives, before its class or name. */
  rankGuess?: Rank;
  /** Its class: from the echo, or the likely class from its search radar's pulse pattern (ESM). */
  classGuess?: string;
  /** When ESM first heard it, s (for `classGuess`). */
  esmSince?: number;
  /** Its navy, known with its class (each navy builds its own hulls and radar sets). */
  idSide?: Side;
  /** Its name came from its echo, not from an IFF reply (`lastIff` then holds the identity). */
  recognised?: boolean;
  /** Public faction declaration received alongside an independent observation of this contact. */
  declaredSide?: Side;
  /** Range plots so far: the velocity vector is shown once the track has matured. */
  updates: number;
  /**
   * The filter's covariance per axis (§7.2), km² · km²/s · km²/s², at `lastRange`: the same
   * for x and y (isotropic plot errors). It shrinks with each ranged plot and grows between them.
   */
  cov: { pp: number; pv: number; vv: number };
  /**
   * The estimate's systematic offset (§7.2.1): position and velocity, their one-sigma sizes, and
   * the time they were last shrunk. Absent for noise tracks.
   */
  bias?: { x: number; y: number; vx: number; vy: number; sigma: number; sigmaV: number; at: number; floor: number };
  /** Where the symbol is shown (§4.1): equal to the estimate, or gliding toward it on passive-only plots. */
  shown?: { pos: Vec2; at: number };
  /** When the track was lost, s. */
  lostAt?: number;
}


export class Tracker {
  private trackList: Track[] = [];
  private firstFree = 1;
  /** Numbers not to give a new track: those our rounds in flight still follow (encounter.ts). */
  reserved: ReadonlySet<number> = new Set();
  nextFalseKey = -1;
  /** Game time of the last ageing pass, s. */
  lastAged = -Infinity;
  /** The live (not lost) track of each hidden key: a plot finds its track without a search. */
  readonly byKey = new Map<number, Track>();
  readonly byNumber = new Map<number, Track>();

  get tracks(): readonly Track[] {
    return this.trackList;
  }

  set tracks(tracks: readonly Track[]) {
    this.trackList = [];
    this.firstFree = 1;
    this.byKey.clear();
    this.byNumber.clear();
    for (const track of tracks) this.addTrack(track);
  }

  /** Lost tracks keep their number while displayed; in-flight rounds can reserve a freed number. */
  nextFreeNumber(): number {
    let number = this.firstFree;
    while (this.byNumber.has(number) || this.reserved.has(number)) number++;
    return number;
  }

  addTrack(track: Track): void {
    this.trackList.push(track);
    this.byNumber.set(track.number, track);
    if (track.status !== 'lost') this.byKey.set(track.key, track);
    while (this.byNumber.has(this.firstFree)) this.firstFree++;
  }

  retainTracks(keep: (track: Track) => boolean): void {
    let length = 0;
    for (const track of this.trackList) {
      const retained = keep(track);
      if ((!retained || track.status === 'lost') && this.byKey.get(track.key) === track) this.byKey.delete(track.key);
      if (retained) {
        this.trackList[length++] = track;
      } else {
        this.byNumber.delete(track.number);
        this.firstFree = Math.min(this.firstFree, track.number);
      }
    }
    this.trackList.length = length;
  }
}

export function createTracker(): Tracker {
  return new Tracker();
}

function newTrack(tracker: Tracker, key: number, time: number, origin: Vec2): Track {
  const track: Track = {
    number: tracker.nextFreeNumber(), key, status: 'tentative', sources: [], sourceSeen: {}, pos: null, vel: { x: 0, y: 0 }, radial: 0,
    errAlong: 0, errCross: 0, bearing: 0, origin: { ...origin }, rangePlots: [], bearingPlots: [],
    lastRange: -Infinity, lastBearing: -Infinity, lastUpdate: time, updates: 0, cov: { pp: 0, pv: 0, vv: 0 },
  };
  tracker.addTrack(track);
  return track;
}

function addSource(track: Track, source: TrackSource, time: number): void {
  if (!track.sources.includes(source)) track.sources.push(source);
  track.sourceSeen[source] = time;
}

/**
 * Move the shown symbol (§4.1). It glides toward the estimate along the track's velocity, closing
 * the gap with a time constant: `radarSmoothing_s` while our radar ranges it (no jump at each
 * frame's correction), `displaySmoothing_s` on passive plots alone (sparser, so slower).
 */
function updateShown(track: Track, time: number, prev: number, radarKeep: number, passiveKeep: number): void {
  if (track.pos === null) {
    track.shown = undefined;
    return;
  }
  const { shown, bias, pos, vel, lastRange } = track;
  const until = track.status === 'lost' ? track.lostAt ?? time : time;
  const vx = bias ? vel.x + bias.vx : vel.x;
  const vy = bias ? vel.y + bias.vy : vel.y;
  const x = (bias ? pos.x + bias.x : pos.x) + vx * (until - lastRange);
  const y = (bias ? pos.y + bias.y : pos.y) + vy * (until - lastRange);
  if (!shown || track.status === 'lost') {
    track.shown = { pos: { x, y }, at: time };
    return;
  }
  const ownRadar = time - (track.sourceSeen.R ?? -Infinity) <= SENSOR_TUNING.tracker.sourceRecent_s.R;
  const dt = Math.max(0, time - shown.at);
  const keep = shown.at === prev
    ? (ownRadar ? radarKeep : passiveKeep)
    : Math.exp(-dt / (ownRadar ? SENSOR_TUNING.tracker.radarSmoothing_s : SENSOR_TUNING.passive.displaySmoothing_s));
  shown.pos.x = x + (shown.pos.x + vx * dt - x) * keep;
  shown.pos.y = y + (shown.pos.y + vy * dt - y) * keep;
  shown.at = time;
}

/** The symbol's position now (§4.1): the smoothed one carried forward along the velocity. */
export function shownPosition(track: Track, time: number): Vec2 | null {
  const estimate = trackPosition(track, time);
  if (estimate === null || !track.shown) return estimate;
  return add(track.shown.pos, scale(trackVelocity(track), Math.max(0, time - track.shown.at)));
}

/**
 * Plot times for confirmation keep only the latest few: confirmation needs at most
 * `clutterConfirmPlots` of them, and a short radar frame would otherwise grow these lists (and
 * the ageing pass that filters them) with every plot.
 */
const PLOT_MEMORY = 2 * SENSOR_TUNING.tracker.clutterConfirmPlots;
function remember(times: number[], time: number): void {
  times.push(time);
  if (times.length > PLOT_MEMORY) times.splice(0, times.length - PLOT_MEMORY);
}

function expirePlots(times: number[], time: number, window: number): void {
  let expired = 0;
  while (expired < times.length && time - times[expired] > window) expired++;
  if (expired > 0) times.splice(0, expired);
}

export type TrackMode = 'ACQ' | 'TRK' | 'PSV' | 'DR' | 'DATUM' | 'BRG' | 'TEN' | 'LOST';

/**
 * What holds a contact now (§7.1). A range sensor fed it within the coasting time: ACQ while its
 * error still converges, TRK once the part still to refine is smaller than what can never be
 * refined (the offset within twice the sensor's accuracy). Bearings only: PSV. Nothing: DR, a
 * virtual target; and once its uncertainty passes its distance from us (`own`) we no longer know
 * even its direction: DATUM, the place of last contact and how far the contact could be from it.
 */
export function trackMode(track: Track, time: number, own?: Vec2): TrackMode {
  const t = SENSOR_TUNING.tracker;
  if (track.status === 'lost') return 'LOST';
  if (track.status === 'tentative') return 'TEN';
  if (track.pos === null) return 'BRG';
  if (time - track.lastRange <= t.coast_s) return track.bias && track.bias.sigma > 2 * track.bias.floor ? 'ACQ' : 'TRK';
  if (time - track.lastUpdate <= t.coast_s) return 'PSV';
  const estimate = trackPosition(track, time)!;
  if (own && trackUncertainty(track, time) > Math.hypot(estimate.x - own.x, estimate.y - own.y)) return 'DATUM';
  return 'DR';
}

/**
 * A DATUM (§7.1): where the contact was at its last range, and the radius it could have reached
 * since (the furthest-on circle): how far the dead reckoning has carried it plus its uncertainty.
 */
export function trackDatum(track: Track, time: number): { pos: Vec2; radius: number } {
  const at = trackPosition(track, track.lastRange)!;
  const now = trackPosition(track, time)!;
  return { pos: at, radius: Math.hypot(now.x - at.x, now.y - at.y) + trackUncertainty(track, time) };
}

/** The sources that fed this track recently, in the order they first did. */
export function recentSources(track: Track, time: number): TrackSource[] {
  return track.sources.filter((source) => sourceRecent(track, source, time));
}

function sourceRecent(track: Track, source: TrackSource, time: number): boolean {
  // A source with no recorded time (a hand-built track) counts as recent.
  return time - (track.sourceSeen[source] ?? time) <= SENSOR_TUNING.tracker.sourceRecent_s[source];
}

export function hasRecentSource(track: Track, source: TrackSource, time: number): boolean {
  return track.sources.includes(source) && sourceRecent(track, source, time);
}

/**
 * The track's position now. Between plots the tracker predicts it with the filtered velocity
 * (track-while-scan); a lost track stays where it was last predicted.
 */
export function trackPosition(track: Track, time: number): Vec2 | null {
  if (track.pos === null) return null;
  let until = time;
  if (track.status === 'lost' && track.lostAt !== undefined) until = track.lostAt;
  const vel = trackVelocity(track);
  const at = track.bias ? { x: track.pos.x + track.bias.x, y: track.pos.y + track.bias.y } : track.pos;
  return add(at, scale(vel, until - track.lastRange));
}

/** The track's velocity as the ship believes it: the filter's estimate plus its offset (§7.2.1). */
export function trackVelocity(track: Track): Vec2 {
  if (!track.bias) return track.vel;
  return { x: track.vel.x + track.bias.vx, y: track.vel.y + track.bias.vy };
}

/** Two standard normal deviates from a track's identity: the offset's direction, without randomness in the sim. */
function hashedNormals(key: number, number: number): [number, number] {
  let h = Math.imul(key ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(number, 0xc2b2ae35);
  const next = () => {
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
    h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
    return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
  };
  const u = Math.max(1e-9, next());
  const v = next();
  const r = Math.sqrt(-2 * Math.log(u));
  return [r * Math.cos(2 * Math.PI * v), r * Math.sin(2 * Math.PI * v)];
}

/** Start or shrink the estimate's offset for this plot (§7.2.1). */
function refineBias(track: Track, plot: RadarPlot, time: number): void {
  if (track.key < 0) return;
  const t = SENSOR_TUNING.tracker;
  if (!track.bias) {
    const sigma = Math.max(t.bias_km, t.bias_rel * plot.range);
    const [a, b] = hashedNormals(track.key, track.number);
    const [c, d] = hashedNormals(track.number, track.key);
    track.bias = {
      x: a * sigma / Math.SQRT2, y: b * sigma / Math.SQRT2, vx: c * t.biasVelocity_kms / Math.SQRT2, vy: d * t.biasVelocity_kms / Math.SQRT2,
      sigma, sigmaV: t.biasVelocity_kms, at: time, floor: plot.accuracy_km,
    };
    return;
  }
  const weight = plot.snr / (plot.snr + t.biasSnrHalf);
  const gap = Math.min(t.biasGapCap_s, Math.max(0, time - track.bias.at));
  const keep = Math.exp(-weight * plot.refinement * Math.sqrt(gap / t.biasLook_s));
  const bias = track.bias;
  // The offset shrinks toward the plot's accuracy, never below it: a coarse plot cannot spoil a
  // track a better sensor has refined, and no sensor refines past its own accuracy.
  const sigma = bias.sigma > plot.accuracy_km ? plot.accuracy_km + (bias.sigma - plot.accuracy_km) * keep : bias.sigma;
  const shrink = bias.sigma > 0 ? sigma / bias.sigma : 1;
  track.bias = {
    x: bias.x * shrink, y: bias.y * shrink, vx: bias.vx * keep, vy: bias.vy * keep,
    sigma, sigmaV: bias.sigmaV * keep, at: time, floor: Math.min(bias.floor, plot.accuracy_km),
  };
}

/** The covariance predicted `dt` seconds ahead: constant velocity plus white acceleration σ_a. */
function predictCovariance(cov: Track['cov'], dt: number): Track['cov'] {
  const t = SENSOR_TUNING.tracker;
  const q = t.manoeuvreSigma_kms2 ** 2;
  // White acceleration grows the error as t²; but an unseen ship cannot gain more than
  // `unseenSpeedChange_kms`, so past that the error grows only linearly with time.
  const sigmaV = Math.sqrt(cov.vv) + t.unseenSpeedChange_kms;
  const vv = Math.min(cov.vv + q * dt * dt, sigmaV ** 2);
  const pp = Math.min(cov.pp + 2 * cov.pv * dt + cov.vv * dt * dt + q * dt ** 4 / 4, (Math.sqrt(cov.pp) + sigmaV * dt) ** 2);
  const pv = Math.min(cov.pv + cov.vv * dt + q * dt ** 3 / 2, Math.sqrt(pp * vv));
  return { pp, pv, vv };
}

/**
 * One-sigma position uncertainty now, km (both axes): the filter's covariance at the last ranged
 * plot, predicted to now. It shrinks as plots accumulate and grows while the track coasts.
 */
export function trackUncertainty(track: Track, time: number): number {
  const age = Math.max(0, time - track.lastRange);
  const filter = 2 * predictCovariance(track.cov, age).pp;
  const bias = track.bias ? track.bias.sigma ** 2 + (track.bias.sigmaV * age) ** 2 : 0;
  return Math.sqrt(filter + bias);
}

/**
 * A ranged plot updates the track with a constant-velocity Kalman filter per axis (§7.2). The first
 * plot fixes the position and the radial velocity; the cross-range velocity is unknown. Each later
 * plot is weighed against the prediction by their variances, so the estimate sharpens from plot to
 * plot (a long track knows its target well), and a sharp plot after a coarse one corrects position
 * rather than inventing speed.
 */
function applyRange(track: Track, plot: RadarPlot, time: number, origin: Vec2, ownVel: Vec2): void {
  const variance = (plot.errAlong ** 2 + plot.errCross ** 2) / 2;
  let posterior: number;
  if (track.pos === null) {
    track.pos = { ...plot.pos };
    // The plot measures the radial velocity relative to us; the track lives in the world frame,
    // so our own radial speed is added back.
    const lineOfSight = fromAngle(plot.bearing);
    track.vel = scale(lineOfSight, plot.radial + ownVel.x * lineOfSight.x + ownVel.y * lineOfSight.y);
    const sigmaV = SENSOR_TUNING.tracker.initialVelocitySigma_kms;
    track.cov = { pp: variance, pv: 0, vv: sigmaV * sigmaV };
    posterior = variance;
  } else {
    const dt = Math.max(0, time - track.lastRange);
    const predicted = add(track.pos, scale(track.vel, dt));
    const prior = predictCovariance(track.cov, dt);
    const innovation = prior.pp + variance;
    const kp = prior.pp / innovation;
    const kv = prior.pv / innovation;
    const residual = sub(plot.pos, predicted);
    track.pos = add(predicted, scale(residual, kp));
    track.vel = add(track.vel, scale(residual, kv));
    track.cov = { pp: (1 - kp) * prior.pp, pv: (1 - kp) * prior.pv, vv: prior.vv - kv * prior.pv };
    posterior = track.cov.pp;
  }
  refineBias(track, plot, time);
  track.radial = plot.radial;
  // The displayed error ellipse keeps the plot's shape, shrunk to the filter's position error.
  // (The offset is added on display through the uncertainty, §7.2.1.)
  const shrink = variance > 0 ? Math.sqrt(posterior / variance) : 1;
  track.errAlong = plot.errAlong * shrink;
  track.errCross = plot.errCross * shrink;
  track.bearing = plot.bearing;
  track.origin = { ...origin };
  track.lastRange = time;
  track.lastUpdate = time;
  remember(track.rangePlots, time);
  track.updates++;
  // Our own radar's echo is a look at the hull; a passive (PCL) plot resolves too little of it.
  if (plot.kind === 'radar') track.looks = (track.looks ?? 0) + Math.min(1, plot.snr / SENSOR_TUNING.radar.identify.lookSnr);
  addSource(track, plot.kind === 'radar' ? 'R' : 'P', time);
}

/**
 * A bearing-only track smooths its bearing with gain α = 1 − exp(−Δt/τ): over time τ whatever
 * the update rate, so it turns smoothly at any time warp. In steady state an α filter passes
 * α/(2 − α) of the measurement variance.
 */
function applyBearing(track: Track, plot: BearingPlot, time: number): void {
  if (track.pos !== null && positionMeaningless(track, plot.origin, time)) dropPosition(track);
  if (track.pos !== null) correctAcross(track, plot, time);
  if (track.pos === null) {
    if (track.bearingPlots.length === 0) {
      track.bearing = plot.bearing;
      track.errCross = plot.err;
    } else {
      const tau = plot.kind === 'esm' ? SENSOR_TUNING.esm.smoothing_s : SENSOR_TUNING.ir.smoothing_s;
      const gain = 1 - Math.exp(-(time - track.lastBearing) / tau);
      track.bearing = wrapAngle(track.bearing + gain * wrapAngle(plot.bearing - track.bearing));
      track.errCross = plot.err * Math.sqrt(gain / (2 - gain));
    }
    track.origin = { ...plot.origin };
    if (plot.kind === 'esm') track.radial = plot.radial;
  }
  if (plot.kind === 'esm' && plot.emitter !== 'plume') track.emitter = plot.emitter;
  if (plot.broadcastRole) track.broadcastRole = plot.broadcastRole;
  track.lastBearing = time;
  remember(track.bearingPlots, time);
  track.lastUpdate = time;
  addSource(track, plot.kind === 'esm' ? 'E' : 'I', time);
}

/**
 * A remembered position whose uncertainty passes its distance from the observer includes the
 * observer itself: it says nothing about where the contact is, not even its direction (§7.1).
 */
function positionMeaningless(track: Track, observer: Vec2, time: number): boolean {
  const estimate = trackPosition(track, time)!;
  return trackUncertainty(track, time) > Math.hypot(estimate.x - observer.x, estimate.y - observer.y);
}

/**
 * A PSV track whose position became meaningless keeps only what is still real: its bearing. It
 * turns into a bearing-only track, initialised by the bearing that arrives now.
 */
function dropPosition(track: Track): void {
  track.pos = null;
  track.vel = { x: 0, y: 0 };
  track.cov = { pp: 0, pv: 0, vv: 0 };
  track.bias = undefined;
  track.shown = undefined;
  track.bearingPlots = [];
}

/**
 * A bearing on a track that has a position (PSV, §7.2): it says nothing about range, but it pulls
 * the estimate across the line of sight toward the bearing. The pull is the Kalman gain of the
 * track's predicted variance against the bearing's (its error times the range), but no faster
 * than the same smoothing a bearing-only track uses (τ: ESM 180 s, IR 300 s), so single noisy
 * bearings do not shake it. Only the position moves: a bearing carries no speed, so the velocity
 * stays the last ranged one, and the covariance stays as it was (the range error keeps growing).
 */
function correctAcross(track: Track, plot: BearingPlot, time: number): void {
  const estimate = trackPosition(track, time)!;
  const line = sub(estimate, plot.origin);
  const range = length(line);
  if (range === 0) return;
  const predictedBearing = Math.atan2(line.y, line.x);
  const across = range * wrapAngle(plot.bearing - predictedBearing);
  const normal = { x: -Math.sin(predictedBearing), y: Math.cos(predictedBearing) };
  const prior = predictCovariance(track.cov, Math.max(0, time - track.lastRange));
  const offset = track.bias ? track.bias.sigma ** 2 / 2 : 0;
  const kalman = (prior.pp + offset) / (prior.pp + offset + (range * plot.err) ** 2);
  const tau = plot.kind === 'esm' ? SENSOR_TUNING.esm.smoothing_s : SENSOR_TUNING.ir.smoothing_s;
  const smoothing = 1 - Math.exp(-Math.max(0, time - track.lastBearing) / tau);
  track.pos = add(track.pos!, scale(normal, Math.min(kalman, smoothing) * across));
}

/** A noise track for a plot with no object: the nearest false track inside its gate, or a new one. */
function falseTrackFor(tracker: Tracker, plot: RadarPlot, time: number, origin: Vec2): Track {
  let best: Track | undefined;
  let bestDistance = Infinity;
  for (const track of tracker.tracks) {
    if (track.key >= 0 || track.status === 'lost' || track.pos === null) continue;
    const elapsed = time - track.lastRange;
    if (elapsed <= 0) continue;
    const dx = plot.pos.x - track.pos.x;
    const dy = plot.pos.y - track.pos.y;
    const maxSpeed = SENSOR_TUNING.tracker.maxSpeed_kms;
    if (Math.max(Math.abs(dx), Math.abs(dy)) / elapsed > maxSpeed) continue;
    const predicted = trackPosition(track, time)!;
    const distance = Math.hypot(plot.pos.x - predicted.x, plot.pos.y - predicted.y);
    if (distance >= bestDistance) continue;
    const gate = SENSOR_TUNING.tracker.gateSigma * Math.hypot(plot.errAlong, plot.errCross, track.errAlong, track.errCross);
    if (distance <= gate && Math.hypot(dx, dy) / elapsed <= maxSpeed) {
      best = track;
      bestDistance = distance;
    }
  }
  return best ?? newTrack(tracker, tracker.nextFalseKey--, time, origin);
}

/** The live track of a hidden key, if any. */
function liveTrack(tracker: Tracker, key: number): Track | undefined {
  const track = tracker.byKey.get(key);
  if (track && track.status !== 'lost') return track;
  return undefined;
}

/**
 * Feed this tick's plots, then age the tracks. Ageing walks every track, so it runs only when plots
 * arrived or a game second has passed: statuses change on scales of frames (60 s) and coasting
 * (180 s), and a second of delay is invisible at any warp. Returns whether it aged the tracks.
 */
export function updateTracker(tracker: Tracker, rangePlots: readonly RadarPlot[], bearingPlots: readonly BearingPlot[],
  time: number, origin: Vec2, inClutter: (pos: Vec2) => boolean = () => false, ownVel: Vec2 = { x: 0, y: 0 }): boolean {
  for (const plot of rangePlots) {
    let track: Track;
    if (plot.objectId !== null) {
      track = liveTrack(tracker, plot.objectId) ?? newTrack(tracker, plot.objectId, time, origin);
    } else {
      track = falseTrackFor(tracker, plot, time, origin);
    }
    applyRange(track, plot, time, origin, ownVel);
  }
  for (const plot of bearingPlots) {
    const track = liveTrack(tracker, plot.objectId) ?? newTrack(tracker, plot.objectId, time, plot.origin);
    applyBearing(track, plot, time);
  }
  if (rangePlots.length === 0 && bearingPlots.length === 0 && time - tracker.lastAged < 1) return false;
  const prev = tracker.lastAged;
  tracker.lastAged = time;
  const t = SENSOR_TUNING.tracker;
  const rangeWindow = t.confirmFrames * SENSOR_TUNING.radar.scan_s;
  const bearingWindow = t.confirmFrames * SENSOR_TUNING.ir.update_s;
  const dt = Math.max(0, time - prev);
  const radarKeep = Math.exp(-dt / t.radarSmoothing_s);
  const passiveKeep = Math.exp(-dt / SENSOR_TUNING.passive.displaySmoothing_s);
  tracker.retainTracks((track) => {
    const age = time - track.lastUpdate;
    if (track.status === 'lost' && time - (track.lostAt ?? time) > t.lostShown_s) return false;
    if (track.status !== 'lost') {
      expirePlots(track.rangePlots, time, rangeWindow);
      expirePlots(track.bearingPlots, time, bearingWindow);
      const ranges = track.rangePlots.length;
      const established = track.status !== 'tentative' || track.bearingPlots.length >= t.confirmPlots
        || ranges >= t.clutterConfirmPlots
        || (ranges >= t.confirmPlots && (track.pos === null || !inClutter(track.pos)));
      // A ranged contact coasts from its last fix and stays in memory longer than a bearing-only
      // contact. Fresh bearings alone can keep a previously ranged contact confirmed (PSV).
      if (established) {
        const lost = track.pos === null ? age > t.bearingLost_s : age > t.lost_s;
        if (lost) {
          track.lostAt = time;
          track.status = 'lost';
        } else {
          track.status = age > t.coast_s ? 'coasting' : 'confirmed';
        }
      } else if (age > t.tentative_s) return false;
    }
    updateShown(track, time, prev, radarKeep, passiveKeep);
    return true;
  });
  return true;
}
