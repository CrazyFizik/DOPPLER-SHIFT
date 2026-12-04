// Tracker (docs/sensors/sensor-model.md §7): plots become tracks with a life cycle, a constant-
// velocity Kalman filter for tracks with range, and sources R (radar), P (passive radar), E (ESM)
// and I (infrared). Every ranged plot is treated alike, whatever made it (a ship, a rock, a DRFM
// false target, noise or clutter): it joins the track whose range and Doppler gates it falls in
// (global nearest neighbour), or starts a new tentative one. A track's score, the log-likelihood
// ratio of "a target" against "false alarms" (§7.1), decides when it is confirmed; thermal noise
// and the charted debris fields give the false-alarm density. Every time is in game seconds.
import { add, fromAngle, length, scale, sub, wrapAngle, type Vec2 } from '../vec';
import type { IffReply, Rank, Side, StandardIdentity } from '../ship/registry';
import type { BearingPlot } from './passive';
import type { Category } from './classifier';
import { inArc, type RadarPlot } from './radar';
import { detectionProbability, thresholdFor, type Signature, type SpectralClass } from './signature';
import { foldParams, isBurst, paramDistance, type EmitterEstimate, type EmitterKind } from './emission';
import { SENSOR_TUNING } from './tuning';

export type TrackStatus = 'tentative' | 'confirmed' | 'coasting' | 'lost';
/** Battle damage assessment: struck, missing in action (silent and cold since), killed in action (seen to blow). */
export type Assessment = 'HIT' | 'MIA' | 'KIA';
export type TrackSource = 'R' | 'P' | 'E' | 'I';

export interface Track {
  /** Track number shown to the player. */
  number: number;
  /**
   * Truth tag: the object (or DRFM false target) behind the last ranged plot it took, or a
   * negative key while only noise fed it. The simulation never reads it (§5.1): only tests, the
   * sector's referee and the dev TRUTH overlay do.
   */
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
  /** ESM: what it hears, the main emitter (a burst only when nothing else is heard). */
  emitter?: EmitterKind;
  /** ESM: what the CMS has measured of each emitter heard on this track, one per kind (§5.2.1). */
  emitters?: EmitterEstimate[];
  /**
   * IRST (§5.2): the received intensity, smoothed (1: a full Kestrel plume at the reference range);
   * the radiant intensity once the track has a range (1: a full Kestrel plume); and the spectral
   * classes read on bright looks, counted.
   */
  irReceived?: number;
  irRadiant?: number;
  /** When IRST last read a drive's spectrum on it (a burn, not its radiators), s: BDA's "cold since". */
  plumeAt?: number;
  spectra?: Partial<Record<SpectralClass, number>>;
  /** Two or more tracks fit the last bearing intercept here: none was updated by it (§5.3), s. */
  ambiguousAt?: number;
  /**
   * The classifier's verdict (§5.6): it is an object that never transmits (a rock, debris, a
   * decoy), so an ESM intercept on its bearing belongs to something else.
   */
  silent?: boolean;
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
  /**
   * The classifier's ladder (§7.6, classifier.ts): each rung once its posterior passes `show`,
   * `…Sure` once it passes `firm`. The category (vessel, ordnance, decoy, rock, debris); a vessel's
   * rank; its class (a fleet class, a torpedo type, Rock…); its navy; the hull itself, from its
   * emitters' fingerprints matched in the hull library.
   */
  category?: Category;
  categorySure?: boolean;
  rankGuess?: Rank;
  rankSure?: boolean;
  classGuess?: string;
  classSure?: boolean;
  idSide?: Side;
  sideSure?: boolean;
  hull?: IffReply;
  hullSure?: boolean;
  /** Standard identity (friend, hostile…), from IFF, the navy posterior and behaviour. */
  identity?: StandardIdentity;
  /** The evidence the classifier weighed, one line per feature, for the contact card. */
  clues?: string[];
  /** Public faction declaration received alongside an independent observation of this contact. */
  declaredSide?: Side;
  /** Range plots so far. */
  updates: number;
  /** Track score (§7.1): log-likelihood ratio of a target against false alarms. Ranged tracks. */
  score?: number;
  /**
   * Its echo's mean SNR s̄ as the CMS estimates it from the measured amplitudes (each plot's excess
   * over the threshold, less one, is an unbiased look at s̄), smoothed: what a look at it is expected
   * to detect, and what the signal term of its score weighs a new echo against.
   */
  snr?: number;
  /**
   * Its estimated radar cross-section, relative to the reference corvette in profile: the mean of
   * (amplitude − T − 1) / perRcs over its looks (§7.6). `rcsLooks` counts them.
   */
  rcs?: number;
  rcsLooks?: number;
  /**
   * Manoeuvre detection (§7.1): `nis` smooths the normalised position innovation (mean 2 for a
   * target that does what the filter predicts). Above `manoeuvre.on` the target is manoeuvring: the
   * filter takes in more process noise and the course is no longer known, until `nis` falls below
   * `manoeuvre.off`. `accel` is the highest acceleration it has shown, km/s² (identification).
   */
  nis?: number;
  manoeuvring?: boolean;
  accel?: number;
  /**
   * ACQ (§7.1): confirmed, still proving a steady echo: `steady` ranged updates since
   * `steadySince`, `missed` looks in a row without a plot. Unset (a hand-built track): TRK.
   */
  acquiring?: boolean;
  steady?: number;
  steadySince?: number;
  missed?: number;
  /** Doppler gate: the last radial velocity in the world frame, along `radialBearing`, and its one-sigma. */
  radialWorld?: number;
  radialBearing?: number;
  radialErr?: number;
  /**
   * The filter's covariance per axis (§7.2), km² · km²/s · km²/s², at `lastRange`: the same
   * for x and y (isotropic plot errors). It shrinks with each ranged plot and grows between them.
   */
  cov: { pp: number; pv: number; vv: number };
  /**
   * The estimate's systematic position offset (§7.2.1), its one-sigma size and the time it was
   * last shrunk. Every ranged track has one, whatever made it.
   */
  bias?: { x: number; y: number; sigma: number; at: number; floor: number };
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
  /** The live (not lost) track of each truth tag (see `Track.key`): for tests, the referee and the TRUTH overlay only. */
  readonly byKey = new Map<number, Track>();
  /** The track each ranged plot of the last update joined or started (the afterglow's echo error). */
  readonly associated = new Map<RadarPlot, Track>();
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
    if (track.status !== 'lost') {
      // A tentative track never takes a truth tag from a confirmed one (two tracks of one contact).
      const holder = this.byKey.get(track.key);
      if (!holder || holder.status === 'tentative' || holder.status === 'lost' || track.status !== 'tentative') this.byKey.set(track.key, track);
    }
    while (this.byNumber.has(this.firstFree)) this.firstFree++;
  }

  /** Give a track a new truth tag; a confirmed track takes the tag over from a tentative one. */
  tag(track: Track, key: number): void {
    if (track.key === key && this.byKey.get(key) === track) return;
    if (this.byKey.get(track.key) === track) this.byKey.delete(track.key);
    track.key = key;
    const holder = this.byKey.get(key);
    if (!holder || holder.status === 'tentative' || track.status !== 'tentative') this.byKey.set(key, track);
  }

  /** Give a track another's number (a fusion keeps the number the player knows); its own is freed. */
  renumber(track: Track, number: number): void {
    this.byNumber.delete(track.number);
    this.firstFree = Math.min(this.firstFree, track.number);
    track.number = number;
    this.byNumber.set(number, track);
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
    acquiring: true, steady: 0, steadySince: time, missed: 0,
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
  const vx = vel.x;
  const vy = vel.y;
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
 * Plot times keep only the latest few: bearing-only confirmation needs `confirmPlots` of them,
 * and a short frame would otherwise grow these lists with every plot.
 */
const PLOT_MEMORY = 2 * SENSOR_TUNING.tracker.confirmPlots;
function remember(times: number[], time: number): void {
  times.push(time);
  if (times.length > PLOT_MEMORY) times.splice(0, times.length - PLOT_MEMORY);
}

function expirePlots(times: number[], time: number, window: number): void {
  let expired = 0;
  while (expired < times.length && time - times[expired] > window) expired++;
  if (expired > 0) times.splice(0, expired);
}

/**
 * What holds a contact now (§7.1), shown on the contact list and the card. Serialized values are
 * the stable display codes.
 */
export enum TrackMode {
  /** Tentative: a raw echo (an anonymous dot) or a raw bearing, its score below confirmation. */
  Tentative = 'TEN',
  /** Acquiring: a confirmed ranged track still proving a steady echo; a place, no course. */
  Acquiring = 'ACQ',
  /** Tracking: a steady ranged echo; course, speed and CPA once the velocity is known. */
  Tracking = 'TRK',
  /** Bearing only: a confirmed ESM or IR track with no range. */
  Bearing = 'BRG',
  /** Passive: a former TRK held now by bearings alone, its range dead-reckoned. */
  Passive = 'PSV',
  /** Dead reckoning: no sensor holds it; a virtual target carried along its last velocity. */
  DeadReckoning = 'DR',
  /** Datum: the place of last contact and how far it could be from it; even the direction is lost. */
  Datum = 'DATUM',
  /** Lost: forgotten, shown greyed at its last place for a while. */
  Lost = 'LOST',
}

/**
 * What holds a contact now (§7.1). TEN: a raw echo or a raw bearing, its score still below
 * confirmation. BRG: a confirmed bearing-only track. ACQ: a confirmed ranged track still proving
 * a steady echo; it has a place but no course, and it is dropped, not dead-reckoned, when the
 * echo goes. TRK: a steady echo in the range and Doppler gates for `trackUpdates` updates over at
 * least `trackMin_s`. After TRK, bearings only: PSV. Nothing: DR, a virtual target; and once its
 * uncertainty passes its distance from us (`own`) we no longer know even its direction: DATUM,
 * the place of last contact and how far the contact could be from it.
 */
export function trackMode(track: Track, time: number, own?: Vec2): TrackMode {
  const t = SENSOR_TUNING.tracker;
  if (track.status === 'lost') return TrackMode.Lost;
  if (track.status === 'tentative') return TrackMode.Tentative;
  if (track.pos === null) return TrackMode.Bearing;
  if (track.acquiring) return TrackMode.Acquiring;
  if (time - track.lastRange <= t.coast_s) return TrackMode.Tracking;
  if (time - track.lastUpdate <= t.coast_s) return TrackMode.Passive;
  const estimate = trackPosition(track, time)!;
  if (own && trackUncertainty(track, time) > Math.hypot(estimate.x - own.x, estimate.y - own.y)) return TrackMode.Datum;
  return TrackMode.DeadReckoning;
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

/** The track's velocity as the ship believes it: the filter's estimate (the offset is position only). */
export function trackVelocity(track: Track): Vec2 {
  return track.vel;
}

/**
 * Course and speed are known (§7.1): in TRK, with the velocity's one-sigma error under a third
 * of the speed (or under `courseKnownFloor_kms` for a contact barely moving).
 */
export function motionKnown(track: Track, time: number): boolean {
  if (track.pos === null || track.acquiring || track.status === 'tentative' || track.manoeuvring) return false;
  const sigmaV = Math.sqrt(2 * predictTrack(track, Math.max(0, time - track.lastRange)).vv);
  return sigmaV < Math.max(length(track.vel) / 3, SENSOR_TUNING.tracker.courseKnownFloor_kms);
}

/** Two standard normal deviates from a track's number and the time of its first range: the offset's direction, without randomness in the sim. */
function hashedNormals(number: number, time: number): [number, number] {
  let h = Math.imul(number ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(time, 0xc2b2ae35);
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

/** Start or shrink the estimate's position offset for this plot (§7.2.1): every track alike. */
function refineBias(track: Track, plot: RadarPlot, time: number): void {
  const t = SENSOR_TUNING.tracker;
  if (!track.bias) {
    const sigma = Math.max(t.bias_km, t.bias_rel * plot.range);
    const [a, b] = hashedNormals(track.number, Math.floor(time));
    track.bias = { x: a * sigma / Math.SQRT2, y: b * sigma / Math.SQRT2, sigma, at: time, floor: plot.accuracy_km };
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
  track.bias = { x: bias.x * shrink, y: bias.y * shrink, sigma, at: time, floor: Math.min(bias.floor, plot.accuracy_km) };
}

/** The covariance predicted `dt` seconds ahead: constant velocity plus white acceleration σ_a. */
function predictCovariance(cov: Track['cov'], dt: number, manoeuvring = false): Track['cov'] {
  const t = SENSOR_TUNING.tracker;
  const q = t.manoeuvreSigma_kms2 ** 2 * (manoeuvring ? t.manoeuvre.processScale : 1);
  // White acceleration grows the error as t²; but an unseen ship cannot gain more than
  // `unseenSpeedChange_kms`, so past that the error grows only linearly with time.
  const sigmaV = Math.sqrt(cov.vv) + t.unseenSpeedChange_kms;
  const vv = Math.min(cov.vv + q * dt * dt, sigmaV ** 2);
  const pp = Math.min(cov.pp + 2 * cov.pv * dt + cov.vv * dt * dt + q * dt ** 4 / 4, (Math.sqrt(cov.pp) + sigmaV * dt) ** 2);
  const pv = Math.min(cov.pv + cov.vv * dt + q * dt ** 3 / 2, Math.sqrt(pp * vv));
  return { pp, pv, vv };
}

/** The track's filter covariance predicted `dt` ahead, with more process noise while it manoeuvres. */
function predictTrack(track: Track, dt: number): Track['cov'] {
  return predictCovariance(track.cov, dt, track.manoeuvring === true);
}

/**
 * One-sigma position uncertainty now, km (both axes): the filter's covariance at the last ranged
 * plot, predicted to now. It shrinks as plots accumulate and grows while the track coasts.
 */
export function trackUncertainty(track: Track, time: number): number {
  const age = Math.max(0, time - track.lastRange);
  const filter = 2 * predictTrack(track, age).pp;
  const bias = track.bias ? track.bias.sigma ** 2 : 0;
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
    const prior = predictTrack(track, dt);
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
  const line = fromAngle(plot.bearing);
  track.radialWorld = plot.radial + ownVel.x * line.x + ownVel.y * line.y;
  track.radialBearing = plot.bearing;
  track.radialErr = plot.errRadial;
  const looked = excess(plot) - 1;
  track.snr = track.snr === undefined ? looked : track.snr + (looked - track.snr) * SENSOR_TUNING.tracker.snrSmoothing;
  if (plot.perRcs > 0) {
    track.rcsLooks = (track.rcsLooks ?? 0) + 1;
    // A running mean that turns into a sliding one: the cross-section changes with aspect.
    const weight = Math.max(1 / track.rcsLooks, SENSOR_TUNING.tracker.snrSmoothing / 3);
    track.rcs = (track.rcs ?? 0) + (looked / plot.perRcs - (track.rcs ?? 0)) * weight;
  }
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
  addSource(track, plot.kind === 'radar' ? 'R' : 'P', time);
}

/**
 * A bearing-only track smooths its bearing with gain α = 1 − exp(−Δt/τ): over time τ whatever
 * the update rate, so it turns smoothly at any time warp. In steady state an α filter passes
 * α/(2 − α) of the measurement variance.
 */
function applyBearing(track: Track, plot: BearingPlot, time: number): void {
  if (track.pos !== null && positionMeaningless(track, plot.origin, time)) dropPosition(track, time);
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
  if (plot.kind === 'esm' && plot.emitter !== 'plume') {
    // The main emitter: what it hunts or hides with; a burst only while nothing else is heard.
    if (track.emitter === undefined || !isBurst(plot.emitter) || isBurst(track.emitter)) track.emitter = plot.emitter;
    if (plot.params) foldEmitter(track, plot.emitter, plot, time);
  }
  if (plot.kind === 'ir') foldInfrared(track, plot, time);
  if (plot.broadcastRole) track.broadcastRole = plot.broadcastRole;
  track.lastBearing = time;
  remember(track.bearingPlots, time);
  track.lastUpdate = time;
  addSource(track, plot.kind === 'esm' ? 'E' : 'I', time);
}

/** Fold an intercept's parameters into the track's estimate of that emitter (§5.2.1). */
function foldEmitter(track: Track, kind: EmitterKind, plot: BearingPlot, time: number): void {
  const list = (track.emitters ??= []);
  const index = list.findIndex((emitter) => emitter.kind === kind);
  const folded = foldParams(index >= 0 ? list[index] : undefined, kind, plot.params!, time);
  if (index >= 0) list[index] = folded;
  else list.push(folded);
}

/**
 * Fold an IR look into the track (§5.2): the received intensity smoothed like the bearing; with a
 * range, the radiant intensity, (R / R_ir)² times the received; the spectrum of a bright look.
 */
function foldInfrared(track: Track, plot: BearingPlot, time: number): void {
  if (plot.intensity === undefined) return;
  const gain = 1 - Math.exp(-Math.max(SENSOR_TUNING.ir.update_s, time - (track.sourceSeen.I ?? -Infinity)) / SENSOR_TUNING.ir.smoothing_s);
  track.irReceived = track.irReceived === undefined ? plot.intensity : track.irReceived + (plot.intensity - track.irReceived) * gain;
  const at = trackPosition(track, time);
  if (at) {
    const ratio = Math.hypot(at.x - plot.origin.x, at.y - plot.origin.y) / SENSOR_TUNING.ir.rangeRef_km;
    const radiant = plot.intensity * ratio * ratio;
    track.irRadiant = track.irRadiant === undefined ? radiant : track.irRadiant + (radiant - track.irRadiant) * gain;
  }
  if (readsSpectrum(plot)) {
    const spectra = (track.spectra ??= {});
    spectra[plot.spectral!] = (spectra[plot.spectral!] ?? 0) + 1;
  }
  if ((plot.spectral === 'ntr' || plot.spectral === 'chemical') && (plot.snr ?? 0) >= SENSOR_TUNING.ir.spectralSnr) track.plumeAt = time;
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
 * A track whose position became meaningless (PSV) or whose echo went (ACQ) keeps only what is
 * still real: its bearing. It turns into a bearing-only track; the next bearing reinitialises it.
 * Until then the bearing and its error are the estimate's, as seen from the last observer: a
 * bearing-only error is an angle, not kilometres.
 */
function dropPosition(track: Track, time: number): void {
  const estimate = trackPosition(track, time)!;
  const line = sub(estimate, track.origin);
  const range = Math.max(1, length(line));
  track.bearing = Math.atan2(line.y, line.x);
  track.errCross = Math.min(Math.PI / 2, Math.hypot(track.errCross, track.bias?.sigma ?? 0) / range);
  track.pos = null;
  track.vel = { x: 0, y: 0 };
  track.cov = { pp: 0, pv: 0, vv: 0 };
  track.bias = undefined;
  track.shown = undefined;
  track.bearingPlots = [];
}

/**
 * A bearing on a track that has a position (PSV, §7.2): it says nothing about range, but it pulls
 * the estimate across the line of sight toward the bearing. While a range sensor still holds the
 * track (ACQ, TRK) it does nothing: the radar places it far better. The pull is the Kalman gain of
 * the filter's predicted variance against the bearing's (its error times the range), but no faster
 * than the same smoothing a bearing-only track uses (τ: ESM 180 s, IR 300 s), so single noisy
 * bearings do not shake it. The bearing is compared with the filter's own prediction, not with the
 * shown estimate: the first-estimate offset is a display error the filter does not carry, and
 * folding it in would drag the filter off the contact, out of its own radar gates. Only the
 * position moves: a bearing carries no speed, so the velocity stays the last ranged one, and the
 * covariance stays as it was (the range error keeps growing).
 */
function correctAcross(track: Track, plot: BearingPlot, time: number): void {
  const age = Math.max(0, time - track.lastRange);
  if (age <= SENSOR_TUNING.tracker.coast_s) return;
  const estimate = add(track.pos!, scale(track.vel, age));
  const line = sub(estimate, plot.origin);
  const range = length(line);
  if (range === 0) return;
  const predictedBearing = Math.atan2(line.y, line.x);
  const across = range * wrapAngle(plot.bearing - predictedBearing);
  const normal = { x: -Math.sin(predictedBearing), y: Math.cos(predictedBearing) };
  const prior = predictTrack(track, age);
  const kalman = prior.pp / (prior.pp + (range * plot.err) ** 2);
  const tau = plot.kind === 'esm' ? SENSOR_TUNING.esm.smoothing_s : SENSOR_TUNING.ir.smoothing_s;
  const smoothing = 1 - Math.exp(-Math.max(0, time - track.lastBearing) / tau);
  track.pos = add(track.pos!, scale(normal, Math.min(kalman, smoothing) * across));
}


/** The detector threshold every look is held to. */
const THRESHOLD = thresholdFor(SENSOR_TUNING.radar.pfa);

/** What a look at this track is expected to detect: from the smoothed SNR of its plots. */
function expectedPd(track: Track): number {
  return Math.min(0.99, Math.max(0.05, detectionProbability(track.snr ?? 0, THRESHOLD)));
}

/**
 * Thermal false-alarm density with no search sweep to place it (a LOCK alone, passive radar):
 * plots per km² per reference scan, spread over the whole instrumented area.
 */
const THERMAL_DENSITY = SENSOR_TUNING.radar.cells * SENSOR_TUNING.radar.pfa / (Math.PI * SENSOR_TUNING.radar.maxRange_km ** 2);

/**
 * Thermal false alarms where they fall: the radar draws N_cells·Pfa of them per reference scan,
 * evenly in bearing and in range out to RANGE (radar.ts), so per km² they thin out as 1/r.
 */
function thermalDensity(pos: Vec2, sweep: RadarSweep | null | undefined): number {
  if (!sweep) return THERMAL_DENSITY;
  const range = Math.max(1, Math.hypot(pos.x - sweep.origin.x, pos.y - sweep.origin.y), sweep.blind_km);
  const depth = Math.max(1, sweep.range_km - sweep.blind_km);
  return SENSOR_TUNING.radar.cells * SENSOR_TUNING.radar.pfa / (2 * Math.PI * depth * range);
}

/**
 * False-plot density at `pos`, plots per km² per reference scan (§7.1): what the radar itself
 * throws there. Thermal noise, the clutter of a charted debris field, and the strobes of
 * same-channel interference and of jammers (`clutter` and `strobes`, from the encounter).
 */
function falseDensity(pos: Vec2, context: TrackerContext): number {
  return thermalDensity(pos, context.sweep) + (context.clutter?.(pos) ?? 0) + (context.strobes?.(pos) ?? 0);
}

/** Score thresholds (§7.1, Wald's sequential test): confirm at or above, drop below. */
const t0 = SENSOR_TUNING.tracker.score;
export const CONFIRM_SCORE = Math.log((1 - t0.missRisk) / t0.falseRisk);
export const DROP_SCORE = Math.log(t0.missRisk / (1 - t0.falseRisk));

interface Gate {
  /** Normalised distance squared: position and Doppler. */
  d2: number;
  /** Its position part alone (two degrees of freedom), for manoeuvre detection. */
  position: number;
  /** ln of the gate's area, 2π√|S|, km². */
  logArea: number;
}

/**
 * Does the plot fall in the track's gates (§7.1)? Position: the Mahalanobis distance of the plot
 * from the prediction, along and across the line of sight, with the filter's predicted variance
 * plus the plot's. Doppler: the measured radial velocity against the last one, carried to now
 * with our own velocity and widened by what the contact could have changed since.
 */
function gate(track: Track, plot: RadarPlot, time: number, ownVel: Vec2): Gate | null {
  const t = SENSOR_TUNING.tracker;
  const dt = Math.max(0, time - track.lastRange);
  const prior = predictTrack(track, dt);
  const predicted = add(track.pos!, scale(track.vel, dt));
  const residual = sub(plot.pos, predicted);
  const u = fromAngle(plot.bearing);
  const along = residual.x * u.x + residual.y * u.y;
  const across = residual.y * u.x - residual.x * u.y;
  const sa = prior.pp + plot.errAlong ** 2;
  const sc = prior.pp + plot.errCross ** 2;
  const position = along * along / sa + across * across / sc;
  if (position > t.gatePosition) return null;
  let doppler = 0;
  if (track.radialWorld !== undefined) {
    const predictedRadial = track.radialWorld - (ownVel.x * u.x + ownVel.y * u.y);
    const turn = Math.abs(wrapAngle(plot.bearing - (track.radialBearing ?? plot.bearing)));
    const drift = Math.min(t.manoeuvreSigma_kms2 * dt, t.unseenSpeedChange_kms);
    const variance = plot.errRadial ** 2 + (track.radialErr ?? 0) ** 2 + drift ** 2 + (turn * t.maxSpeed_kms) ** 2;
    doppler = (plot.radial - predictedRadial) ** 2 / Math.max(variance, 1e-12);
    if (doppler > t.gateRadial ** 2) return null;
  }
  return { d2: position + doppler, position, logArea: Math.log(2 * Math.PI * Math.sqrt(sa * sc)) };
}

/**
 * The bearing of a track from `origin` now and its one-sigma, radians: a ranged track's predicted
 * position with its uncertainty across the line of sight, or a bearing-only track's own bearing.
 */
function predictedBearing(track: Track, origin: Vec2, time: number): { bearing: number; sigma: number } {
  if (track.pos === null) return { bearing: track.bearing, sigma: track.errCross };
  const at = trackPosition(track, time)!;
  const range = Math.max(1, Math.hypot(at.x - origin.x, at.y - origin.y));
  return { bearing: Math.atan2(at.y - origin.y, at.x - origin.x), sigma: Math.min(Math.PI, trackUncertainty(track, time) / range) };
}

/**
 * Whether an object at `at` lies in the track's gate seen from `origin` (§7.3): within the position
 * gate around the predicted position of a ranged track, within the bearing gate of a bearing-only
 * one. It joins what a reply or a burst tells about a place (an IFF answer) to the track.
 */
export function inTrackGate(track: Track, origin: Vec2, at: Vec2, time: number): boolean {
  if (track.pos === null) {
    const bearing = Math.atan2(at.y - origin.y, at.x - origin.x);
    return wrapAngle(bearing - track.bearing) ** 2 / Math.max(1e-12, track.errCross ** 2) <= SENSOR_TUNING.esm.bearingGate;
  }
  const p = trackPosition(track, time)!;
  // trackUncertainty is the radius of both axes together: half its square is one axis's variance.
  const variance = Math.max(1, trackUncertainty(track, time) ** 2 / 2);
  return ((at.x - p.x) ** 2 + (at.y - p.y) ** 2) / variance <= SENSOR_TUNING.tracker.gatePosition;
}

/**
 * The tracks a bearing measured from `origin` with one-sigma `err` may belong to (§5.3): each live
 * track that `accept` admits whose predicted bearing lies in the bearing gate. It joins an event
 * heard or seen only as a direction (a reactor flash, a radio declaration, a direct pulse) to a track.
 */
export function tracksOnBearing(tracks: readonly Track[], origin: Vec2, bearing: number, err: number, time: number,
  accept: (track: Track) => boolean = () => true): Track[] {
  const out: Track[] = [];
  for (const track of tracks) {
    if (track.status === 'lost' || track.status === 'tentative' || !accept(track)) continue;
    const predicted = predictedBearing(track, origin, time);
    const d2 = wrapAngle(bearing - predicted.bearing) ** 2 / Math.max(1e-12, err * err + predicted.sigma ** 2);
    if (d2 <= SENSOR_TUNING.esm.bearingGate) out.push(track);
  }
  return out;
}

/** The spectral groups IRST separates: a ship (its drive or its radiators), a chemical motor, a flare. */
export type SpectralGroup = 'ship' | 'motor' | 'flare';
function spectralGroup(spectral: SpectralClass): SpectralGroup {
  return spectral === 'chemical' ? 'motor' : spectral === 'flare' ? 'flare' : 'ship';
}

/** The spectral group the track's bright IR looks agree on, if they do (seven in ten of at least three). */
export function firmSpectrum(track: Track): SpectralGroup | undefined {
  if (!track.spectra) return undefined;
  const groups: Record<SpectralGroup, number> = { ship: 0, motor: 0, flare: 0 };
  let total = 0;
  for (const [spectral, count] of Object.entries(track.spectra) as [SpectralClass, number][]) {
    groups[spectralGroup(spectral)] += count;
    total += count;
  }
  if (total < 3) return undefined;
  const best = (Object.keys(groups) as SpectralGroup[]).reduce((x, y) => (groups[y] > groups[x] ? y : x));
  return groups[best] >= 0.7 * total ? best : undefined;
}

/** Is a bright IR look reliable enough to judge by its spectrum (a misread under 5 %)? */
function readsSpectrum(plot: BearingPlot): boolean {
  return plot.spectral !== undefined && (plot.snr ?? 0) >= 3 * SENSOR_TUNING.ir.spectralSnr;
}

/**
 * May this intercept be of this track (§5.3)? Its parameters must fit the track's emitter of that
 * kind, if the track has one; a bright IR look's spectrum must fit what the track's IR looks agree
 * on; and nothing the CMS has identified as an object that never transmits takes an ESM intercept.
 */
function compatible(track: Track, plot: BearingPlot): boolean {
  if (plot.kind === 'esm') {
    if (track.silent) return false;
    const estimate = plot.params && track.emitters?.find((emitter) => emitter.kind === plot.emitter);
    return !estimate || paramDistance(estimate, plot.params!) <= SENSOR_TUNING.esm.paramGate;
  }
  if (!readsSpectrum(plot)) return true;
  const firm = firmSpectrum(track);
  return firm === undefined || firm === spectralGroup(plot.spectral!);
}

/** The intercept's normalised bearing distance from a track, d² (one degree of freedom). */
function bearingDistance(track: Track, plot: BearingPlot, time: number): number {
  const predicted = predictedBearing(track, plot.origin, time);
  return wrapAngle(plot.bearing - predicted.bearing) ** 2 / Math.max(1e-12, plot.err ** 2 + predicted.sigma ** 2);
}

/**
 * Bearings join tracks by gates (§5.3): an intercept is tested against every live track by its
 * bearing and its compatibility, the tracks the CMS holds first and only then the tentative ones
 * (track maintenance before initiation, Blackman and Popoli §6): a stray intercept just outside
 * a track's gate may start a tentative track, but never takes the intercepts that follow from
 * the track it strayed from. One candidate: it updates that track. None: a new bearing-only
 * track. Several: a crowded bearing hides the emitter; none is updated, and they are marked
 * ambiguous. One intercept at a time, in the order heard, so a transmitting ship's several
 * emitters gather on one track.
 */
function associateBearings(tracker: Tracker, plots: readonly BearingPlot[], time: number): void {
  const gate = SENSOR_TUNING.esm.bearingGate;
  const fits = (track: Track, plot: BearingPlot) => bearingDistance(track, plot, time) <= gate && compatible(track, plot);
  const held = (track: Track) => track.status === 'confirmed' || track.status === 'coasting';
  for (const plot of plots) {
    let only: Track | undefined;
    let count = 0;
    for (const stage of [held, (track: Track) => track.status === 'tentative']) {
      for (const track of tracker.tracks) {
        if (!stage(track) || !fits(track, plot)) continue;
        only = track;
        if (++count > 1) break;
      }
      if (count > 0) break;
    }
    if (count === 1) {
      applyBearing(only!, plot, time);
    } else if (count === 0) {
      applyBearing(newTrack(tracker, plot.objectId, time, plot.origin), plot, time);
    } else {
      const stage = held(only!) ? held : (track: Track) => track.status === 'tentative';
      for (const track of tracker.tracks) if (stage(track) && fits(track, plot)) track.ambiguousAt = time;
    }
  }
}

/**
 * Track-to-track fusion (§5.3): a confirmed bearing-only track whose gate holds exactly one
 * confirmed ranged track, with emitters that agree, and which is the only confirmed bearing-only
 * track in that direction, is the same contact heard or seen. The ranged track takes over its
 * sources, what it heard and its number, which the player already knows. (A tentative bearing,
 * a stray intercept, is no track yet: it neither fuses nor stands in the way.)
 */
function fuseBearingTracks(tracker: Tracker, time: number): void {
  const gate = SENSOR_TUNING.esm.bearingGate;
  const bearingOnly = tracker.tracks.filter((track) => track.pos === null && (track.status === 'confirmed' || track.status === 'coasting'));
  if (bearingOnly.length === 0) return;
  const ranged = tracker.tracks.filter((track) => track.pos !== null && (track.status === 'confirmed' || track.status === 'coasting'));
  const pairs: [Track, Track][] = [];
  for (const other of bearingOnly) {
    let match: Track | undefined;
    let count = 0;
    for (const track of ranged) {
      const predicted = predictedBearing(track, other.origin, time);
      const d2 = wrapAngle(other.bearing - predicted.bearing) ** 2 / Math.max(1e-12, other.errCross ** 2 + predicted.sigma ** 2);
      if (d2 > gate || !emittersAgree(track, other)) continue;
      match = track;
      if (++count > 1) break;
    }
    if (count === 1) pairs.push([match!, other]);
  }
  for (const [track, other] of pairs) {
    // Two bearing-only tracks in one ranged track's direction: which is which is not known.
    if (pairs.filter(([candidate]) => candidate === track).length === 1) fuse(tracker, track, other);
  }
}

/** Do two tracks' emitters of a kind they share have the same parameters? */
function emittersAgree(track: Track, other: Track): boolean {
  if (track.silent && (other.emitters?.length ?? 0) > 0) return false;
  for (const emitter of other.emitters ?? []) {
    const mine = track.emitters?.find((candidate) => candidate.kind === emitter.kind);
    if (mine && paramDistance(mine, { ...emitter, sigma: 1 / Math.sqrt(emitter.weight) }) > SENSOR_TUNING.esm.paramGate) return false;
  }
  return true;
}

/** The ranged track takes over the bearing-only one. */
function fuse(tracker: Tracker, track: Track, other: Track): void {
  for (const source of other.sources) if (!track.sources.includes(source)) track.sources.push(source);
  for (const [source, seen] of Object.entries(other.sourceSeen) as [TrackSource, number][]) {
    track.sourceSeen[source] = Math.max(seen, track.sourceSeen[source] ?? -Infinity);
  }
  for (const emitter of other.emitters ?? []) {
    if (!track.emitters?.some((candidate) => candidate.kind === emitter.kind)) (track.emitters ??= []).push(emitter);
  }
  if (track.emitter === undefined || (isBurst(track.emitter) && other.emitter !== undefined)) track.emitter = other.emitter;
  track.broadcastRole ??= other.broadcastRole;
  track.irReceived ??= other.irReceived;
  if (other.spectra) {
    track.spectra ??= {};
    for (const [spectral, count] of Object.entries(other.spectra) as [SpectralClass, number][]) track.spectra[spectral] = (track.spectra[spectral] ?? 0) + count;
  }
  track.lastIff ??= other.lastIff;
  track.declaredSide ??= other.declaredSide;
  track.assessment ??= other.assessment;
  track.hitAt ??= other.hitAt;
  track.miaAt ??= other.miaAt;
  track.plumeAt = Math.max(track.plumeAt ?? -Infinity, other.plumeAt ?? -Infinity);
  if (track.plumeAt === -Infinity) track.plumeAt = undefined;
  track.lastBearing = Math.max(track.lastBearing, other.lastBearing);
  const number = other.status === 'confirmed' || other.status === 'coasting' ? other.number : undefined;
  tracker.retainTracks((candidate) => candidate !== other);
  if (number !== undefined && track.status !== 'tentative') tracker.renumber(track, number);
}

/** A plot in the track's gates: score it, count the steady echo, and update the filter. */
function hit(tracker: Tracker, track: Track, plot: RadarPlot, inGate: Gate, time: number, origin: Vec2, context: Context): void {
  const t = SENSOR_TUNING.tracker;
  tracker.associated.set(plot, track);
  const gain = scoreGain(track, inGate, falseDensity(plot.pos, context)) + signalGain(track.snr ?? 0, plot);
  track.score = Math.min(t.score.max, (track.score ?? 0) + gain);
  detectManoeuvre(track, plot, inGate, time);
  if (track.acquiring && track.status !== 'tentative') {
    // ACQ → TRK: a steady echo, broken only by missed looks in a row.
    if ((track.missed ?? 0) >= t.steadyMissReset) {
      track.steady = 0;
      track.steadySince = time;
    }
    track.steady = (track.steady ?? 0) + 1;
    if (track.steady >= t.trackUpdates && time - (track.steadySince ?? time) >= t.trackMin_s) track.acquiring = false;
  }
  track.missed = 0;
  applyRange(track, plot, time, origin, context.ownVel);
  if (plot.objectId !== null) tracker.tag(track, plot.objectId);
  confirmIfProven(tracker, track, time);
}

/** Wald's test passed: the tentative track is confirmed (ACQ), and starts counting its steady echo. */
function confirmIfProven(tracker: Tracker, track: Track, time: number): void {
  if (track.status !== 'tentative' || (track.score ?? 0) < CONFIRM_SCORE) return;
  track.status = 'confirmed';
  track.steady = 0;
  track.steadySince = time;
  fuseBearingTracks(tracker, time);
}

/** The measured amplitude's excess over the detection threshold (§7.1). */
function excess(plot: RadarPlot): number {
  return plot.amplitude - THRESHOLD;
}

/**
 * The signal term of the score (Blackman and Popoli §6.2): ln p(amplitude | target of mean SNR s̄) /
 * p(amplitude | noise), both given that it crossed the threshold. For Swerling I the excess e over
 * the threshold is exponential, of mean 1 + s̄ for a target and 1 for noise, so the term is
 * e·s̄/(1 + s̄) − ln(1 + s̄): a strong echo far above the threshold is strong evidence of a target, a
 * weak one at the threshold is evidence against a strong one.
 */
function signalGain(snr: number, plot: RadarPlot): number {
  const s = Math.max(0, snr);
  return excess(plot) * s / (1 + s) - Math.log(1 + s);
}

/**
 * Manoeuvre detection (Bar-Shalom, Li and Kirubarajan §11.2): the normalised position innovation,
 * smoothed over a few plots, against its expected mean of 2. Above `on` the target is manoeuvring
 * and the filter takes more process noise; below `off` it settles again. While it manoeuvres, the
 * part of the miss the filter cannot explain gives the acceleration it shows, a ≈ 2·miss / Δt².
 */
function detectManoeuvre(track: Track, plot: RadarPlot, inGate: Gate, time: number): void {
  if (track.status === 'tentative' || track.updates < 2) return;
  const m = SENSOR_TUNING.tracker.manoeuvre;
  track.nis = (track.nis ?? 2) + (inGate.position - (track.nis ?? 2)) * m.weight;
  if (!track.manoeuvring && track.nis > m.on) track.manoeuvring = true;
  else if (track.manoeuvring && track.nis < m.off) track.manoeuvring = false;
  const dt = time - track.lastRange;
  if (!track.manoeuvring || dt <= 0) return;
  const predicted = add(track.pos!, scale(track.vel, dt));
  const miss = Math.hypot(plot.pos.x - predicted.x, plot.pos.y - predicted.y);
  const sigma = Math.sqrt(predictTrack(track, dt).pp + (plot.errAlong ** 2 + plot.errCross ** 2) / 2);
  const shown = 2 * Math.max(0, miss - 2 * sigma) / (dt * dt);
  track.accel = Math.max(track.accel ?? 0, shown);
}

/** What a plot in the gates adds to the track's score: ln(Pd·N(residual; S) / λ) (§7.1). */
function scoreGain(track: Track, inGate: Gate, density: number): number {
  return Math.log(expectedPd(track) / density) - inGate.logArea - inGate.d2 / 2;
}

/** A plot no track's gates took: a new tentative track, scored against the false-alarm density there. */
function startTrack(tracker: Tracker, plot: RadarPlot, time: number, origin: Vec2, context: Context): void {
  const track = newTrack(tracker, plot.objectId ?? tracker.nextFalseKey--, time, origin);
  tracker.associated.set(plot, track);
  // L₁ = ln(β_NT / λ) + the signal term (Blackman and Popoli §6.2): where false plots are dense
  // (a strobe, a debris field) a new track starts low; a strong echo makes up for it at once. The
  // echo's mean SNR is not known yet, so the signal term takes its likeliest value, the plot's own.
  track.score = Math.min(SENSOR_TUNING.tracker.score.max, Math.log(SENSOR_TUNING.tracker.score.newTargets_km2 / falseDensity(plot.pos, context))
    + signalGain(Math.max(0, excess(plot) - 1), plot));
  applyRange(track, plot, time, origin, context.ownVel);
  confirmIfProven(tracker, track, time);
}

/**
 * Global nearest neighbour (§7.1): every plot of one sensor's batch against every live ranged
 * track, the pairs inside the gates taken cheapest first, one plot per track. A plot left over
 * starts a track: a contact the gates do not know, or the second of two contacts that a better
 * look has just resolved (a split: the one nearer the prediction keeps the track).
 */
function associate(tracker: Tracker, plots: readonly RadarPlot[], time: number, origin: Vec2, context: Context, updated: Set<Track>): void {
  if (plots.length === 0) return;
  // A held track whose score has run down below the drop threshold is a memory (DR, DATUM): the
  // looks say nothing is there, so a plot in its wide gates starts a new track instead.
  const live = tracker.tracks.filter((track) => track.status !== 'lost' && track.pos !== null
    && (track.score === undefined || track.score >= DROP_SCORE));
  const pairs: { index: number; track: Track; gate: Gate; cost: number }[] = [];
  plots.forEach((plot, index) => {
    for (const track of live) {
      const inGate = gate(track, plot, time, context.ownVel);
      // The plot must be likelier this track's echo than a false one there. A track long without
      // an echo has wide gates: in a strobe of interference or jamming it would otherwise take
      // a false plot, jump to it and fly off on the velocity that jump implies.
      if (inGate && scoreGain(track, inGate, falseDensity(plot.pos, context)) > 0) pairs.push({ index, track, gate: inGate, cost: inGate.d2 + 2 * inGate.logArea });
    }
  });
  pairs.sort((a, b) => a.cost - b.cost);
  const taken = new Array<boolean>(plots.length).fill(false);
  const busy = new Set<Track>();
  for (const pair of pairs) {
    if (taken[pair.index] || busy.has(pair.track) || pair.track.status === 'lost') continue;
    taken[pair.index] = true;
    busy.add(pair.track);
    hit(tracker, pair.track, plots[pair.index], pair.gate, time, origin, context);
    updated.add(pair.track);
  }
  plots.forEach((plot, index) => {
    if (!taken[index]) startTrack(tracker, plot, time, origin, context);
  });
}

/** The arc our search radar swept this tick (§7.1): a track in it with no plot is a missed look. */
export interface RadarSweep {
  origin: Vec2;
  from: number;
  swept: number;
  blind_km: number;
  range_km: number;
  /** The search frame, s, and the beam width, radians. */
  frame_s: number;
  beam: number;
}

export interface TrackerContext {
  /** Our velocity: plots measure radial velocity relative to us. */
  ownVel?: Vec2;
  /** What the search radar looked at this tick. */
  sweep?: RadarSweep | null;
  /** Clutter density of the charted debris fields at a place, plots per km² per reference scan. */
  clutter?: (pos: Vec2) => number;
  /** False plots per km² per reference scan that interference and jamming strobes throw at a place (radar.ts, `strobeDensity`). */
  strobes?: (pos: Vec2) => number;
}

type Context = TrackerContext & { ownVel: Vec2 };

/**
 * The radar looked where a track should be and saw nothing. The look is judged once the sweep
 * has passed the track's bearing by its beam and the track's bearing error (an echo may come a
 * little off the prediction), with no plot for half a frame. Only a look expected to detect it
 * counts (§7.1): its score falls by ln(1 − Pd), and a run of them breaks an ACQ's steady echo.
 */
function missedLooks(tracker: Tracker, sweep: RadarSweep, time: number, updated: ReadonlySet<Track>): void {
  const t = SENSOR_TUNING.tracker;
  for (const track of tracker.tracks) {
    if (track.status === 'lost' || track.pos === null || updated.has(track)) continue;
    const predicted = add(track.pos, scale(track.vel, Math.max(0, time - track.lastRange)));
    const offset = sub(predicted, sweep.origin);
    const range = length(offset);
    if (range < sweep.blind_km || range > sweep.range_km) continue;
    if (time - track.lastRange <= sweep.frame_s / 2) continue;
    const margin = Math.min(Math.PI / 4, sweep.beam + 3 * Math.hypot(track.errCross, track.bias?.sigma ?? 0) / Math.max(range, 1));
    if (!inArc(Math.atan2(offset.y, offset.x) + margin, sweep.from, sweep.swept)) continue;
    const pd = expectedPd(track);
    if (pd < t.missPdMin) continue;
    track.missed = (track.missed ?? 0) + 1;
    // Every look that should have seen it and did not lowers its score, a held track's too: one
    // whose echo has gone (a wreck the sector removed, a contact that slipped away) runs down to
    // a memory that no longer takes plots (`associate`).
    if (track.status === 'tentative' || track.acquiring || track.score !== undefined) track.score = (track.score ?? 0) + Math.log(1 - pd);
  }
}

/**
 * Feed this tick's plots, then age the tracks. Ageing walks every track, so it runs only when plots
 * arrived or a game second has passed: statuses change on scales of frames (60 s) and coasting
 * (180 s), and a second of delay is invisible at any warp. Returns whether it aged the tracks.
 */
export function updateTracker(tracker: Tracker, rangePlots: readonly RadarPlot[], bearingPlots: readonly BearingPlot[],
  time: number, origin: Vec2, context: TrackerContext = {}): boolean {
  const full: Context = { ...context, ownVel: context.ownVel ?? { x: 0, y: 0 } };
  const updated = new Set<Track>();
  tracker.associated.clear();
  // One sensor report at a time, each a batch of its own (sequential updates): the search frame,
  // the LOCK dwell and passive radar may all see one contact in a tick, and each updates it.
  associate(tracker, rangePlots.filter((plot) => plot.kind === 'radar' && !plot.lock), time, origin, full, updated);
  associate(tracker, rangePlots.filter((plot) => plot.lock), time, origin, full, updated);
  associate(tracker, rangePlots.filter((plot) => plot.kind === 'passive'), time, origin, full, updated);
  if (context.sweep) missedLooks(tracker, context.sweep, time, updated);
  if (bearingPlots.length > 0) {
    fuseBearingTracks(tracker, time);
    associateBearings(tracker, bearingPlots, time);
  }
  if (rangePlots.length === 0 && bearingPlots.length === 0 && time - tracker.lastAged < 1) return false;
  const prev = tracker.lastAged;
  tracker.lastAged = time;
  const t = SENSOR_TUNING.tracker;
  const bearingWindow = t.confirmFrames * SENSOR_TUNING.ir.update_s;
  const dt = Math.max(0, time - prev);
  const radarKeep = Math.exp(-dt / t.radarSmoothing_s);
  const passiveKeep = Math.exp(-dt / SENSOR_TUNING.passive.displaySmoothing_s);
  tracker.retainTracks((track) => {
    const age = time - track.lastUpdate;
    if (track.status === 'lost' && time - (track.lostAt ?? time) > t.lostShown_s) return false;
    if (track.status === 'tentative') {
      expirePlots(track.bearingPlots, time, bearingWindow);
      if (track.pos === null && track.bearingPlots.length >= t.confirmPlots) track.status = 'confirmed';
      // Wald's test drops a tentative track below the threshold once a look has judged it: a second
      // plot, or a look that should have seen it. Its first plot alone never does.
      else if (age > t.tentative_s || (track.pos !== null && (track.score ?? 0) < DROP_SCORE
        && (track.updates > 1 || (track.missed ?? 0) > 0))) return false;
    } else if (track.status !== 'lost' && track.pos !== null && track.acquiring) {
      // ACQ: "something may be there". Its echo gone, it is dropped, not dead-reckoned; a bearing
      // heard now (ESM or IR) keeps only what it can, the bearing.
      if (time - track.lastRange > t.coast_s || (track.score ?? 0) < DROP_SCORE) {
        if (time - track.lastBearing > 2 * SENSOR_TUNING.ir.update_s) return false;
        dropPosition(track, time);
      }
    } else if (track.status !== 'lost') {
      expirePlots(track.bearingPlots, time, bearingWindow);
      // A ranged contact coasts from its last fix and stays in memory longer than a bearing-only
      // contact. Fresh bearings alone can keep a previously ranged contact confirmed (PSV).
      const lost = track.pos === null ? age > t.bearingLost_s : age > t.lost_s;
      if (lost) {
        track.lostAt = time;
        track.status = 'lost';
      } else {
        track.status = age > t.coast_s ? 'coasting' : 'confirmed';
      }
    }
    updateShown(track, time, prev, radarKeep, passiveKeep);
    // An emitter not heard for long is no longer counted on (it may have been switched off for good).
    if (track.emitters && track.emitters.some((emitter) => time - emitter.heard > SENSOR_TUNING.esm.emitterMemory_s)) {
      track.emitters = track.emitters.filter((emitter) => time - emitter.heard <= SENSOR_TUNING.esm.emitterMemory_s);
    }
    return true;
  });
  forgetOldestMemories(tracker, time);
  return true;
}

/**
 * The CMS keeps at most `memoryLimit` contacts that no sensor holds (DR, DATUM, LOST): past that it
 * forgets the oldest first, LOST before the rest. A contact one of our rounds still follows keeps
 * its place. Held tracks are never forgotten for room.
 */
function forgetOldestMemories(tracker: Tracker, time: number): void {
  const t = SENSOR_TUNING.tracker;
  const memories = tracker.tracks.filter((track) => !tracker.reserved.has(track.number)
    && (track.status === 'lost' || (track.pos !== null && !track.acquiring && track.status !== 'tentative' && time - track.lastUpdate > t.coast_s)));
  if (memories.length <= t.memoryLimit) return;
  memories.sort((a, b) => Number(b.status === 'lost') - Number(a.status === 'lost') || a.lastUpdate - b.lastUpdate);
  const forget = new Set(memories.slice(0, memories.length - t.memoryLimit));
  tracker.retainTracks((track) => !forget.has(track));
}
