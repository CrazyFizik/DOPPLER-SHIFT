// Tracker (docs/sensors/sensor-model.md §7): plots become tracks with a life cycle, a constant-
// velocity Kalman filter for tracks with range, and sources R (radar), P (passive radar), E (ESM)
// and I (infrared). Every ranged plot is treated alike, whatever made it (a ship, a rock, a DRFM
// false target, noise or clutter): it joins the track whose range and Doppler gates it falls in
// (greedy nearest-pair assignment), or starts a new tentative one. A track's score, the log-likelihood
// ratio of "a target" against "false alarms" (§7.1), decides when it is confirmed; thermal noise
// and the charted debris fields give the false-alarm density. Every time is in game seconds.
import { add, fromAngle, length, scale, sub, wrapAngle, type Vec2 } from '../vec';
import type { IffReply } from '../ship/registry';
import type { BearingPlot, VelocityProjection } from './observation';
import type { HullFile } from './classifier';

import { inArc, type RadarPlot } from './radar';
import { detectionProbability, normalCdf, thresholdFor, type Signature } from './signature';
import { foldParams, isBurst, paramDistance, type EmitterEstimate, type MeasuredParams } from './emission';
import { SENSOR_TUNING } from './tuning';
import { emitterKindsSince } from './emitterActivity';
import { esmAmplitudeRatio, esmNewSourceDensity, rangeShift, type AmplitudeShift } from './esmEvidence';
import type { eRank, eSide, eStandardIdentity } from '../ship/enums';
import { eBearingFilter, eBearingSensor, eBearingTracking, eRangeSensor, eTrackSource, type eCategory, eSpectralClass, eEmitterKind, eTrackStatus, type eAssessment, eTrackMode, eSpectralGroup } from './enums';

export interface Track {
  /** Track number shown to the player. */
  number: number;
  /** Lifetime reference assigned by the owning Tracker; independent of recyclable display numbers. */
  reference?: number;
  /** First observation time; fusion keeps the older contact's identity, not the smallest recycled number. */
  createdAt: number;
  /**
   * Truth tag: the object (or DRFM false target) behind the last ranged plot it took (a
   * bearing-only track's: its centroid's strongest intercept), or a negative key while only noise
   * fed it. The simulation never reads it (§5.1): only tests, the
   * sector's referee and the dev TRUTH overlay do.
   */
  key: number;
  status: eTrackStatus;
  sources: eTrackSource[];
  /** Game time of the last plot from each source: the view lists only the sources heard recently. */
  sourceSeen: Partial<Record<eTrackSource, number>>;
  /** Filtered position and velocity; null for a bearing-only (ESM or IR) track. */
  pos: Vec2 | null;
  vel: Vec2;
  /** Latest measured radial velocity in km/s. Positive means opening. */
  radial: number;
  /** Actual receiver-RV observations, kept apart from bistatic velocity components. */
  radialObservations?: Partial<Record<eTrackSource.Radar | eTrackSource.Esm, { value: number; time: number }>>;
  /** Latest measured velocity component, used only for association; it does not shrink the isotropic filter. */
  velocityProjection?: VelocityProjection & { time: number };
  /** One-sigma position errors along and across the last line of sight, km (bearing-only: radians across). */
  errAlong: number;
  errCross: number;
  /** Last line of sight from the observer, radians. */
  bearing: number;
  /**
   * Bearing-only kinematics (§5.3): two motion models of the line of sight at `lastBearing`, a
   * steady bearing and a turning one, with their probabilities. Unset until the first bearing of a
   * bearing-only track, and again once the track has a position.
   */
  bearingFilter?: BearingFilter;
  /** Bearing-only alpha-beta-gamma filter (§5.3, the default `eBearingFilter`) at `lastBearing`; unset as `bearingFilter` is. */
  bearingSmoother?: BearingSmoother;
  /** Bearing-only Kalman filter (§5.3, `eBearingFilter.Kalman`) at `lastBearing`; unset as `bearingFilter` is. */
  bearingKalman?: BearingKalman;
  /** Recent passive geometry while range coasts; its angular gate must not inherit the lost range's error. */
  bearingFix?: { bearing: number; err: number; rate: number; rateError: number; time: number; origin?: Vec2 };
  /** Where the observer was for the last bearing. */
  origin: Vec2;
  /** ESM: what it hears, the main emitter (a burst only when nothing else is heard). */
  emitter?: eEmitterKind;
  /** Last attributed ESM report of each kind, including reports without resolved parameters. */
  emitterSeen?: Partial<Record<eEmitterKind, number>>;
  /** ESM estimates: one per deliberate emitter kind; incidental equipment tones are separated by measured carrier. */
  emitters?: EmitterEstimate[];
  /**
   * IRST (§5.2): the received intensity, smoothed (1: a full Kestrel plume at the reference range);
   * the radiant intensity once the track has a range (1: a full Kestrel plume); and the spectral
   * classes read on bright looks, counted.
   */
  irReceived?: number;
  irRadiant?: number;
  /** Actual clear IR opportunities over the last smoothing window, weighted by historical estimated range. */
  irAbsence?: { lastLook: number; misses: { time: number; exposure: number }[] };
  /** When IRST last read a drive's spectrum on it (a burn, not its radiators), s: BDA's "cold since". */
  plumeAt?: number;
  spectra?: Partial<Record<eSpectralClass, number>>;
  /** Two or more tracks fit the last bearing intercept here: the nearest took it (§5.3), s. */
  ambiguousAt?: number;
  /**
   * Bearing-only score (§7.1): the log-likelihood of an IRST target against its missed looks, as
   * a ranged track's `score`. A tentative track's bearing sets it to 0; a held track's bearing
   * adds the confirming evidence `CONFIRM_SCORE` up to `score.max` (IRST makes no false plots,
   * so a detection proves the source is there). A look expected to see it (Pd ≥ `missPdMin`) that
   * did not adds ln(1 − Pd); below the drop threshold the track is lost. A held bright source
   * thus outlives a few missed looks, as a ranged track does.
   */
  bearingScore?: number;
  /**
   * Bearing-only glow (§5.3, `eBearingTracking.Centroid`): a phosphor's brightness, 0 to 1. Each
   * look that detects the track adds `centroid.attack` of what is left; it fades with the slowest
   * of its sensors' `centroid.decay_s`. It confirms and loses the track, and dims its line.
   */
  glow?: number;
  /** When the glow was last brought up to date. */
  glowAt?: number;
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
  assessment?: eAssessment;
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
  category?: eCategory;
  categorySure?: boolean;
  rankGuess?: eRank;
  rankSure?: boolean;
  classGuess?: string;
  classSure?: boolean;
  idSide?: eSide;
  sideSure?: boolean;
  hull?: IffReply;
  hullSure?: boolean;
  /** Standard identity (friend, hostile…), from IFF, the navy posterior and behaviour. */
  identity?: eStandardIdentity;
  /**
   * When it attacked us, s: its fire control, heard on the bearing of a launch warning, guides a
   * round at us. A hostile act: HOSTILE from then on, whatever else it shows.
   */
  hostileAct?: number;
  /** What the CMS has already called out about this track, so each call is made once. */
  calls?: { contact?: true; classified?: true; identified?: eStandardIdentity; lost?: true };
  /** Evidence and receiver context of the last classification; the immutable library is compared by reference. */
  classified?: {
    time: number; iff: IffReply | null | undefined; declared: eSide | undefined; hostileAct: number | undefined;
    library: readonly HullFile[]; irst: number; esm: number;
  };
  /** The evidence the classifier weighed, one line per feature, for the contact card. */
  clues?: string[];
  /** Public faction declaration received alongside an independent observation of this contact. */
  declaredSide?: eSide;
  /** Range plots so far. */
  updates: number;
  /** Track score (§7.1): log-likelihood ratio of a target against false alarms. Ranged tracks. */
  score?: number;
  /**
   * Its echo's mean SNR s̄ as the CMS estimates it from the measured amplitudes (each plot's excess
   * over the threshold, less one, is an unbiased look at s̄), smoothed for classification quality.
   * A detection opportunity must use its own channel calibration, not this mixed history.
   */
  snr?: number;
  /** Search-only history for missed looks; FC and PCL cannot refresh or amplify it. */
  searchSignal?: { snr: number; time: number };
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

/** One model's estimate of the line of sight: bearing (rad), its rate (rad/s) and their covariance. */
export interface BearingMode { bearing: number; rate: number; tt: number; tr: number; rr: number }

/**
 * The alpha-beta-gamma filter of a bearing (§5.3): its rate (rad/s) and acceleration (rad/s²) at
 * `lastBearing` (the bearing is the track's), the looks it has taken, the smoothed intercept
 * variance (rad²) and the one-look-ahead variance over it.
 */
/**
 * The bearing Kalman filter (§5.3): bearing (rad), its rate (rad/s) and acceleration (rad/s²) at
 * `lastBearing`, and their covariance, row by row.
 */
export interface BearingKalman { bearing: number; rate: number; accel: number; p: number[] }

/**
 * The alpha-beta-gamma filter's state: bearing rate and acceleration, looks taken, the intercepts'
 * variance, the prediction's variance over it, and `inflation`, how much more a filter output varies
 * when the intercepts' errors are correlated than when they are independent, (1 + ρ)/(1 − ρ).
 */
export interface BearingSmoother {
  rate: number; accel: number; looks: number; variance: number; predicted: number; inflation: number;
  innovation: number;
}

/** The interacting multiple model of a bearing (§5.3): [steady, turning] and their probabilities. */
export interface BearingFilter { modes: [BearingMode, BearingMode]; prob: [number, number] }

export class Tracker {
  private trackList: Track[] = [];
  private firstFree = 1;
  private nextReference = 1;
  private readonly redirects = new Map<number, Track>();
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
  /**
   * Initiators (§7.1; Blackman and Popoli §6.2): single plots whose starting score is already below
   * the drop threshold (dense clutter, a strobe). They are no tracks yet: unnumbered, outside every
   * other pass, they wait for a second plot in their gates, which makes one a tentative track with
   * the same score it would have had. `tentative_s` without one, or a look that should have seen
   * it, and it is gone.
   */
  initiators: Track[] = [];

  get tracks(): readonly Track[] {
    return this.trackList;
  }

  /** Fused identities still resolve after any number of simulation ticks before a display frame. */
  get referenceAliases(): ReadonlyMap<number, number> {
    return new Map([...this.redirects].map(([reference, track]) => [reference, track.reference!]));
  }

  /** Flatten chains before removing the absorbed track; its display number may be reused. */
  redirectReferences(from: Track, to: Track): void {
    for (const [reference, track] of this.redirects) if (track === from) this.redirects.set(reference, to);
    if (from.reference !== undefined) this.redirects.set(from.reference, to);
  }

  set tracks(tracks: readonly Track[]) {
    this.trackList = [];
    this.initiators = [];
    this.firstFree = 1;
    this.byKey.clear();
    this.byNumber.clear();
    this.redirects.clear();
    for (const track of tracks) this.addTrack(track);
  }

  /** Lost tracks keep their number while displayed; in-flight rounds can reserve a freed number. */
  nextFreeNumber(): number {
    let number = this.firstFree;
    while (this.byNumber.has(number) || this.reserved.has(number)) number++;
    return number;
  }

  addTrack(track: Track): void {
    track.reference = this.nextReference++;
    this.trackList.push(track);
    this.byNumber.set(track.number, track);
    if (track.status !== eTrackStatus.Lost) {
      // A tentative track never takes a truth tag from a confirmed one (two tracks of one contact).
      const holder = this.byKey.get(track.key);
      if (!holder || holder.status === eTrackStatus.Tentative || holder.status === eTrackStatus.Lost || track.status !== eTrackStatus.Tentative) this.byKey.set(track.key, track);
    }
    while (this.byNumber.has(this.firstFree)) this.firstFree++;
  }

  /** Give a track a new truth tag; a confirmed track takes the tag over from a tentative one. */
  tag(track: Track, key: number): void {
    if (track.key === key && this.byKey.get(key) === track) return;
    if (this.byKey.get(track.key) === track) this.byKey.delete(track.key);
    track.key = key;
    const holder = this.byKey.get(key);
    if (!holder || holder.status === eTrackStatus.Tentative || track.status !== eTrackStatus.Tentative) this.byKey.set(key, track);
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
      if ((!retained || track.status === eTrackStatus.Lost) && this.byKey.get(track.key) === track) this.byKey.delete(track.key);
      if (retained) {
        this.trackList[length++] = track;
      } else {
        this.byNumber.delete(track.number);
        this.firstFree = Math.min(this.firstFree, track.number);
        for (const [reference, target] of this.redirects) if (target === track) this.redirects.delete(reference);
      }
    }
    this.trackList.length = length;
  }
}

export function createTracker(): Tracker {
  return new Tracker();
}

function newTrack(tracker: Tracker, key: number, time: number, origin: Vec2, listed = true): Track {
  const track: Track = {
    number: listed ? tracker.nextFreeNumber() : 0, createdAt: time, key, status: eTrackStatus.Tentative, sources: [], sourceSeen: {}, pos: null, vel: { x: 0, y: 0 }, radial: 0,
    errAlong: 0, errCross: 0, bearing: 0, origin: { ...origin }, rangePlots: [], bearingPlots: [],
    lastRange: -Infinity, lastBearing: -Infinity, lastUpdate: time, updates: 0, cov: { pp: 0, pv: 0, vv: 0 },
    acquiring: true, steady: 0, steadySince: time, missed: 0,
  };
  if (listed) tracker.addTrack(track);
  return track;
}

function addSource(track: Track, source: eTrackSource, time: number): void {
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
  const until = track.status === eTrackStatus.Lost ? track.lostAt ?? time : time;
  const vx = vel.x;
  const vy = vel.y;
  const x = (bias ? pos.x + bias.x : pos.x) + vx * (until - lastRange);
  const y = (bias ? pos.y + bias.y : pos.y) + vy * (until - lastRange);
  if (!shown || track.status === eTrackStatus.Lost) {
    track.shown = { pos: { x, y }, at: time };
    return;
  }
  const ownRadar = time - (track.sourceSeen[eTrackSource.Radar] ?? -Infinity) <= SENSOR_TUNING.tracker.sourceRecent_s[eTrackSource.Radar];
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
 * What holds a contact now (§7.1). TEN: a raw echo or a raw bearing, its score still below
 * confirmation. BRG: a confirmed bearing-only track. ACQ: a confirmed ranged track still proving
 * a steady echo; it has a place but no course, and it is dropped, not dead-reckoned, when the
 * echo goes. TRK: a steady echo in the range and Doppler gates for `trackUpdates` updates over at
 * least `trackMin_s`. After TRK, bearings only: PSV. Nothing: DR, a virtual target; and once its
 * uncertainty passes its distance from us (`own`) we no longer know even its direction: DATUM,
 * the place of last contact and how far the contact could be from it.
 */
export function trackMode(track: Track, time: number, own?: Vec2): eTrackMode {
  const t = SENSOR_TUNING.tracker;
  if (track.status === eTrackStatus.Lost) return eTrackMode.Lost;
  if (track.status === eTrackStatus.Tentative) return eTrackMode.Tentative;
  if (track.pos === null) return eTrackMode.Bearing;
  if (track.acquiring) return eTrackMode.Acquiring;
  if (time - track.lastRange <= t.coast_s) return eTrackMode.Tracking;
  if (time - track.lastUpdate <= t.coast_s) return eTrackMode.Passive;
  const estimate = trackPosition(track, time)!;
  if (own && trackUncertainty(track, time) > Math.hypot(estimate.x - own.x, estimate.y - own.y)) return eTrackMode.Datum;
  return eTrackMode.DeadReckoning;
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
export function recentSources(track: Track, time: number): eTrackSource[] {
  return track.sources.filter((source) => sourceRecent(track, source, time));
}

function sourceRecent(track: Track, source: eTrackSource, time: number): boolean {
  // A source with no recorded time (a hand-built track) counts as recent.
  return time - (track.sourceSeen[source] ?? time) <= SENSOR_TUNING.tracker.sourceRecent_s[source];
}

export function hasRecentSource(track: Track, source: eTrackSource, time: number): boolean {
  return track.sources.includes(source) && sourceRecent(track, source, time);
}

/**
 * The track's position now. Between plots the tracker predicts it with the filtered velocity
 * (track-while-scan); a lost track stays where it was last predicted.
 */
export function trackPosition(track: Track, time: number): Vec2 | null {
  if (track.pos === null) return null;
  let until = time;
  if (track.status === eTrackStatus.Lost && track.lostAt !== undefined) until = track.lostAt;
  const vel = trackVelocity(track);
  const at = track.bias ? { x: track.pos.x + track.bias.x, y: track.pos.y + track.bias.y } : track.pos;
  return add(at, scale(vel, until - track.lastRange));
}

/** The track's velocity as the ship believes it: the filter's estimate (the offset is position only). */
export function trackVelocity(track: Track): Vec2 {
  return track.vel;
}

/** Predicted one-axis velocity variance for propagation of an illuminator's uncertain motion. */
export function trackVelocityVariance(track: Track, time: number): number {
  return predictTrack(track, Math.max(0, time - track.lastRange)).vv;
}

/** A real recent receiver-RV observation, or an explicitly estimated RV from mature position tracking. */
export function radialEstimate(track: Track, time: number, origin: Vec2, ownVel: Vec2): { value: number; estimated: boolean } | undefined {
  const mode = trackMode(track, time, origin);
  if (mode === eTrackMode.Datum || mode === eTrackMode.Lost) return undefined;
  for (const source of [eTrackSource.Radar, eTrackSource.Esm] as const) {
    const observation = track.radialObservations?.[source];
    if (observation && hasRecentSource(track, source, time)) return { value: observation.value, estimated: false };
  }
  if (!motionKnown(track, time)) return undefined;
  const at = trackPosition(track, time)!;
  const offset = sub(at, origin);
  const range = length(offset);
  if (range <= 0) return undefined;
  return { value: ((track.vel.x - ownVel.x) * offset.x + (track.vel.y - ownVel.y) * offset.y) / range, estimated: true };
}

/**
 * Course and speed are known (§7.1): in TRK, with the velocity's one-sigma error under a third
 * of the speed (or under `courseKnownFloor_kms` for a contact barely moving).
 */
export function motionKnown(track: Track, time: number): boolean {
  if (track.pos === null || track.acquiring || track.status === eTrackStatus.Tentative || track.manoeuvring) return false;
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
    track.bearingFilter = undefined;
    track.bearingSmoother = undefined;
    track.bearingKalman = undefined;
    // The plot measures the radial velocity relative to us; the track lives in the world frame,
    // so our own radial speed is added back.
    const lineOfSight = fromAngle(plot.bearing);
    track.vel = plot.kind !== eRangeSensor.Radar || plot.radial === undefined ? { x: 0, y: 0 }
      : scale(lineOfSight, plot.radial + ownVel.x * lineOfSight.x + ownVel.y * lineOfSight.y);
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
  if (plot.kind === eRangeSensor.Radar && plot.radial !== undefined && plot.errRadial !== undefined) {
    track.radial = plot.radial;
    (track.radialObservations ??= {})[eTrackSource.Radar] = { value: plot.radial, time };
    const line = fromAngle(plot.bearing);
    track.radialWorld = plot.radial + ownVel.x * line.x + ownVel.y * line.y;
    track.radialBearing = plot.bearing;
    track.radialErr = plot.errRadial;
  }
  const projection = velocityObservation(plot, ownVel);
  if (projection) track.velocityProjection = { ...projection, time };
  const looked = excess(plot) - 1;
  track.snr = track.snr === undefined ? looked : track.snr + (looked - track.snr) * SENSOR_TUNING.tracker.snrSmoothing;
  if (plot.kind === eRangeSensor.Radar && !plot.lock) {
    const before = track.searchSignal?.snr;
    track.searchSignal = { snr: before === undefined ? looked : before + (looked - before) * SENSOR_TUNING.tracker.snrSmoothing, time };
  }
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
  addSource(track, plot.kind === eRangeSensor.Radar ? eTrackSource.Radar : eTrackSource.Passive, time);
}

/**
 * Kept for `eBearingFilter.Imm`. A bearing-only track follows its line of sight with two motion models at once, an interacting
 * multiple model (Bar-Shalom, Li and Kirubarajan §11.6). STEADY: the bearing stands still but for
 * a slow random walk (`bearingWalkDensity`), what a faint, sparse source far away looks like.
 * TURNING: the bearing moves at a rate that itself drifts under white bearing acceleration
 * (`bearingAccelDensity`), what the observer's or the target's motion gives a nearer contact.
 * Each intercept weighs the models by how well each predicted it; they trade weight at
 * `bearingModeSwitch_s`. A steady model alone lags a moving bearing until the intercepts leave its
 * gate and start new tracks; a turning one alone extrapolates the noise of sparse looks. The rate
 * is no range: a near slow contact and a far fast one turn alike. Several emitters sampled on one
 * tick carry no new information about the line of sight's motion; only the first moves the state.
 */
function predictMode(mode: BearingMode, turning: boolean, dt: number): BearingMode {
  const t = SENSOR_TUNING.tracker;
  if (!turning) return { bearing: mode.bearing, rate: 0, tt: mode.tt + t.bearingWalkDensity * dt, tr: 0, rr: 0 };
  const q = t.bearingAccelDensity;
  return {
    bearing: wrapAngle(mode.bearing + mode.rate * dt),
    rate: mode.rate,
    tt: mode.tt + 2 * mode.tr * dt + mode.rr * dt * dt + q * dt ** 3 / 3,
    tr: mode.tr + mode.rr * dt + q * dt * dt / 2,
    rr: mode.rr + q * dt,
  };
}

/** The moment-matched mixture of model estimates with these weights (angles wrapped around the first). */
function mixModes(modes: readonly BearingMode[], weights: readonly number[]): BearingMode {
  const reference = modes[0].bearing;
  let offset = 0, rate = 0;
  for (let i = 0; i < modes.length; i++) {
    offset += weights[i] * wrapAngle(modes[i].bearing - reference);
    rate += weights[i] * modes[i].rate;
  }
  let tt = 0, tr = 0, rr = 0;
  for (let i = 0; i < modes.length; i++) {
    const db = wrapAngle(modes[i].bearing - reference) - offset, dr = modes[i].rate - rate;
    tt += weights[i] * (modes[i].tt + db * db);
    tr += weights[i] * (modes[i].tr + db * dr);
    rr += weights[i] * (modes[i].rr + dr * dr);
  }
  return { bearing: wrapAngle(reference + offset), rate, tt, tr, rr };
}

/** The IMM prediction to `time`: each model's mixed and predicted estimate and its prior probability. */
function predictBearingFilter(filter: BearingFilter, dt: number): { modes: [BearingMode, BearingMode]; prior: [number, number] } {
  const p = 1 - Math.exp(-dt / SENSOR_TUNING.tracker.bearingModeSwitch_s);
  const [m0, m1] = filter.prob;
  const prior: [number, number] = [m0 * (1 - p) + m1 * p, m0 * p + m1 * (1 - p)];
  const modes = [0, 1].map((j) => {
    const from = j === 0 ? [m0 * (1 - p), m1 * p] : [m0 * p, m1 * (1 - p)];
    const mixed = mixModes(filter.modes, from.map((weight) => weight / Math.max(1e-300, prior[j])));
    return predictMode(mixed, j === 1, dt);
  }) as [BearingMode, BearingMode];
  return { modes, prior };
}

function bearingPrior(track: Track, time: number): { bearing: number; tt: number } {
  const kalman = track.bearingKalman;
  if (kalman !== undefined) {
    // predictKalman, the bearing and its variance only: this runs at every gate and must not allocate.
    const dt = Math.max(0, time - track.lastBearing);
    const f1 = dt, f2 = dt * dt / 2;
    const p = kalman.p;
    const tt = p[0] + 2 * f1 * p[1] + 2 * f2 * p[2] + f1 * f1 * p[4] + 2 * f1 * f2 * p[5] + f2 * f2 * p[8]
      + (passBounds().jerk * dt * f2) ** 2;
    // The gate follows the filter's own error, never wider than its bound.
    return { bearing: wrapAngle(kalman.bearing + kalman.rate * dt + kalman.accel * f2),
      tt: Math.min(tt, (SENSOR_TUNING.tracker.kalman.gateSigma_deg * Math.PI / 180) ** 2) };
  }
  const smoother = track.bearingSmoother;
  if (smoother !== undefined) {
    const dt = Math.max(0, time - track.lastBearing);
    const missed = Math.max(0, dt - SENSOR_TUNING.ir.update_s);
    const turn = passBounds(smoother.rate, smoother.accel).accel * missed * dt / 2;
    return { bearing: wrapAngle(track.bearing + smoother.rate * dt + smoother.accel * dt * dt / 2),
      tt: smoother.predicted * smoother.variance + turn * turn };
  }
  const filter = track.bearingFilter;
  if (filter === undefined) return { bearing: track.bearing, tt: track.errCross ** 2 };
  // predictBearingFilter and mixModes, step for step, into scratch modes: this runs for every
  // bearing-only track at every gate, and must not allocate.
  const dt = Math.max(0, time - track.lastBearing);
  const p = 1 - Math.exp(-dt / SENSOR_TUNING.tracker.bearingModeSwitch_s);
  const [m0, m1] = filter.prob;
  const prior0 = m0 * (1 - p) + m1 * p, prior1 = m0 * p + m1 * (1 - p);
  const [a, b] = filter.modes;
  const steady = predictModeInto(mixInto(a, b, m0 * (1 - p) / Math.max(1e-300, prior0), m1 * p / Math.max(1e-300, prior0), SCRATCH_MIX), false, dt, SCRATCH_STEADY);
  const turning = predictModeInto(mixInto(a, b, m0 * p / Math.max(1e-300, prior1), m1 * (1 - p) / Math.max(1e-300, prior1), SCRATCH_MIX), true, dt, SCRATCH_TURNING);
  const mixed = mixInto(steady, turning, prior0, prior1, SCRATCH_MIX);
  return { bearing: mixed.bearing, tt: mixed.tt };
}

const SCRATCH_MIX: BearingMode = { bearing: 0, rate: 0, tt: 0, tr: 0, rr: 0 };
const SCRATCH_STEADY: BearingMode = { bearing: 0, rate: 0, tt: 0, tr: 0, rr: 0 };
const SCRATCH_TURNING: BearingMode = { bearing: 0, rate: 0, tt: 0, tr: 0, rr: 0 };

/** predictMode into `out` (which must not be `mode`). */
function predictModeInto(mode: BearingMode, turning: boolean, dt: number, out: BearingMode): BearingMode {
  const t = SENSOR_TUNING.tracker;
  if (!turning) {
    out.bearing = mode.bearing; out.rate = 0; out.tt = mode.tt + t.bearingWalkDensity * dt; out.tr = 0; out.rr = 0;
    return out;
  }
  const q = t.bearingAccelDensity;
  out.bearing = wrapAngle(mode.bearing + mode.rate * dt);
  out.rate = mode.rate;
  out.tt = mode.tt + 2 * mode.tr * dt + mode.rr * dt * dt + q * dt ** 3 / 3;
  out.tr = mode.tr + mode.rr * dt + q * dt * dt / 2;
  out.rr = mode.rr + q * dt;
  return out;
}

/** mixModes of two modes into `out` (which may be neither of them only after both are read). */
function mixInto(a: BearingMode, b: BearingMode, w0: number, w1: number, out: BearingMode): BearingMode {
  const reference = a.bearing;
  const da = wrapAngle(a.bearing - reference), db = wrapAngle(b.bearing - reference);
  let offset = 0, rate = 0;
  offset += w0 * da;
  rate += w0 * a.rate;
  offset += w1 * db;
  rate += w1 * b.rate;
  const ea = da - offset, ra = a.rate - rate, eb = db - offset, rb = b.rate - rate;
  let tt = 0, tr = 0, rr = 0;
  tt += w0 * (a.tt + ea * ea);
  tr += w0 * (a.tr + ea * ra);
  rr += w0 * (a.rr + ra * ra);
  tt += w1 * (b.tt + eb * eb);
  tr += w1 * (b.tr + eb * rb);
  rr += w1 * (b.rr + rb * rb);
  out.bearing = wrapAngle(reference + offset); out.rate = rate; out.tt = tt; out.tr = tr; out.rr = rr;
  return out;
}

function applyBearing(track: Track, plot: BearingPlot, time: number, filter = true, attributes = true): void {
  if (track.pos !== null && positionMeaningless(track, plot.origin, time)) dropPosition(track, time);
  if (track.pos !== null) correctAcross(track, plot, time);
  if (track.pos === null) {
    const variance = plot.err ** 2;
    const t = SENSOR_TUNING.tracker;
    if (t.bearingFilter === eBearingFilter.AlphaBetaGamma) { if (filter) smoothBearing(track, plot, time); }
    else if (t.bearingFilter === eBearingFilter.Kalman) { if (filter) kalmanBearing(track, plot, time); }
    else if (track.bearingFilter === undefined) {
      track.bearing = plot.bearing;
      track.errCross = plot.err;
      track.bearingFilter = {
        modes: [
          { bearing: plot.bearing, rate: 0, tt: variance, tr: 0, rr: 0 },
          { bearing: plot.bearing, rate: 0, tt: variance, tr: 0, rr: t.bearingRateSigma0_rads ** 2 },
        ],
        prob: [1 - t.bearingTurningPrior, t.bearingTurningPrior],
      };
    } else if (time > track.lastBearing) {
      const { modes, prior } = predictBearingFilter(track.bearingFilter, time - track.lastBearing);
      const likelihood: number[] = [];
      const updated = modes.map((mode) => {
        const innovation = mode.tt + variance;
        const gainBearing = mode.tt / innovation, gainRate = mode.tr / innovation;
        const residual = wrapAngle(plot.bearing - mode.bearing);
        likelihood.push(Math.exp(-0.5 * residual * residual / innovation) / Math.sqrt(innovation));
        return {
          bearing: wrapAngle(mode.bearing + gainBearing * residual), rate: mode.rate + gainRate * residual,
          tt: (1 - gainBearing) * mode.tt, tr: (1 - gainBearing) * mode.tr, rr: mode.rr - gainRate * mode.tr,
        };
      }) as [BearingMode, BearingMode];
      const w0 = prior[0] * likelihood[0], w1 = prior[1] * likelihood[1];
      // Both models missing by far (an intercept at the gate's edge) keeps the prior weights.
      const prob: [number, number] = w0 + w1 > 0 ? [w0 / (w0 + w1), w1 / (w0 + w1)] : prior;
      // Neither model is ever ruled out for good: the line of sight may start or stop turning.
      const floor = 1e-6;
      track.bearingFilter = { modes: updated, prob: [Math.min(1 - floor, Math.max(floor, prob[0])), Math.min(1 - floor, Math.max(floor, prob[1]))] };
      const combined = mixModes(updated, track.bearingFilter.prob);
      track.bearing = combined.bearing;
      track.errCross = Math.sqrt(combined.tt);
    }
    track.origin = { ...plot.origin };
    if (attributes && plot.kind === eBearingSensor.Esm) track.radial = plot.radial;
  }
  if (attributes && plot.kind === eBearingSensor.Esm) (track.radialObservations ??= {})[eTrackSource.Esm] = { value: plot.radial, time };
  // An intercept several tracks may own steers each of them, but says what it is only of the one
  // it surely came from (`attributedTo`).
  if (attributes && plot.kind === eBearingSensor.Esm && plot.emitter !== 'plume') {
    (track.emitterSeen ??= {})[plot.emitter] = time;
    // The main emitter: what it hunts or hides with; a burst only while nothing else is heard.
    if (track.emitter === undefined || emitterPriority(plot.emitter) >= emitterPriority(track.emitter)) track.emitter = plot.emitter;
    if (plot.params) foldEmitter(track, plot.emitter, plot, time);
  }
  if (plot.kind === eBearingSensor.Ir) {
    foldInfrared(track, plot, time);
    if (track.irAbsence) { track.irAbsence = undefined; track.classified = undefined; }
  }
  if (attributes && plot.broadcastRole) track.broadcastRole = plot.broadcastRole;
  track.lastBearing = time;
  if (track.pos === null) {
    track.bearingScore = track.status === eTrackStatus.Tentative ? 0
      : Math.min(SENSOR_TUNING.tracker.score.max, (track.bearingScore ?? 0) + CONFIRM_SCORE);
  }
  // M of N counts looks: a ship's several tones heard at once are one detection.
  if (track.bearingPlots[track.bearingPlots.length - 1] !== time) remember(track.bearingPlots, time);
  track.lastUpdate = time;
  addSource(track, plot.kind === eBearingSensor.Esm ? eTrackSource.Esm : eTrackSource.Infrared, time);
}

/**
 * The bearing-only alpha-beta-gamma filter (§5.3, `eBearingFilter.AlphaBetaGamma`), the default: a
 * polynomial filter of the bearing, its rate and its acceleration (Brookner, Tracking and Kalman
 * Filtering Made Easy, §1.2–1.3 and §7). Each look corrects the prediction by its miss r:
 * bearing += α·r, rate += β·r/Δt, acceleration += γ·r/Δt².
 *
 * Start: the least-squares fit of every look so far (expanding memory), its degree rising only as
 * far as the looks resolve it. n looks of error σ, Δt apart, give the bearing; the rate to
 * σ·√(12/(n(n² − 1)))/Δt and the acceleration to σ·√(720/(n(n² − 1)(n² − 4)))/Δt². A derivative is
 * estimated once that error is below the steepest pass's (`passBounds`): before, any rate or
 * acceleration the looks suggest is their noise. Gains of the fit of degree 0, 1, 2 at look k
 * (from 0): α = 1/(k + 1); α = 2(2k + 1)/((k + 1)(k + 2)), β = 6/((k + 1)(k + 2));
 * α = 3(3k² + 3k + 2)/((k + 1)(k + 2)(k + 3)), β = 18(2k + 1)/(…), γ = 60/(…).
 *
 * Settled: a fading memory, an exponential moving average whose looks fade by θ = exp(−Δt/τ),
 * τ from the intercept's own error (`smoothingTime`), with the critically damped gains
 * α = 1 − θ³, β = 1.5(1 − θ)²(1 + θ), γ = (1 − θ)³. Each gain is the larger of the two. Several
 * intercepts at one time are one look: only the first moves the state.
 */
function smoothBearing(track: Track, plot: BearingPlot, time: number): void {
  const variance = plot.err ** 2;
  const smoother = track.bearingSmoother;
  if (smoother === undefined) {
    track.bearing = plot.bearing;
    track.errCross = plot.err;
    const fix = track.bearingFix;
    const rate = fix && time - fix.time <= 2 * SENSOR_TUNING.ir.update_s ? fix.rate : 0;
    track.bearingSmoother = { rate, accel: 0, looks: 1, variance, predicted: 2, inflation: 1, innovation: 1 };
    return;
  }
  if (time <= track.lastBearing) return;
  const dt = time - track.lastBearing;
  const n = ++smoother.looks;
  const predicted = wrapAngle(track.bearing + smoother.rate * dt + smoother.accel * dt * dt / 2);
  const innovation = wrapAngle(plot.bearing - predicted);
  const manoeuvre = SENSOR_TUNING.tracker.manoeuvre;
  const innovationVariance = Math.max(1e-18, variance + smoother.predicted * smoother.variance);
  const nis = innovation * innovation / innovationVariance;
  smoother.innovation += (nis - smoother.innovation) * manoeuvre.weight;
  // A sustained excess innovation shortens memory before the contact leaves its gate.
  const response = Math.min(manoeuvre.processScale, Math.max(1, smoother.innovation));
  const memory = smoothingTime(plot.err, smoother.rate, smoother.accel) / Math.cbrt(response);
  const correction = SENSOR_TUNING.tracker.alphaBetaGamma.correctionSigma * Math.sqrt(innovationVariance);
  const residual = Math.max(-correction, Math.min(correction, innovation));
  const weight = 1 / Math.min(n, 1 + memory / dt);
  smoother.variance += (variance - smoother.variance) * weight;
  // Correlated intercepts (IR's moving average, §5.1) repeat their error: N of them are worth
  // N·(1 − ρ)/(1 + ρ) independent ones, ρ = exp(−Δt/τ) for errors alike over τ. The filter's
  // memory is far longer than τ, so its variance grows by (1 + ρ)/(1 − ρ), never past one look's.
  const rho = plot.correlation_s ? Math.exp(-dt / plot.correlation_s) : 0;
  smoother.inflation += ((1 + rho) / (1 - rho) - smoother.inflation) * weight;
  const fit = growingFit(n, Math.sqrt(smoother.inflation * smoother.variance), dt, smoother.rate, smoother.accel);
  const theta = Math.exp(-dt / memory);
  const fade = 1 - theta;
  const alpha = Math.max(1 - theta ** 3, fit.alpha);
  const beta = Math.max(1.5 * fade * fade * (1 + theta), fit.beta);
  const gamma = Math.max(fade ** 3, fit.gamma);
  track.bearing = wrapAngle(predicted + alpha * residual);
  smoother.rate += smoother.accel * dt + beta * residual / dt;
  smoother.accel += gamma * residual / (dt * dt);
  // The filter's bearing variance over one intercept's: the growing fit's at its newest look and one
  // look ahead, or the fading-memory filter's (Brookner's g-h-k variance reduction), the larger.
  const reduction = fade * (19 + 24 * theta + 16 * theta ** 2 + 6 * theta ** 3 + theta ** 4) / (1 + theta) ** 5;
  const inflation = smoother.inflation;
  track.errCross = Math.sqrt(Math.min(1, inflation * Math.max(reduction, fit.alpha)) * smoother.variance);
  smoother.predicted = inflation * Math.max(reduction, fit.predicted);
}

/**
 * The alpha-beta-gamma filter's memory for an intercept of error σ (rad):
 * τ = `alphaBetaGamma.memory`·(σ/j)^⅓, with j the kinematic angular-jerk bound from
 * `passBounds` (rad/s³), not a white-noise spectral density. This dimensional tuning rule
 * follows precise intercepts closely and smooths noisy ones longer; it is not an optimality proof.
 */
function smoothingTime(err: number, rate = 0, accel = 0): number {
  return SENSOR_TUNING.tracker.alphaBetaGamma.memory * Math.cbrt(err / passBounds(rate, accel).jerk);
}

/**
 * The expanding-memory gains of look n (from 1) for the highest degree its looks resolve
 * (`smoothBearing`), and the fit's one-look-ahead variance over one look's.
 */
function growingFit(n: number, err: number, dt: number, rate = 0, accel = 0): { alpha: number; beta: number; gamma: number; predicted: number } {
  const bounds = passBounds(rate, accel);
  const k = n - 1;
  const span = n * (n * n - 1);
  if (n >= 3 && err * Math.sqrt(720 / (span * (n * n - 4))) / (dt * dt) < bounds.accel) {
    const growing = (k + 1) * (k + 2) * (k + 3);
    return { alpha: 3 * (3 * k * k + 3 * k + 2) / growing, beta: 18 * (2 * k + 1) / growing, gamma: 60 / growing,
      predicted: 3 * (3 * n * n + 3 * n + 2) / (n * (n - 1) * (n - 2)) };
  }
  if (err * Math.sqrt(12 / span) / dt < bounds.rate) {
    const growing = (k + 1) * (k + 2);
    return { alpha: 2 * (2 * k + 1) / growing, beta: 6 / growing, gamma: 0, predicted: (4 * n + 2) / (n * (n - 1)) };
  }
  return { alpha: 1 / n, beta: 0, gamma: 0, predicted: 1 / n };
}

/**
 * The steepest line-of-sight motion the bearing Kalman filter follows (`tracker.kalman`): a straight
 * pass at speed v and closest range d turns the bearing at up to v/d, with acceleration up to
 * (3√3/8)(v/d)² and jerk up to 2(v/d)³ (rad/s, rad/s², rad/s³).
 */
function passBounds(observedRate = 0, observedAccel = 0): { rate: number; accel: number; jerk: number } {
  const { passSpeed_kms, passRange_km } = SENSOR_TUNING.tracker.kalman;
  const rate = Math.max(passSpeed_kms / passRange_km, Math.abs(observedRate), Math.sqrt(Math.abs(observedAccel) * 8 / (3 * Math.sqrt(3))));
  return { rate, accel: 3 * Math.sqrt(3) / 8 * rate * rate, jerk: 2 * rate ** 3 };
}

/**
 * The bearing filter predicted `dt` ahead: constant bearing acceleration with a discrete
 * acceleration kick of variance (jerkBound * dt)^2, Q = q * g * g^T. This rank-one model is
 * not the integrated covariance of continuous white jerk.
 */
function predictKalman(kalman: BearingKalman, dt: number): BearingKalman {
  const f = [1, dt, dt * dt / 2, 0, 1, dt, 0, 0, 1];
  const g = [dt * dt / 2, dt, 1];
  const q = (passBounds().jerk * dt) ** 2;
  const fp = [0, 1, 2].flatMap((i) => [0, 1, 2].map((j) => f[3 * i] * kalman.p[j] + f[3 * i + 1] * kalman.p[3 + j] + f[3 * i + 2] * kalman.p[6 + j]));
  const p = [0, 1, 2].flatMap((i) => [0, 1, 2].map((j) => fp[3 * i] * f[3 * j] + fp[3 * i + 1] * f[3 * j + 1] + fp[3 * i + 2] * f[3 * j + 2] + q * g[i] * g[j]));
  return {
    bearing: wrapAngle(kalman.bearing + kalman.rate * dt + kalman.accel * dt * dt / 2),
    rate: kalman.rate + kalman.accel * dt,
    accel: kalman.accel,
    p,
  };
}

/**
 * The bearing-only Kalman filter (§5.3, `eBearingFilter.Kalman`), the alpha-beta-gamma filter's
 * general form: the bearing, its rate and its acceleration, each intercept weighed by its own error
 * (its known variance). Targets have inertia: a new track starts at its intercept with rate and
 * acceleration unknown up to the steepest pass's (`passBounds`), and only the jerk is noise. The
 * gains follow: precise intercepts settle the rate in a few looks, noisy ones barely move it.
 */
function kalmanBearing(track: Track, plot: BearingPlot, time: number): void {
  const variance = plot.err ** 2;
  if (track.bearingKalman === undefined) {
    const bounds = passBounds();
    track.bearingKalman = { bearing: plot.bearing, rate: 0, accel: 0, p: [variance, 0, 0, 0, bounds.rate ** 2, 0, 0, 0, bounds.accel ** 2] };
  } else {
    const dt = Math.max(0, time - track.lastBearing);
    const prior = predictKalman(track.bearingKalman, dt);
    const p = prior.p;
    // Correlated intercepts (IR, §5.1) count as independent ones of variance σ²·(1 + ρ)/(1 − ρ).
    const rho = plot.correlation_s && dt > 0 ? Math.exp(-dt / plot.correlation_s) : 0;
    const innovation = p[0] + variance * (1 + rho) / (1 - rho);
    const gain = [p[0] / innovation, p[3] / innovation, p[6] / innovation];
    const residual = wrapAngle(plot.bearing - prior.bearing);
    track.bearingKalman = {
      bearing: wrapAngle(prior.bearing + gain[0] * residual),
      rate: prior.rate + gain[1] * residual,
      accel: prior.accel + gain[2] * residual,
      p: [0, 1, 2].flatMap((i) => [0, 1, 2].map((j) => p[3 * i + j] - gain[i] * p[j])),
    };
  }
  track.bearing = track.bearingKalman.bearing;
  track.errCross = Math.sqrt(track.bearingKalman.p[0]);
}

/** Main display label: deliberate illumination/noise, then incidental equipment, then brief IFF bursts. */
function emitterPriority(kind: eEmitterKind): number {
  return isBurst(kind) ? 0 : kind === eEmitterKind.Equipment ? 1 : 2;
}

/** A fixed equipment tone joins only its measured frequency gate; no model or installation ID is available. */
function emitterIndex(list: readonly EmitterEstimate[], kind: eEmitterKind, params: MeasuredParams): number {
  if (kind !== eEmitterKind.Equipment) return list.findIndex(emitter => emitter.kind === kind);
  let index = -1;
  let distance: number = SENSOR_TUNING.esm.paramGate;
  list.forEach((emitter, candidate) => {
    if (emitter.kind !== kind) return;
    const d = paramDistance(emitter, params);
    if (d <= distance) { index = candidate; distance = d; }
  });
  return index;
}

/** Fold an intercept's parameters into the track's estimate of that emitter (§5.2.1). */
function foldEmitter(track: Track, kind: eEmitterKind, plot: BearingPlot, time: number): void {
  const list = (track.emitters ??= []);
  const index = emitterIndex(list, kind, plot.params!);
  const folded = foldParams(index >= 0 ? list[index] : undefined, kind, plot.params!, time);
  // Only the latest level is kept: it is what the receiver hears now, not part of the estimate.
  const snr = plot.snr ?? (index >= 0 ? list[index].snr : undefined);
  if (snr !== undefined) folded.snr = snr;
  if (index >= 0) list[index] = folded;
  else list.push(folded);
}

/**
 * Fold an IR look into the track (§5.2): the received intensity smoothed like the bearing; with a
 * range, the radiant intensity, (R / R_ir)² times the received; the spectrum of a bright look.
 */
function foldInfrared(track: Track, plot: BearingPlot, time: number): void {
  if (plot.intensity === undefined) return;
  const gain = 1 - Math.exp(-Math.max(SENSOR_TUNING.ir.update_s, time - (track.sourceSeen[eTrackSource.Infrared] ?? -Infinity)) / SENSOR_TUNING.ir.smoothing_s);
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
  if ((plot.spectral === eSpectralClass.Ntr || plot.spectral === eSpectralClass.Fusion || plot.spectral === eSpectralClass.Chemical)
    && (plot.snr ?? 0) >= SENSOR_TUNING.ir.spectralSnr) track.plumeAt = time;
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
  const fix = track.bearingFix;
  const age = fix ? time - fix.time : Infinity;
  track.bearing = fix && age <= 2 * SENSOR_TUNING.ir.update_s
    ? wrapAngle(fix.bearing + fix.rate * age) : Math.atan2(line.y, line.x);
  track.errCross = fix && age <= 2 * SENSOR_TUNING.ir.update_s
    ? Math.hypot(fix.err, fix.rateError * age) : Math.min(Math.PI / 2, trackUncertainty(track, time) / range);
  track.bearingFilter = undefined;
  track.bearingSmoother = undefined;
  track.bearingKalman = undefined;
  track.pos = null;
  track.vel = { x: 0, y: 0 };
  track.cov = { pp: 0, pv: 0, vv: 0 };
  track.bias = undefined;
  track.shown = undefined;
  track.bearingPlots = [];
  track.glow = track.status === eTrackStatus.Tentative ? 0 : 1;
  track.glowAt = time;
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
  const tau = plot.kind === eBearingSensor.Esm ? SENSOR_TUNING.esm.smoothing_s : SENSOR_TUNING.ir.smoothing_s;
  const smoothing = 1 - Math.exp(-Math.max(0, time - track.lastBearing) / tau);
  track.pos = add(track.pos!, scale(normal, Math.min(kalman, smoothing) * across));
}

/** The detector threshold every look is held to. */
const THRESHOLD = thresholdFor(SENSOR_TUNING.radar.pfa);

/** A detection probability for one channel's predicted signal. */
function expectedPd(snr: number): number {
  return Math.min(0.99, detectionProbability(Math.max(0, snr), THRESHOLD));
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

/** Active radar reports receiver RV; PCL already supplies its measured world-velocity component. */
function velocityObservation(plot: RadarPlot, ownVel: Vec2): VelocityProjection | undefined {
  if (plot.velocityProjection) return plot.velocityProjection;
  if (plot.kind !== eRangeSensor.Radar || plot.radial === undefined || plot.errRadial === undefined) return undefined;
  const axis = fromAngle(plot.bearing);
  return { axis, value: plot.radial + ownVel.x * axis.x + ownVel.y * axis.y, error: plot.errRadial };
}

/** Predictions live only through an unchanged batch's pair search, before any hit is applied. */
interface GatePrediction {
  prior: Track['cov'];
  position: Vec2;
}

function gatePrediction(track: Track, time: number): GatePrediction {
  const dt = Math.max(0, time - track.lastRange);
  return { prior: predictTrack(track, dt), position: { x: track.pos!.x + track.vel.x * dt, y: track.pos!.y + track.vel.y * dt } };
}

/** One plot's geometry is shared by every candidate track in the batch. */
interface GateObservation {
  axis: Vec2;
  velocity: VelocityProjection | undefined;
}

function gateObservation(plot: RadarPlot, ownVel: Vec2): GateObservation {
  return { axis: fromAngle(plot.bearing), velocity: velocityObservation(plot, ownVel) };
}

/**
 * Does the plot fall in the track's gates (§7.1)? Position: the Mahalanobis distance of the plot
 * from the prediction, along and across the line of sight, with the filter's predicted variance
 * plus the plot's. Doppler: the measured radial velocity against the last one, carried to now
 * with our own velocity and widened by what the contact could have changed since.
 */
function gate(track: Track, plot: RadarPlot, time: number, prediction: GatePrediction, observed: GateObservation): Gate | null {
  const t = SENSOR_TUNING.tracker;
  const prior = prediction.prior;
  const rx = plot.pos.x - prediction.position.x, ry = plot.pos.y - prediction.position.y;
  const u = observed.axis;
  const along = rx * u.x + ry * u.y;
  const across = ry * u.x - rx * u.y;
  const sa = prior.pp + plot.errAlong ** 2;
  const sc = prior.pp + plot.errCross ** 2;
  const position = along * along / sa + across * across / sc;
  if (position > t.gatePosition) return null;
  let doppler = 0;
  const observation = observed.velocity;
  const previous = track.velocityProjection ?? (track.radialWorld === undefined ? undefined : {
    axis: fromAngle(track.radialBearing ?? plot.bearing), value: track.radialWorld,
    error: track.radialErr ?? 0, time: track.lastRange,
  });
  if (observation && previous) {
    const age = Math.max(0, time - previous.time);
    const turn = Math.hypot(observation.axis.x - previous.axis.x, observation.axis.y - previous.axis.y);
    const drift = Math.min(t.manoeuvreSigma_kms2 * age, t.unseenSpeedChange_kms);
    const speed = Math.max(t.unobservedSpeedSigma_kms, length(track.vel) + 3 * Math.sqrt(2 * prior.vv),
      Math.abs(observation.value), Math.abs(previous.value));
    const variance = observation.error ** 2 + previous.error ** 2 + drift ** 2 + (turn * speed) ** 2;
    doppler = (observation.value - previous.value) ** 2 / Math.max(variance, 1e-12);
    if (doppler > t.gateRadial ** 2) return null;
  }
  return { d2: position + doppler, position, logArea: Math.log(2 * Math.PI * Math.sqrt(sa * sc)) };
}

/**
 * The bearing of a track from `origin` now and its one-sigma, radians: a ranged track's predicted
 * position with its uncertainty across the line of sight, or a bearing-only track's own bearing.
 */
/**
 * Predicted bearings memoised for one pass over unchanged tracks (one origin, one time): gating
 * many intercepts against many tracks needs each track's prediction once, not once per intercept.
 * Whoever updates a track within the pass deletes its entry.
 */
export type BearingCache = Map<Track, { x: number; y: number; bearing: number; sigma: number }>;

function cachedBearing(track: Track, origin: Vec2, time: number, cache: BearingCache | undefined): { bearing: number; sigma: number } {
  if (!cache) return predictedBearing(track, origin, time);
  const hit = cache.get(track);
  if (hit && hit.x === origin.x && hit.y === origin.y) return hit;
  const predicted = predictedBearing(track, origin, time);
  cache.set(track, { x: origin.x, y: origin.y, ...predicted });
  return predicted;
}

function predictedBearing(track: Track, origin: Vec2, time: number): { bearing: number; sigma: number } {
  if (track.pos === null) {
    const prior = bearingPrior(track, time);
    return { bearing: prior.bearing, sigma: Math.min(Math.PI, Math.sqrt(prior.tt)) };
  }
  const fix = track.bearingFix;
  const age = fix ? Math.max(0, time - fix.time) : Infinity;
  if (fix && time - track.lastRange > SENSOR_TUNING.tracker.coast_s && age <= 2 * SENSOR_TUNING.ir.update_s) {
    return { bearing: wrapAngle(fix.bearing + fix.rate * age), sigma: Math.hypot(fix.err, fix.rateError * age) };
  }
  const { position: at, prior } = gatePrediction(track, time);
  const range = Math.max(1, Math.hypot(at.x - origin.x, at.y - origin.y));
  const bearing = Math.atan2(at.y - origin.y, at.x - origin.x);
  const along = Math.sin(bearing - track.bearing) ** 2;
  const variance = track.errAlong ** 2 * along + track.errCross ** 2 * (1 - along)
    + Math.max(0, prior.pp - track.cov.pp);
  // PCL delay uncertainty is mostly along the ray, not uncertainty about its measured bearing.
  return { bearing, sigma: Math.min(Math.PI, Math.sqrt(variance) / range) };
}

/**
 * Whether an object at `at` lies in the track's gate seen from `origin` (§7.3): within the position
 * gate around the predicted position of a ranged track, within the bearing gate of a bearing-only
 * one. It joins what a reply or a burst tells about a place (an IFF answer) to the track.
 */
export function inTrackGate(track: Track, origin: Vec2, at: Vec2, time: number): boolean {
  if (track.pos === null) {
    const bearing = Math.atan2(at.y - origin.y, at.x - origin.x);
    const predicted = predictedBearing(track, origin, time);
    return wrapAngle(bearing - predicted.bearing) ** 2 / Math.max(1e-12, predicted.sigma ** 2) <= SENSOR_TUNING.esm.bearingGate;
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
/**
 * The held tracks `accept` admits with their predicted bearings from `origin`: for many bearing
 * queries (`onBearing`) against tracks that do not change in between. Same order, same gates as
 * tracksOnBearing.
 */
export interface BearingCandidate { track: Track; bearing: number; sigma: number }

export function bearingCandidates(tracks: readonly Track[], origin: Vec2, time: number, accept: (track: Track) => boolean = () => true): BearingCandidate[] {
  const out: BearingCandidate[] = [];
  for (const track of tracks) {
    if (track.status === eTrackStatus.Lost || track.status === eTrackStatus.Tentative || !accept(track)) continue;
    const predicted = predictedBearing(track, origin, time);
    out.push({ track, bearing: predicted.bearing, sigma: predicted.sigma });
  }
  return out;
}

/** tracksOnBearing over prepared candidates. */
export function onBearing(candidates: readonly BearingCandidate[], bearing: number, err: number): Track[] {
  const out: Track[] = [];
  for (const candidate of candidates) {
    const d2 = wrapAngle(bearing - candidate.bearing) ** 2 / Math.max(1e-12, err * err + candidate.sigma ** 2);
    if (d2 <= SENSOR_TUNING.esm.bearingGate) out.push(candidate.track);
  }
  return out;
}

export function tracksOnBearing(tracks: readonly Track[], origin: Vec2, bearing: number, err: number, time: number,
  accept: (track: Track) => boolean = () => true, cache?: BearingCache): Track[] {
  const out: Track[] = [];
  for (const track of tracks) {
    if (track.status === eTrackStatus.Lost || track.status === eTrackStatus.Tentative || !accept(track)) continue;
    const predicted = cachedBearing(track, origin, time, cache);
    const d2 = wrapAngle(bearing - predicted.bearing) ** 2 / Math.max(1e-12, err * err + predicted.sigma ** 2);
    if (d2 <= SENSOR_TUNING.esm.bearingGate) out.push(track);
  }
  return out;
}

function spectralGroup(spectral: eSpectralClass): eSpectralGroup {
  return spectral === eSpectralClass.Chemical ? eSpectralGroup.Motor : spectral === eSpectralClass.Flare ? eSpectralGroup.Flare : eSpectralGroup.Ship;
}

/** The spectral group the track's bright IR looks agree on, if they do (seven in ten of at least three). */
export function firmSpectrum(track: Track): eSpectralGroup | undefined {
  if (!track.spectra) return undefined;
  const groups: Record<eSpectralGroup, number> = { ship: 0, motor: 0, flare: 0 };
  let total = 0;
  for (const [spectral, count] of Object.entries(track.spectra) as [eSpectralClass, number][]) {
    groups[spectralGroup(spectral)] += count;
    total += count;
  }
  if (total < 3) return undefined;
  const best = (Object.keys(groups) as eSpectralGroup[]).reduce((x, y) => (groups[y] > groups[x] ? y : x));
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
  if (plot.kind === eBearingSensor.Esm) {
    if (track.silent) return false;
    // A newly heard module can add a different tone to the same hull; it is not a changed radar.
    if (plot.emitter === eEmitterKind.Equipment) return true;
    const estimate = plot.params && track.emitters?.find((emitter) => emitter.kind === plot.emitter);
    return !estimate || paramDistance(estimate, plot.params!) <= SENSOR_TUNING.esm.paramGate;
  }
  if (!readsSpectrum(plot)) return true;
  const firm = firmSpectrum(track);
  return firm === undefined || firm === spectralGroup(plot.spectral!);
}

/** The intercept's normalised bearing distance from a track, d² (one degree of freedom). */
function bearingDistance(track: Track, plot: BearingPlot, time: number, cache?: BearingCache): number {
  const predicted = cachedBearing(track, plot.origin, time, cache);
  return wrapAngle(plot.bearing - predicted.bearing) ** 2 / Math.max(1e-12, plot.err ** 2 + predicted.sigma ** 2);
}

/** The new-source term of an ESM intercept's gain, ln(Pd·N(Δθ; S) / β), with Pd 1 (ESM hears a steady emitter on every look). */
function esmBearingGain(d2: number, variance: number): number {
  return -d2 / 2 - 0.5 * Math.log(2 * Math.PI * variance) - Math.log(esmNewSourceDensity());
}

/** An ESM intercept's strength against a contact's expected one (`esmAmplitudeRatio`); 0 when nothing is known of it. */
function amplitudeGain(plot: BearingPlot, shift: AmplitudeShift | undefined, receiver: number): number {
  if (!shift || plot.emitter === 'plume' || !(plot.snr! > 0)) return 0;
  return esmAmplitudeRatio(plot.emitter, Math.log(plot.snr!), shift, receiver);
}

/**
 * Where a track's contact would be heard: from its range. A track with no range says nothing of
 * how loud its contact is (several ships on one bearing are one group track until resolved).
 */
function trackShift(track: Track, plot: BearingPlot, time: number, receiver: number): AmplitudeShift | undefined {
  if (track.pos === null) return undefined;
  const { position: at, prior } = gatePrediction(track, time);
  return rangeShift(Math.hypot(at.x - plot.origin.x, at.y - plot.origin.y), Math.sqrt(prior.pp), receiver);
}

/**
 * What an ESM intercept adds to a track's likelihood over another source's (§7.1), as a radar plot
 * does (`scoreGain`): ln(Pd·N(Δθ; S) / β) with β the new sources per radian
 * (`esmNewSourceDensity`), plus how much likelier the intercept's strength is from the track's
 * contact than from another source (`esmAmplitudeRatio`), the contact placed by its range or by
 * what it was heard sending. A near track, its bearing still uncertain, would otherwise gather a
 * faint far emitter on the same line of sight; its own emitters would be heard far louder.
 */
function esmGain(track: Track, plot: BearingPlot, time: number, cache: BearingCache, receiver: number): number {
  const predicted = cachedBearing(track, plot.origin, time, cache);
  const variance = Math.max(1e-12, plot.err ** 2 + predicted.sigma ** 2);
  const d2 = wrapAngle(plot.bearing - predicted.bearing) ** 2 / variance;
  return esmBearingGain(d2, variance) + amplitudeGain(plot, trackShift(track, plot, time, receiver), receiver);
}

/** Does this intercept fit the track: in its gate, compatible, and for ESM likelier its contact's than another source's? */
function fits(track: Track, plot: BearingPlot, time: number, cache: BearingCache, receiver: number, gate: number): boolean {
  if (bearingDistance(track, plot, time, cache) > gate || !compatible(track, plot)) return false;
  return plot.kind !== eBearingSensor.Esm || esmGain(track, plot, time, cache, receiver) > 0;
}

/** Does an intercept no track took belong with a new cluster's? By bearing, as a track with no range takes it. */
function joinsCluster(members: readonly BearingPlot[], plot: BearingPlot, _time: number, _receiver: number, gate: number): boolean {
  const first = members[0];
  const variance = Math.max(1e-12, plot.err ** 2 + first.err ** 2);
  const d2 = wrapAngle(plot.bearing - first.bearing) ** 2 / variance;
  if (d2 > gate) return false;
  return plot.kind !== eBearingSensor.Esm || esmBearingGain(d2, variance) > 0;
}

/**
 * Kept for `eBearingTracking.NearestNeighbour` (the default is `associateCentroids`).
 * Bearings join tracks by gates (§5.3): an intercept is tested against every live track by its
 * bearing and its compatibility, the tracks the CMS holds first, then the coasting ones, and only
 * then the tentative ones (track maintenance before initiation, Blackman and Popoli §6): a stray
 * intercept just outside a track's gate may start a tentative track, but never takes the
 * intercepts that follow from the track it strayed from. An unheard bearing's gate widens as its
 * line of sight could have turned: a coasting track, or a bearing-only one whose predicted error
 * has grown past `bearingMemoryWiden` times its last, is a memory, and does not make a track held
 * now ambiguous. Within a stage the pairs go cheapest first, as ranged plots do (`associate`):
 * on a crowded bearing the nearest track takes the intercept and the others are marked
 * ambiguous; a track takes one IR intercept per look. What none takes starts a new bearing-only
 * track, in the order heard, so a transmitting ship's several emitters gather on one track.
 * Returns the tracks updated.
 */
function associateBearings(tracker: Tracker, plots: readonly BearingPlot[], time: number, receiver = 1): Set<Track> {
  const gate = SENSOR_TUNING.esm.bearingGate;
  const cache: BearingCache = new Map();
  const updated = new Set<Track>();
  // applyBearing changes evidence/geometry, never status. Keep original order within each
  // stage, and append newly created tentative tracks so later intercepts can use them.
  const held: Track[] = [], coasting: Track[] = [], tentative: Track[] = [];
  const widen = SENSOR_TUNING.tracker.bearingMemoryWiden;
  const heldNow = (track: Track) => track.pos !== null || Math.sqrt(bearingPrior(track, time).tt) <= widen * track.errCross;
  for (const track of tracker.tracks) {
    if (track.status === eTrackStatus.Confirmed && heldNow(track)) held.push(track);
    else if (track.status === eTrackStatus.Confirmed) coasting.push(track);
    else if (track.status === eTrackStatus.Coasting) coasting.push(track);
    else if (track.status === eTrackStatus.Tentative) tentative.push(track);
  }
  const taken = new Array<boolean>(plots.length).fill(false);
  // A ship shows one heat source: a track takes one IR intercept per look. Its several emitters
  // may all be heard at once, so ESM intercepts are not limited.
  const irBusy = new Set<Track>();
  const take = (track: Track, index: number) => {
    taken[index] = true;
    if (plots[index].kind === eBearingSensor.Ir) irBusy.add(track);
    applyBearing(track, plots[index], time);
    cache.delete(track);
    updated.add(track);
  };
  // Greedy nearest-pair assignment within each stage, as for ranged plots (`associate`): every pair in
  // the gates, cheapest first, the CMS's held tracks before coasting ones and those before
  // tentative ones (track maintenance before initiation, Blackman and Popoli §6).
  for (const stage of [held, coasting, tentative]) {
    const pairs: { index: number; track: Track; cost: number }[] = [];
    plots.forEach((plot, index) => {
      if (taken[index]) return;
      let fitting = 0;
      for (const track of stage) {
        const predicted = cachedBearing(track, plot.origin, time, cache);
        const variance = Math.max(1e-12, plot.err ** 2 + predicted.sigma ** 2);
        const d2 = wrapAngle(plot.bearing - predicted.bearing) ** 2 / variance;
        if (d2 > gate || !compatible(track, plot)) continue;
        if (plot.kind === eBearingSensor.Esm && esmGain(track, plot, time, cache, receiver) <= 0) continue;
        fitting++;
        pairs.push({ index, track, cost: d2 + Math.log(variance) });
      }
      // A crowded bearing: the nearest takes the intercept, and the others are marked.
      if (fitting > 1) for (const pair of pairs) if (pair.index === index) pair.track.ambiguousAt = time;
    });
    pairs.sort((a, b) => a.cost - b.cost);
    for (const pair of pairs) {
      if (taken[pair.index] || (plots[pair.index].kind === eBearingSensor.Ir && irBusy.has(pair.track))) continue;
      take(pair.track, pair.index);
    }
  }
  // What no track took starts one, in the order heard, so a new ship's several emitters gather on
  // the first of them.
  const fresh: Track[] = [];
  plots.forEach((plot, index) => {
    if (taken[index]) return;
    const joins = fresh.find((track) => !(plot.kind === eBearingSensor.Ir && irBusy.has(track))
      && fits(track, plot, time, cache, receiver, gate));
    if (joins) { take(joins, index); return; }
    const track = newTrack(tracker, plot.objectId, time, plot.origin);
    fresh.push(track);
    take(track, index);
  });
  return updated;
}

/**
 * Gated centroid tracking of bearings (§5.3, `eBearingTracking.Centroid`, the default; the kept
 * nearest-neighbour method is `associateBearings`). Each sensor's look is taken on its own. Every
 * live track (held ones first, tentative ones from what those left) gathers each intercept in its
 * gate whose parameters or spectrum fit and, for ESM, that a held track's contact explains better
 * than another source does (`esmGain`), and its filter
 * takes their SNR-weighted centroid once: an intercept in two gates feeds both, so sources the
 * sensor measures no better than their spacing pull their tracks together instead of swapping
 * intercepts between them, and tracks fed by the same intercepts are one group (`mergeBearingGroups`). Intercepts in no gate
 * gather the same way into new tracks. Returns which sensors detected each track on this look.
 */
interface BearingAssociations {
  detected: Map<Track, Set<eBearingSensor>>;
  look: Map<Track, BearingPlot[]>;
}

function associateCentroids(tracker: Tracker, plots: readonly BearingPlot[], time: number, receiver = 1): BearingAssociations {
  const gate = SENSOR_TUNING.tracker.centroid.gate;
  const detected = new Map<Track, Set<eBearingSensor>>();
  const live = tracker.tracks.filter((track) => track.status !== eTrackStatus.Lost);
  // Correlated IR can have prediction variance above one look's even on a held track.
  // That uncertainty must not demote it behind a stray tentative contact.
  const young = (track: Track) => track.status === eTrackStatus.Tentative;
  // What each track took on this look from every sensor: groups are judged on all of it, and the
  // filter takes all of it as one bearing (`applyLook`).
  const look = new Map<Track, BearingPlot[]>();
  const centroids = new Map<Track, Centroid[]>();
  for (const sensor of [eBearingSensor.Esm, eBearingSensor.Ir]) {
    const heard = plots.filter((plot) => plot.kind === sensor);
    if (heard.length === 0) continue;
    const cache: BearingCache = new Map();
    // Every gate is judged against the predictions before this look, then the tracks are updated.
    // Held tracks gather every intercept in their gates first (maintenance before initiation): a
    // new track, its bearing rate still unknown, has a wide gate and must not draw in a held one's.
    const gathered = new Map<Track, BearingPlot[]>();
    const born = new Set<Track>();
    const taken = new Set<BearingPlot>();
    for (const track of live) {
      if (young(track)) continue;
      const inGate = heard.filter((plot) => fits(track, plot, time, cache, receiver, gate));
      if (inGate.length === 0) continue;
      gathered.set(track, inGate);
      for (const plot of inGate) taken.add(plot);
    }
    // What no held gate took gathers into clusters: each intercept joins the first cluster whose
    // first intercept it fits (a hull's several tones are one cluster).
    const clusters: BearingPlot[][] = [];
    for (const plot of heard) {
      if (taken.has(plot)) continue;
      const cluster = clusters.find((members) => joinsCluster(members, plot, time, receiver, gate));
      if (cluster) cluster.push(plot);
      else clusters.push([plot]);
    }
    // Initiation pairs clusters to tentative tracks one to one, nearest first: a young track has
    // seen too little to be a group, and two clusters on one look are two contacts until shown
    // otherwise. A cluster no tentative track takes starts a new one.
    const strongestOf = (members: readonly BearingPlot[]) => members.reduce((best, plot) => (plot.snr ?? 0) > (best.snr ?? 0) ? plot : best);
    const pairs: { track: Track; cluster: BearingPlot[]; d: number }[] = [];
    for (const track of live) {
      if (!young(track)) continue;
      for (const cluster of clusters) {
        const lead = strongestOf(cluster);
        if (!fits(track, lead, time, cache, receiver, gate)) continue;
        pairs.push({ track, cluster, d: bearingDistance(track, lead, time, cache) });
      }
    }
    pairs.sort((a, b) => a.d - b.d);
    const paired = new Set<BearingPlot[]>();
    for (const { track, cluster } of pairs) {
      if (gathered.has(track) || paired.has(cluster)) continue;
      gathered.set(track, cluster);
      paired.add(cluster);
    }
    for (const cluster of clusters) {
      if (paired.has(cluster)) continue;
      const strongest = strongestOf(cluster);
      const track = newTrack(tracker, strongest.objectId, time, strongest.origin);
      // Later channels on this same look may initiate this contact too. Give them the measured
      // gate now; applyLook still initializes the filter just once from all gathered channels.
      track.bearing = strongest.bearing;
      track.errCross = strongest.err;
      live.push(track);
      born.add(track);
      gathered.set(track, cluster);
    }
    const attributed = sensor === eBearingSensor.Esm ? attributedTo(gathered, born, time, cache, receiver) : undefined;
    // An intercept in several gates came from one source: it is shared out by how likely it is
    // each track's, N(Δθ; S) from the track's prediction, over all the tracks that took it.
    // These are local shared-likelihood weights, not joint-event JPDA. A track born on this look has no
    // prediction yet and owns what it took.
    const likelihood = new Map<Track, number[]>();
    const total = new Map<BearingPlot, number>();
    for (const [track, members] of gathered) {
      const values = members.map((plot) => {
        if (born.has(track)) return 1;
        const predicted = cachedBearing(track, plot.origin, time, cache);
        const variance = Math.max(1e-12, plot.err ** 2 + predicted.sigma ** 2);
        return Math.exp(-(wrapAngle(plot.bearing - predicted.bearing) ** 2) / variance / 2) / Math.sqrt(variance);
      });
      likelihood.set(track, values);
      members.forEach((plot, i) => total.set(plot, (total.get(plot) ?? 0) + values[i]));
    }
    for (const [track, members] of gathered) {
      const shares = likelihood.get(track)!.map((value, i) => value / Math.max(1e-300, total.get(members[i])!));
      (centroids.get(track) ?? centroids.set(track, []).get(track)!).push(centroidOf(members, shares, attributed?.get(track)));
      (detected.get(track) ?? detected.set(track, new Set()).get(track)!).add(sensor);
      (look.get(track) ?? look.set(track, []).get(track)!).push(...members);
    }
  }
  for (const [track, parts] of centroids) applyLook(tracker, track, parts, time);
  return { detected, look };
}

/**
 * Which track each ESM intercept of a look says what it is of: an intercept in several held gates
 * came from one source, so its emitter joins only the track that explains it best (`esmGain`);
 * the others still steer by its bearing (the centroid).
 */
function attributedTo(gathered: ReadonlyMap<Track, readonly BearingPlot[]>, born: ReadonlySet<Track>, time: number, cache: BearingCache, receiver: number): Map<Track, Set<BearingPlot>> {
  const best = new Map<BearingPlot, { track: Track; gain: number; total: number }>();
  for (const [track, members] of gathered) {
    for (const plot of members) {
      if (born.has(track)) {
        best.set(plot, { track, gain: 0, total: 1 });
        continue;
      }
      const gain = esmGain(track, plot, time, cache, receiver);
      const held = best.get(plot);
      if (!held) best.set(plot, { track, gain, total: 1 + Math.exp(-gain) });
      else if (gain > held.gain) best.set(plot, { track, gain, total: 1 + held.total * Math.exp(held.gain - gain) });
      else held.total += Math.exp(gain - held.gain);
    }
  }
  const owned = new Map<Track, Set<BearingPlot>>();
  for (const track of gathered.keys()) owned.set(track, new Set());
  for (const [plot, { track, total }] of best) {
    if (1 / total >= SENSOR_TUNING.classifier.firm) owned.get(track)!.add(plot);
  }
  return owned;
}

/** One sensor's intercepts in a track's gate on one look, and the ones it may take attributes from. */
interface Centroid {
  members: readonly BearingPlot[];
  strongest: BearingPlot;
  /** The SNR-weighted centroid of their bearings and their weighted mean error, rad. */
  bearing: number;
  err: number;
  /** How much of what it gathered is this track's, 0–1 (shared intercepts count in part). */
  share: number;
  owns: (plot: BearingPlot) => boolean;
}

/**
 * One sensor's intercepts in a track's gate as one measurement (§5.3): the centroid of their
 * bearings, each weighted by its share of the intercept (the track's part of it) over its variance.
 * Its error is their weighted mean error: one receiver's look errs alike on every intercept (a
 * hull's ten tones are not ten independent bearings). `share` is the weighted mean share: how much
 * of what it gathered is this track's. The strongest carries the attributes.
 */
function centroidOf(members: readonly BearingPlot[], shares: readonly number[], attributed?: ReadonlySet<BearingPlot>): Centroid {
  const strongest = members.reduce((best, plot) => (plot.snr ?? 0) > (best.snr ?? 0) ? plot : best);
  const precision = members.map((plot) => 1 / Math.max(1e-18, plot.err ** 2));
  const weights = precision.map((p, i) => p * shares[i]);
  const total = Math.max(1e-300, weights.reduce((sum, weight) => sum + weight, 0));
  let offset = 0;
  let err = 0;
  members.forEach((plot, i) => {
    offset += weights[i] * wrapAngle(plot.bearing - strongest.bearing);
    err += weights[i] * plot.err;
  });
  const share = total / precision.reduce((sum, p) => sum + p, 0);
  return { members, strongest, bearing: wrapAngle(strongest.bearing + offset / total), err: err / total, share,
    owns: (plot) => !attributed || attributed.has(plot) };
}

/**
 * A track's look from every sensor (§5.3). A bearing-only track's filter takes one bearing: the
 * sensors' centroids weighted by 1/σ², so the finer measurement steers whichever sensor gave it
 * (two ships one wide ESM centroid holds together and a finer IRST look resolves are not dragged
 * onto each other). The strongest intercept of each sensor carries its attributes (the IR intensity
 * and spectrum, the truth tag: the finest sensor's), and every ESM intercept's emitter is folded
 * in, as one hull's several tones are. A track with a range corrects its position by each sensor's
 * centroid in turn.
 */
function applyLook(tracker: Tracker, track: Track, parts: readonly Centroid[], time: number): void {
  const finest = parts.reduce((best, part) => part.err ** 2 / part.share < best.err ** 2 / best.share ? part : best);
  let weight = 0;
  let offset = 0;
  for (const part of parts) {
    const w = part.share / Math.max(1e-18, part.err ** 2);
    weight += w;
    offset += w * wrapAngle(part.bearing - finest.bearing);
  }
  const joint = { ...finest.strongest, bearing: wrapAngle(finest.bearing + offset / weight), err: 1 / Math.sqrt(weight) };
  if (track.pos !== null) {
    const before = track.bearingFix;
    const dt = before ? time - before.time : 0;
    track.bearingFix = {
      bearing: joint.bearing, err: joint.err, time, origin: { ...joint.origin },
      rate: before && dt > 0 ? wrapAngle(joint.bearing - before.bearing) / dt : 0,
      rateError: before && dt > 0 ? Math.hypot(joint.err, before.err) / dt : passBounds().rate,
    };
    if (positionMeaningless(track, joint.origin, time)
      || (track.acquiring && (time - track.lastRange > SENSOR_TUNING.tracker.coast_s || (track.score ?? 0) < DROP_SCORE))) {
      dropPosition(track, time);
    }
  }
  if (track.pos !== null) {
    for (const part of parts) {
      applyBearing(track, { ...part.strongest, bearing: part.bearing, err: part.err }, time, true, part.owns(part.strongest));
      for (const plot of part.members) {
        if (plot !== part.strongest && plot.kind === eBearingSensor.Esm && part.owns(plot)) applyBearing(track, plot, time, false);
      }
    }
    return;
  }
  applyBearing(track, joint, time, true, finest.owns(finest.strongest));
  // The truth tag of a bearing-only track follows the source that dominates its centroid.
  tracker.tag(track, finest.strongest.objectId);
  // At the same time the filter is not stepped again: these add only what was heard.
  for (const part of parts) {
    for (const plot of part.members) {
      if (plot === finest.strongest || (plot.kind === eBearingSensor.Ir && plot !== part.strongest)) continue;
      applyBearing(track, plot, time, false, part.owns(plot));
    }
  }
}

/**
 * Group tracking (§5.3, `eBearingTracking.Centroid`): tracks whose gates take the same intercepts
 * are one group, as their gates overlap. When `centroid.share` of the intercepts each of two
 * bearing-only tracks took on this look are the same, the two merge: the older carries on with
 * its own filter, number and bearing, at the brighter glow, and the other's evidence folds in
 * (`fuse`). A group
 * splits by itself: intercepts that leave its gate start a new track.
 */
function mergeBearingGroups(tracker: Tracker, gathered: ReadonlyMap<Track, readonly BearingPlot[]>): void {
  const share = SENSOR_TUNING.tracker.centroid.share;
  const groups = [...gathered].filter(([track]) => track.pos === null && track.status !== eTrackStatus.Lost
    && tracker.byNumber.get(track.number) === track).sort(([a], [b]) => identityPriority(tracker, a, b));
  if (groups.length < 2) return;
  const plotSets: (Set<BearingPlot> | undefined)[] = [];
  const gone = new Set<Track>();
  for (let i = 0; i < groups.length; i++) {
    for (let j = i + 1; j < groups.length; j++) {
      const [a, plotsA] = groups[i], [b, plotsB] = groups[j];
      if (gone.has(a) || gone.has(b) || !canFuse(tracker, a, b)) continue;
      // One look's shared gates may be chance: two tracks of one source, fed the same intercepts,
      // converge onto one bearing; two sources keep their gap. They are one only when their
      // bearings agree within one standard error of the difference.
      if (wrapAngle(a.bearing - b.bearing) ** 2 > a.errCross ** 2 + b.errCross ** 2) continue;
      // Count A's entries in order, including repeats; only membership in B is deduplicated.
      const plotsOfB = plotSets[j] ??= new Set(plotsB);
      let common = 0;
      for (const plot of plotsA) if (plotsOfB.has(plot)) common++;
      if (common < share * Math.max(plotsA.length, plotsB.length)) continue;
      // The older track carries on, its number on its own bearing: a number never moves to another.
      const [keep, drop] = identityPriority(tracker, a, b) <= 0 ? [a, b] : [b, a];
      for (const t of drop.bearingPlots) if (!keep.bearingPlots.includes(t)) keep.bearingPlots.push(t);
      keep.bearingPlots.sort((x, y) => x - y);
      // The survivor's filter stands at its own last bearing.
      const lastBearing = keep.lastBearing;
      const glow = Math.max(keep.glow ?? 0, drop.glow ?? 0);
      fuse(tracker, keep, drop);
      keep.lastBearing = lastBearing;
      keep.glow = glow;
      gone.add(drop);
    }
  }
}

/**
 * The glow of bearing-only tracks (§5.3, `eBearingTracking.Centroid`), as a phosphor's: it fades
 * with the slowest of the track's sensors' `decay_s` (one seen before by no sensor, as a ranged
 * track turned bearing-only, starts lit), and each sensor that detected it on this look adds
 * `attack` of what is left. Its status follows in the tracker's ageing.
 */
function glowBearingTracks(tracker: Tracker, detected: ReadonlyMap<Track, ReadonlySet<eBearingSensor>>, time: number): void {
  const c = SENSOR_TUNING.tracker.centroid;
  for (const track of tracker.tracks) {
    if (track.pos !== null || track.status === eTrackStatus.Lost) continue;
    if (track.glow === undefined) track.glow = track.status === eTrackStatus.Tentative ? 0 : 1;
    const decay = Math.max(track.sourceSeen[eTrackSource.Esm] !== undefined ? c.decay_s[eBearingSensor.Esm] : 0,
      track.sourceSeen[eTrackSource.Infrared] !== undefined ? c.decay_s[eBearingSensor.Ir] : 0) || c.decay_s[eBearingSensor.Ir];
    track.glow *= Math.exp(-Math.max(0, time - (track.glowAt ?? time)) / decay);
    track.glowAt = time;
    for (const _sensor of detected.get(track) ?? []) track.glow += (1 - track.glow) * c.attack;
  }
}

/**
 * Kept for `eBearingTracking.NearestNeighbour`; the default fades `glow` instead (`glowBearingTracks`).
 * A passive sensor looked (§7.1): a bearing-only track it fed that took no bearing from it on this
 * look, where it should have been seen (Pd ≥ `missPdMin`, outside the drive's baffles), loses
 * ln(1 − Pd) of its score; below the drop threshold it is lost. This is Wald's test of the ranged
 * tracks (`missedLooks`), the N missed scans of track-while-scan. IRST's Pd is Φ(SNR − 5) of
 * the smoothed received intensity (§5.1). ESM hears a steady emitter above SNR 1 on every look, so a
 * track holding one (an equipment tone, a radar, a jammer; not a brief burst) misses with Pd 0.99.
 */
function missedBearingLooks(tracker: Tracker, time: number, receiver: PassiveLook, sensor: eBearingSensor): void {
  if (receiver.effectiveness <= 0) return;
  const source = sensor === eBearingSensor.Ir ? eTrackSource.Infrared : eTrackSource.Esm;
  const baffle = SENSOR_TUNING.baffle_deg * Math.PI / 180;
  const dropped = new Set<Track>();
  for (const track of tracker.tracks) {
    if (track.pos !== null || track.status === eTrackStatus.Lost || track.sourceSeen[source] === undefined
      || track.sourceSeen[source] === time) continue;
    let pd: number;
    if (sensor === eBearingSensor.Ir) {
      if (track.irReceived === undefined) continue;
      pd = Math.min(0.99, normalCdf(track.irReceived * receiver.effectiveness - SENSOR_TUNING.ir.detectionSnr));
    } else {
      if (!track.emitters?.some((emitter) => !isBurst(emitter.kind))) continue;
      pd = 0.99;
    }
    if (pd < SENSOR_TUNING.tracker.missPdMin) continue;
    const prior = bearingPrior(track, time);
    if (receiver.throttle > 0 && Math.abs(wrapAngle(prior.bearing - receiver.heading - Math.PI)) <= baffle + Math.min(Math.PI, 3 * Math.sqrt(prior.tt))) continue;
    track.bearingScore = (track.bearingScore ?? 0) + Math.log(1 - pd);
    if (track.bearingScore >= DROP_SCORE) continue;
    if (track.status === eTrackStatus.Tentative) dropped.add(track);
    else { track.status = eTrackStatus.Lost; track.lostAt = time; }
  }
  if (dropped.size > 0) tracker.retainTracks((candidate) => !dropped.has(candidate));
}

/**
 * Track-to-track fusion (§5.3): a confirmed bearing-only track whose gate holds a confirmed
 * ranged track, with emitters that agree, is the same contact heard or seen. The ranged track takes
 * over its sources, what it heard and its number, which the player already knows. Fusion requires
 * a unique compatible partner in both directions; ambiguous pairs remain separate. A tentative
 * bearing neither fuses nor participates in this uniqueness check.
 */
function fuseBearingTracks(tracker: Tracker, time: number, receiver: number): void {
  const gate = SENSOR_TUNING.esm.bearingGate;
  const bearingOnly = tracker.tracks.filter((track) => track.pos === null && (track.status === eTrackStatus.Confirmed || track.status === eTrackStatus.Coasting));
  if (bearingOnly.length === 0) return;
  const ranged = tracker.tracks.filter((track) => track.pos !== null && time - track.lastRange <= SENSOR_TUNING.tracker.coast_s
    && (track.status === eTrackStatus.Confirmed || track.status === eTrackStatus.Coasting));
  if (ranged.length === 0) return;
  const cache: BearingCache = new Map();
  const pairs: { track: Track; other: Track }[] = [];
  const candidatesPerRange = new Map<Track, number>();
  for (const other of bearingOnly) {
    const heard = predictedBearing(other, other.origin, time);
    const compatible: Track[] = [];
    for (const track of ranged) {
      if (!canFuse(tracker, track, other)) continue;
      const predicted = cachedBearing(track, other.origin, time, cache);
      const d2 = wrapAngle(heard.bearing - predicted.bearing) ** 2 / Math.max(1e-12, heard.sigma ** 2 + predicted.sigma ** 2);
      if (!freshBearingAgrees(track, other.origin, heard, time)) continue;
      if (d2 > gate || !emittersAgree(track, other, time, receiver)) continue;
      compatible.push(track);
      candidatesPerRange.set(track, (candidatesPerRange.get(track) ?? 0) + 1);
    }
    if (compatible.length === 1) pairs.push({ track: compatible[0], other });
  }
  // A coarse range must not erase two bearings a finer sensor resolves. Require uniqueness
  // in both directions, after every report in this update has been associated.
  for (const { track, other } of pairs) {
    if (candidatesPerRange.get(track) === 1) fuse(tracker, track, other);
  }
}

/** A broad coasting position must not erase directions that passive sensors still resolve. */
function freshBearingAgrees(track: Track, origin: Vec2, heard: { bearing: number; sigma: number }, time: number): boolean {
  const fix = track.bearingFix;
  const age = fix ? Math.max(0, time - fix.time) : Infinity;
  if (!fix || age > 2 * SENSOR_TUNING.ir.update_s) return true;
  const from = fix.origin ?? track.origin;
  const moved = Math.hypot(origin.x - from.x, origin.y - from.y);
  // Bearings observed from different places may differ by parallax. Bound that angle with the
  // near edge of the uncertain range, rather than pretending both receivers occupied one point.
  const estimate = trackPosition(track, time)!;
  const nearRange = Math.hypot(estimate.x - from.x, estimate.y - from.y) - 3 * trackUncertainty(track, time);
  const parallax = moved === 0 ? 0 : nearRange <= moved ? Math.PI : Math.asin(moved / nearRange);
  const gap = Math.max(0, Math.abs(wrapAngle(heard.bearing - fix.bearing - fix.rate * age)) - parallax);
  return gap ** 2 <= SENSOR_TUNING.esm.bearingGate * (heard.sigma ** 2 + fix.err ** 2 + (fix.rateError * age) ** 2);
}

function canFuse(tracker: Tracker, a: Track, b: Track): boolean {
  if (tracker.reserved.has(a.number) && tracker.reserved.has(b.number)) return false;
  // Observed replies can contradict a merge; inferred class/navy guesses cannot veto evidence.
  const first = a.iff ?? a.lastIff;
  const second = b.iff ?? b.lastIff;
  return !first || !second || (first.side === second.side && first.pennant === second.pennant);
}

function identityPriority(tracker: Tracker, a: Track, b: Track): number {
  return Number(tracker.reserved.has(b.number)) - Number(tracker.reserved.has(a.number))
    || Number(b.status !== eTrackStatus.Tentative) - Number(a.status !== eTrackStatus.Tentative)
    || a.createdAt - b.createdAt || a.number - b.number;
}

/**
 * Do a ranged track and a bearing-only one sound like one contact? Emitters of a kind both hold
 * must have the same parameters, and what the bearing-only track heard on its latest look must be
 * likelier from the ranged contact at its range than from another source (§7.1, `esmAmplitudeRatio`):
 * a faint far emitter is not the near ship on its line of sight.
 */
function emittersAgree(track: Track, other: Track, time: number, receiver: number): boolean {
  if (track.silent && (other.emitters?.length ?? 0) > 0) return false;
  for (const emitter of other.emitters ?? []) {
    if (emitter.kind === eEmitterKind.Equipment) continue;
    const mine = track.emitters?.find((candidate) => candidate.kind === emitter.kind);
    if (mine && paramDistance(mine, { ...emitter, sigma: 1 / Math.sqrt(emitter.weight) }) > SENSOR_TUNING.esm.paramGate) return false;
  }
  if (receiver <= 0) return true;
  const prediction = track.pos === null ? undefined : gatePrediction(track, time);
  const at = prediction?.position;
  const sounding = (other.emitters ?? []).filter((emitter) => (emitter.snr ?? 0) > 0);
  if (!at || sounding.length === 0) return true;
  const latest = Math.max(...sounding.map((emitter) => emitter.heard));
  const range_km = Math.max(1, Math.hypot(at.x - other.origin.x, at.y - other.origin.y));
  const shift = rangeShift(range_km, Math.sqrt(prediction!.prior.pp), receiver);
  // Since that look the range may have changed by the radial speed times the time gone.
  const moved = 2 * (Math.abs(track.radial) + SENSOR_TUNING.esm.radialSigma_kms) * (time - latest) / range_km;
  const blurred = { ...shift, sigma: Math.hypot(shift.sigma, moved) };
  let gain = 0;
  for (const emitter of sounding) if (emitter.heard >= latest) gain += esmAmplitudeRatio(emitter.kind, Math.log(emitter.snr!), blurred, receiver);
  return gain > 0;
}

/** The ranged track takes over the bearing-only one. */
function fuse(tracker: Tracker, track: Track, other: Track): void {
  const inheritNumber = identityPriority(tracker, other, track) < 0;
  for (const [kind, seen] of Object.entries(other.emitterSeen ?? {}) as [eEmitterKind, number][]) {
    (track.emitterSeen ??= {})[kind] = Math.max(seen, track.emitterSeen?.[kind] ?? -Infinity);
  }
  for (const source of other.sources) if (!track.sources.includes(source)) track.sources.push(source);
  for (const [source, seen] of Object.entries(other.sourceSeen) as [eTrackSource, number][]) {
    track.sourceSeen[source] = Math.max(seen, track.sourceSeen[source] ?? -Infinity);
  }
  for (const emitter of other.emitters ?? []) {
    const list = (track.emitters ??= []);
    if (emitterIndex(list, emitter.kind, { ...emitter, sigma: 1 / Math.sqrt(emitter.weight) }) < 0) list.push(emitter);
  }
  if (other.emitter !== undefined && (track.emitter === undefined || emitterPriority(other.emitter) > emitterPriority(track.emitter))) track.emitter = other.emitter;
  track.broadcastRole ??= other.broadcastRole;
  track.irReceived ??= other.irReceived;
  for (const source of [eTrackSource.Radar, eTrackSource.Esm] as const) {
    const observation = other.radialObservations?.[source];
    if (observation && observation.time > (track.radialObservations?.[source]?.time ?? -Infinity)) {
      (track.radialObservations ??= {})[source] = observation;
    }
  }
  if (other.spectra) {
    track.spectra ??= {};
    for (const [spectral, count] of Object.entries(other.spectra) as [eSpectralClass, number][]) track.spectra[spectral] = (track.spectra[spectral] ?? 0) + count;
  }
  if (track.iff === undefined) track.iff = other.iff;
  track.lastIff ??= other.iff ?? other.lastIff;
  if (other.searchSignal && other.searchSignal.time > (track.searchSignal?.time ?? -Infinity)) {
    track.searchSignal = { ...other.searchSignal };
  }
  track.declaredSide ??= other.declaredSide;
  track.assessment ??= other.assessment;
  track.hitAt ??= other.hitAt;
  track.miaAt ??= other.miaAt;
  track.hostileAct ??= other.hostileAct;
  track.classified = undefined;
  // The CMS has called out what either knew: a fused contact is not called new again under its number.
  if (other.calls) track.calls = { ...other.calls, ...track.calls };
  track.plumeAt = Math.max(track.plumeAt ?? -Infinity, other.plumeAt ?? -Infinity);
  if (track.plumeAt === -Infinity) track.plumeAt = undefined;
  track.lastBearing = Math.max(track.lastBearing, other.lastBearing);
  track.lastUpdate = Math.max(track.lastUpdate, other.lastUpdate);
  const otherHeld = other.status === eTrackStatus.Confirmed || other.status === eTrackStatus.Coasting;
  const number = otherHeld && inheritNumber ? other.number : undefined;
  track.createdAt = Math.min(track.createdAt, other.createdAt);
  tracker.redirectReferences(other, track);
  tracker.retainTracks((candidate) => candidate !== other);
  if (number !== undefined && track.status !== eTrackStatus.Tentative) tracker.renumber(track, number);
}

/** A plot in the track's gates: score it, count the steady echo, and update the filter. */
function hit(tracker: Tracker, track: Track, plot: RadarPlot, inGate: Gate, time: number, origin: Vec2, context: Context): void {
  const t = SENSOR_TUNING.tracker;
  tracker.associated.set(plot, track);
  const gain = associationGain(track, plot, inGate, falseDensity(plot.pos, context));
  track.score = Math.min(t.score.max, (track.score ?? 0) + gain);
  detectManoeuvre(track, plot, inGate, time);
  if (track.acquiring && track.status !== eTrackStatus.Tentative) {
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
  confirmIfProven(track, time);
}

/** Wald's test passed: the tentative track is confirmed (ACQ), and starts counting its steady echo. */
function confirmIfProven(track: Track, time: number): void {
  if (track.status !== eTrackStatus.Tentative || (track.score ?? 0) < CONFIRM_SCORE) return;
  track.status = eTrackStatus.Confirmed;
  track.steady = 0;
  track.steadySince = time;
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
  if (track.status === eTrackStatus.Tentative || track.updates < 2) return;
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
function scoreGain(inGate: Gate, density: number, snr: number): number {
  return Math.log(expectedPd(snr) / density) - inGate.logArea - inGate.d2 / 2;
}

function predictedSnr(track: Track, plot: RadarPlot): number {
  return track.rcs !== undefined && plot.perRcs > 0 ? track.rcs * plot.perRcs : track.snr ?? 0;
}

function associationGain(track: Track, plot: RadarPlot, inGate: Gate, density: number): number {
  const snr = predictedSnr(track, plot);
  return scoreGain(inGate, density, snr) + signalGain(snr, plot);
}

function initialGain(plot: RadarPlot, density: number): number {
  return Math.log(SENSOR_TUNING.tracker.score.newTargets_km2 / density)
    + signalGain(Math.max(0, excess(plot) - 1), plot);
}

/**
 * A plot no track's gates took: a new tentative track, scored against the false-alarm density
 * there. One that starts below the drop threshold pairs with an initiator in whose gates it falls
 * (the two plots become a tentative track), or waits as an initiator itself.
 */
function startTrack(tracker: Tracker, plot: RadarPlot, time: number, origin: Vec2, context: Context,
  initiatorPredictions: Map<Track, GatePrediction>): void {
  // L₁ = ln(β_NT / λ) + the signal term (Blackman and Popoli §6.2): where false plots are dense
  // (a strobe, a debris field) a new track starts low; a strong echo makes up for it at once. The
  // echo's mean SNR is not known yet, so the signal term takes its likeliest value, the plot's own.
  const score = Math.min(SENSOR_TUNING.tracker.score.max, initialGain(plot, falseDensity(plot.pos, context)));
  if (score < DROP_SCORE) {
    initiate(tracker, plot, score, time, origin, context, initiatorPredictions);
    return;
  }
  const track = newTrack(tracker, plot.objectId ?? tracker.nextFalseKey--, time, origin);
  tracker.associated.set(plot, track);
  track.score = score;
  applyRange(track, plot, time, origin, context.ownVel);
  confirmIfProven(track, time);
}

/** A low-scoring plot: the second plot of an initiator in whose gates it falls, or an initiator itself. */
function initiate(tracker: Tracker, plot: RadarPlot, score: number, time: number, origin: Vec2, context: Context,
  predictions: Map<Track, GatePrediction>): void {
  let best: { index: number; gate: Gate } | undefined;
  const density = falseDensity(plot.pos, context);
  const observed = gateObservation(plot, context.ownVel);
  tracker.initiators.forEach((initiator, index) => {
    // Two plots of one look are two things, not a track.
    if (initiator.lastRange >= time) return;
    let prediction = predictions.get(initiator);
    if (!prediction) {
      prediction = gatePrediction(initiator, time);
      predictions.set(initiator, prediction);
    }
    const inGate = gate(initiator, plot, time, prediction, observed);
    if (inGate && associationGain(initiator, plot, inGate, density) > 0 && (!best || inGate.d2 < best.gate.d2)) best = { index, gate: inGate };
  });
  if (best) {
    const [track] = tracker.initiators.splice(best.index, 1);
    track.number = tracker.nextFreeNumber();
    tracker.addTrack(track);
    hit(tracker, track, plot, best.gate, time, origin, context);
    return;
  }
  const track = newTrack(tracker, plot.objectId ?? tracker.nextFalseKey--, time, origin, false);
  tracker.associated.set(plot, track);
  track.score = score;
  applyRange(track, plot, time, origin, context.ownVel);
  tracker.initiators.push(track);
}

/** Canonical ordering uses reported measurements only, never the hidden objectId. */
function compareRangePlots(a: RadarPlot, b: RadarPlot): number {
  return a.pos.x - b.pos.x || a.pos.y - b.pos.y || a.bearing - b.bearing || a.range - b.range
    || (a.radial ?? 0) - (b.radial ?? 0)
    || (a.errRadial ?? 0) - (b.errRadial ?? 0)
    || (a.velocityProjection?.axis.x ?? 0) - (b.velocityProjection?.axis.x ?? 0)
    || (a.velocityProjection?.axis.y ?? 0) - (b.velocityProjection?.axis.y ?? 0)
    || (a.velocityProjection?.value ?? 0) - (b.velocityProjection?.value ?? 0)
    || (a.velocityProjection?.error ?? 0) - (b.velocityProjection?.error ?? 0)
    || a.errAlong - b.errAlong || a.errCross - b.errCross || a.amplitude - b.amplitude || a.perRcs - b.perRcs
    || a.snr - b.snr || a.accuracy_km - b.accuracy_km || a.refinement - b.refinement;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareBearingPlots(a: BearingPlot, b: BearingPlot): number {
  return compareText(a.kind, b.kind) || wrapAngle(a.bearing) - wrapAngle(b.bearing)
    || a.err - b.err || a.radial - b.radial || (a.snr ?? 0) - (b.snr ?? 0)
    || (a.intensity ?? 0) - (b.intensity ?? 0) || (a.correlation_s ?? 0) - (b.correlation_s ?? 0)
    || compareText(a.emitter, b.emitter) || compareText(a.spectral ?? '', b.spectral ?? '')
    || compareText(a.broadcastRole ?? '', b.broadcastRole ?? '')
    || (a.params?.carrier_GHz ?? 0) - (b.params?.carrier_GHz ?? 0)
    || (a.params?.prf_kHz ?? 0) - (b.params?.prf_kHz ?? 0)
    || (a.params?.pulse_us ?? 0) - (b.params?.pulse_us ?? 0)
    || (a.params?.sigma ?? 0) - (b.params?.sigma ?? 0)
    || a.origin.x - b.origin.x || a.origin.y - b.origin.y;
}

/**
 * Greedy nearest-pair assignment (§7.1): one plot per track within each receiver report.
 * Pairs are consumed in cost order; this is not a globally optimal assignment.
 * Unassigned plots start tracks only after the complete report has been matched.
 */
function associate(tracker: Tracker, plots: readonly RadarPlot[], time: number, origin: Vec2, context: Context): void {
  if (plots.length === 0) return;
  const ordered = plots.length > 1 ? [...plots].sort(compareRangePlots) : plots;
  // A held track whose score has run down below the drop threshold is a memory (DR, DATUM): the
  // looks say nothing is there, so a plot in its wide gates starts a new track instead.
  const live = tracker.tracks.filter((track) => track.status !== eTrackStatus.Lost && track.pos !== null
    && (track.score === undefined || track.score >= DROP_SCORE));
  const predictions = live.map(track => gatePrediction(track, time));
  const pairs: { index: number; track: Track; gate: Gate; cost: number }[] = [];
  ordered.forEach((plot, index) => {
    const observed = gateObservation(plot, context.ownVel);
    const density = falseDensity(plot.pos, context);
    const alternative = Math.max(0, initialGain(plot, density));
    for (let candidate = 0; candidate < live.length; candidate++) {
      const track = live[candidate];
      const inGate = gate(track, plot, time, predictions[candidate], observed);
      // The plot must be likelier this track's echo than a false one there. A track long without
      // an echo has wide gates: in a strobe of interference or jamming it would otherwise take
      // a false plot, jump to it and fly off on the velocity that jump implies.
      if (!inGate) continue;
      const gain = associationGain(track, plot, inGate, density);
      // A reliably detected echo can fluctuate. A weak old hypothesis must also beat a new
      // target, rather than inheriting any strong reacquisition inside its expanded gate.
      const required = expectedPd(predictedSnr(track, plot)) >= SENSOR_TUNING.tracker.missPdMin ? 0 : alternative;
      if (gain > required) pairs.push({ index, track, gate: inGate, cost: -gain });
    }
  });
  pairs.sort((a, b) => a.cost - b.cost || a.index - b.index || identityPriority(tracker, a.track, b.track));
  const taken = new Array<boolean>(plots.length).fill(false);
  const busy = new Set<Track>();
  for (const pair of pairs) {
    if (taken[pair.index] || busy.has(pair.track) || pair.track.status === eTrackStatus.Lost) continue;
    taken[pair.index] = true;
    busy.add(pair.track);
    hit(tracker, pair.track, ordered[pair.index], pair.gate, time, origin, context);
  }
  // An initiator is unchanged until promotion removes it. New initiators from this batch
  // have lastRange === time and cannot pair yet, so no cache entry needs invalidation.
  const initiatorPredictions = new Map<Track, GatePrediction>();
  ordered.forEach((plot, index) => {
    if (!taken[index]) startTrack(tracker, plot, time, origin, context, initiatorPredictions);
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
  /** This receiver's search SNR per m² at an estimated position; evaluated only on a judged miss. */
  perRcsAt?: (pos: Vec2) => number;
}

/** A passive sensor's look: its receiver's effectiveness and our drive (its baffles). */
export interface PassiveLook { effectiveness: number; heading: number; throttle: number }

export interface TrackerContext {
  /** Our velocity: plots measure radial velocity relative to us. */
  ownVel?: Vec2;
  /** What the search radar looked at this tick. */
  sweep?: RadarSweep | null;
  /** Clutter density of the charted debris fields at a place, plots per km² per reference scan. */
  clutter?: (pos: Vec2) => number;
  /** False plots per km² per reference scan that interference and jamming strobes throw at a place (radar.ts, `strobeDensity`). */
  strobes?: (pos: Vec2) => number;
  /** Present only when IRST sampled this tick; own known receiver state, never target truth. */
  irLook?: PassiveLook;
  /** Present only when ESM listened this tick; own known receiver state, never target truth. */
  esmLook?: PassiveLook;
}

type Context = TrackerContext & { ownVel: Vec2 };

/** Negative IR evidence needs a held range; a stale or unproven range cannot establish visibility. */
function validInfraredRange(track: Track, time: number): boolean {
  return track.status === eTrackStatus.Confirmed && track.pos !== null && !track.acquiring
    && time - track.lastRange <= SENSOR_TUNING.tracker.coast_s;
}

/** Retain only real recent opportunities, bounded by the IR sampling cadence. */
function pruneInfraredAbsence(track: Track, time: number): void {
  const history = track.irAbsence;
  if (!history) return;
  if (!validInfraredRange(track, time)) {
    track.irAbsence = undefined;
    track.classified = undefined;
    return;
  }
  const first = history.misses.findIndex(look => time - look.time < SENSOR_TUNING.ir.smoothing_s);
  if (first !== 0 && history.misses.length > 0) {
    history.misses = first < 0 ? [] : history.misses.slice(first);
    track.classified = undefined;
  }
}

/**
 * Absence is an observation, not a full window invented from current range and health. A heat
 * plot anywhere in the track's bearing gate defeats absence even when association is ambiguous.
 */
function recordInfraredLook(tracker: Tracker, plots: readonly BearingPlot[], time: number, origin: Vec2,
  receiver: NonNullable<TrackerContext['irLook']>): void {
  const ir = SENSOR_TUNING.ir;
  const infrared = plots.filter(plot => plot.kind === eBearingSensor.Ir);
  for (const track of tracker.tracks) {
    pruneInfraredAbsence(track, time);
    if (!validInfraredRange(track, time) || receiver.effectiveness <= 0 || positionMeaningless(track, origin, time)) {
      if (track.irAbsence) { track.irAbsence = undefined; track.classified = undefined; }
      continue;
    }
    const history = (track.irAbsence ??= { lastLook: -Infinity, misses: [] });
    if (time - history.lastLook < ir.update_s - 1e-6) continue;
    history.lastLook = time;
    track.classified = undefined;
    const at = trackPosition(track, time)!;
    const bearing = Math.atan2(at.y - origin.y, at.x - origin.x);
    const distance = Math.max(1, Math.hypot(at.x - origin.x, at.y - origin.y));
    const uncertainty = trackUncertainty(track, time);
    const baffle = SENSOR_TUNING.baffle_deg * Math.PI / 180 + Math.min(Math.PI, 3 * uncertainty / distance);
    if (receiver.throttle > 0 && Math.abs(wrapAngle(bearing - receiver.heading - Math.PI)) <= baffle) continue;
    if (infrared.some(plot => bearingDistance(track, plot, time) <= SENSOR_TUNING.esm.bearingGate)) {
      history.misses = [];
      continue;
    }
    // The far edge of the position estimate is conservative: uncertainty cannot make absence stronger.
    const range = distance + 3 * uncertainty;
    history.misses.push({ time, exposure: (ir.rangeRef_km / range) ** 2 * receiver.effectiveness });
    const limit = Math.ceil(ir.smoothing_s / ir.update_s);
    if (history.misses.length > limit) history.misses.splice(0, history.misses.length - limit);
  }
}

/**
 * The radar looked where a track should be and saw nothing. The look is judged once the sweep
 * has passed the track's bearing by its beam and the track's bearing error (an echo may come a
 * little off the prediction), with no plot for half a frame. Only a look expected to detect it
 * counts (§7.1): its score falls by ln(1 − Pd), and a run of them breaks an ACQ's steady echo.
 */
function missedLooks(tracker: Tracker, sweep: RadarSweep, time: number): void {
  // A look that should have seen an initiator and did not ends it: its score is below the drop
  // threshold already, and a judged look is what Wald's test waits for.
  if (tracker.initiators.length > 0) tracker.initiators = tracker.initiators.filter((initiator) => missedSearchProbability(initiator, sweep, time) === undefined);
  for (const track of tracker.tracks) {
    if (track.status === eTrackStatus.Lost || track.pos === null) continue;
    const pd = missedSearchProbability(track, sweep, time);
    if (pd === undefined) continue;
    track.missed = (track.missed ?? 0) + 1;
    // Every look that should have seen it and did not lowers its score, a held track's too: one
    // whose echo has gone (a wreck the sector removed, a contact that slipped away) runs down to
    // a memory that no longer takes plots (`associate`).
    if (track.status === eTrackStatus.Tentative || track.acquiring || track.score !== undefined) track.score = (track.score ?? 0) + Math.log(1 - pd);
  }
}

/** Did this tick's sweep look where the track should be, expecting to see it (Pd ≥ `missPdMin`), and see nothing? */
function missedSearchProbability(track: Track, sweep: RadarSweep, time: number): number | undefined {
  // Every track and initiator, every swept tick: plain numbers, the cheapest test first.
  if (time - (track.searchSignal?.time ?? track.createdAt) <= sweep.frame_s / 2) return undefined;
  const dt = Math.max(0, time - track.lastRange);
  const dx = (track.pos!.x + track.vel.x * dt) - sweep.origin.x;
  const dy = (track.pos!.y + track.vel.y * dt) - sweep.origin.y;
  const range = Math.hypot(dx, dy);
  if (range < sweep.blind_km || range > sweep.range_km) return undefined;
  const margin = Math.min(Math.PI / 4, sweep.beam + 3 * Math.hypot(track.errCross, track.bias?.sigma ?? 0) / Math.max(range, 1));
  if (!inArc(Math.atan2(dy, dx) + margin, sweep.from, sweep.swept)) return undefined;
  const snr = sweep.perRcsAt && track.rcs !== undefined
    ? Math.max(0, track.rcs) * sweep.perRcsAt({ x: dx + sweep.origin.x, y: dy + sweep.origin.y })
    : track.searchSignal?.snr ?? 0;
  const pd = expectedPd(snr);
  return pd >= SENSOR_TUNING.tracker.missPdMin ? pd : undefined;
}

/**
 * Feed this tick's plots, then age the tracks. Ageing walks every track, so it runs only when plots
 * arrived or a game second has passed: statuses change on scales of frames (60 s) and coasting
 * (180 s), and a second of delay is invisible at any warp. Returns whether it aged the tracks.
 */
export function updateTracker(tracker: Tracker, rangePlots: readonly RadarPlot[], bearingPlots: readonly BearingPlot[],
  time: number, origin: Vec2, context: TrackerContext = {}): boolean {
  const full: Context = { ...context, ownVel: context.ownVel ?? { x: 0, y: 0 } };
  tracker.associated.clear();
  // One sensor report at a time, each a batch of its own (sequential updates): the search frame,
  // the LOCK dwell and passive radar may all see one contact in a tick, and each updates it.
  associate(tracker, rangePlots.filter((plot) => plot.kind === eRangeSensor.Radar && !plot.lock), time, origin, full);
  associate(tracker, rangePlots.filter((plot) => plot.lock), time, origin, full);
  const passive = new Map<number, RadarPlot[]>();
  for (const plot of rangePlots) {
    if (plot.kind !== eRangeSensor.Passive) continue;
    const look = plot.look ?? 0;
    const batch = passive.get(look);
    if (batch) batch.push(plot);
    else passive.set(look, [plot]);
  }
  for (const [, batch] of [...passive].sort(([a], [b]) => a - b)) associate(tracker, batch, time, origin, full);
  if (context.sweep) missedLooks(tracker, context.sweep, time);
  const centroid = SENSOR_TUNING.tracker.bearingTracking === eBearingTracking.Centroid;
  let detected: ReadonlyMap<Track, ReadonlySet<eBearingSensor>> = new Map();
  let bearingLook: ReadonlyMap<Track, readonly BearingPlot[]> = new Map();
  if (bearingPlots.length > 0) {
    const receiver = context.esmLook?.effectiveness ?? 1;
    const ordered = bearingPlots.length > 1 ? [...bearingPlots].sort(compareBearingPlots) : bearingPlots;
    if (centroid) {
      const associations = associateCentroids(tracker, ordered, time, receiver);
      detected = associations.detected;
      bearingLook = associations.look;
    } else associateBearings(tracker, ordered, time, receiver);
  }
  if (centroid) {
    glowBearingTracks(tracker, detected, time);
  } else if (context.esmLook) missedBearingLooks(tracker, time, context.esmLook, eBearingSensor.Esm);
  if (context.irLook) {
    if (!centroid) missedBearingLooks(tracker, time, context.irLook, eBearingSensor.Ir);
    recordInfraredLook(tracker, bearingPlots, time, origin, context.irLook);
  }
  if (rangePlots.length === 0 && bearingPlots.length === 0 && !context.irLook && !context.esmLook && time - tracker.lastAged < 1) return false;
  const prev = tracker.lastAged;
  tracker.lastAged = time;
  const t = SENSOR_TUNING.tracker;
  const bearingWindow = t.confirmFrames * SENSOR_TUNING.ir.update_s;
  const dt = Math.max(0, time - prev);
  const radarKeep = Math.exp(-dt / t.radarSmoothing_s);
  const passiveKeep = Math.exp(-dt / SENSOR_TUNING.passive.displaySmoothing_s);
  if (tracker.initiators.length > 0) tracker.initiators = tracker.initiators.filter((initiator) => time - initiator.lastRange <= t.tentative_s);
  tracker.retainTracks((track) => {
    pruneInfraredAbsence(track, time);
    const age = time - track.lastUpdate;
    if (track.status === eTrackStatus.Lost && time - (track.lostAt ?? time) > t.lostShown_s) return false;
    if (track.status === eTrackStatus.Tentative) {
      // N scheduled looks of the sensor that feeds it; cadence comes from receiver tuning.
      const fedByIr = track.sourceSeen[eTrackSource.Infrared] !== undefined;
      expirePlots(track.bearingPlots, time, fedByIr ? bearingWindow : t.confirmFrames * SENSOR_TUNING.esm.update_s);
      if (centroid && track.pos === null) {
        // The glow confirms a bearing-only track, or lets it go.
        if ((track.glow ?? 0) >= t.centroid.confirm) track.status = eTrackStatus.Confirmed;
        else if ((track.glow ?? 0) < t.centroid.lost || track.bearingPlots.length === 0) return false;
      } else if (track.pos === null && track.bearingPlots.length >= t.confirmPlots) track.status = eTrackStatus.Confirmed;
      // Kept M of N: a bearing-only track that took no bearing in the confirmation window failed it.
      else if (track.pos === null && track.bearingPlots.length === 0) return false;
      // Wald's test drops a tentative track below the threshold once a look has judged it: a second
      // plot, or a look that should have seen it. Its first plot alone never does.
      else if (age > t.tentative_s || (track.pos !== null && (track.score ?? 0) < DROP_SCORE
        && (track.updates > 1 || (track.missed ?? 0) > 0))) return false;
    } else if (track.status !== eTrackStatus.Lost && track.pos !== null && track.acquiring) {
      // ACQ: "something may be there". Its echo gone, it is dropped, not dead-reckoned; a bearing
      // heard now (ESM or IR) keeps only what it can, the bearing.
      if (time - track.lastRange > t.coast_s || (track.score ?? 0) < DROP_SCORE) {
        if (time - track.lastBearing > 2 * SENSOR_TUNING.ir.update_s) return false;
        dropPosition(track, time);
      }
    } else if (track.status !== eTrackStatus.Lost) {
      expirePlots(track.bearingPlots, time, bearingWindow);
      // A ranged contact coasts from its last fix and stays in memory longer than a bearing-only
      // contact. Fresh bearings alone can keep a previously ranged contact confirmed (PSV).
      const lost = track.pos === null ? (centroid ? (track.glow ?? 1) < t.centroid.lost : age > t.bearingLost_s) : age > t.lost_s;
      if (lost) {
        track.lostAt = time;
        track.status = eTrackStatus.Lost;
      } else {
        track.status = age > t.coast_s ? eTrackStatus.Coasting : eTrackStatus.Confirmed;
      }
    }
    updateShown(track, time, prev, radarKeep, passiveKeep);
    // An emitter not heard for long is no longer counted on (it may have been switched off for good).
    if (track.emitters && track.emitters.some((emitter) => time - emitter.heard > SENSOR_TUNING.esm.emitterMemory_s)) {
      track.emitters = track.emitters.filter((emitter) => time - emitter.heard <= SENSOR_TUNING.esm.emitterMemory_s);
    }
    const remembered = emitterKindsSince(track, time - SENSOR_TUNING.esm.emitterMemory_s);
    if (track.emitter !== undefined && !remembered.includes(track.emitter)) {
      track.emitter = remembered.sort((a, b) => emitterPriority(b) - emitterPriority(a))[0];
    }
    if (track.emitterSeen) {
      for (const [kind, seen] of Object.entries(track.emitterSeen) as [eEmitterKind, number][]) {
        if (time - seen > SENSOR_TUNING.esm.emitterMemory_s) delete track.emitterSeen[kind];
      }
    }
    return true;
  });
  if (rangePlots.length > 0 || bearingPlots.length > 0) {
    fuseBearingTracks(tracker, time, context.esmLook?.effectiveness ?? 1);
    if (centroid) mergeBearingGroups(tracker, bearingLook);
  }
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
    && (track.status === eTrackStatus.Lost || (track.pos !== null && !track.acquiring && track.status !== eTrackStatus.Tentative && time - track.lastUpdate > t.coast_s)));
  if (memories.length <= t.memoryLimit) return;
  memories.sort((a, b) => Number(b.status === eTrackStatus.Lost) - Number(a.status === eTrackStatus.Lost) || a.lastUpdate - b.lastUpdate);
  const forget = new Set(memories.slice(0, memories.length - t.memoryLimit));
  tracker.retainTracks((track) => !forget.has(track));
}
