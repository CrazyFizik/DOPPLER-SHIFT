import { ewEffectiveness, fireControlEffectiveness, fireControlMode, fireControlTrack, radarEffectiveness, sensorEffectiveness } from './spaceShip';
import { radarFrame } from '../sensors/radar';
import { esmPowerOf, esmReach_km, searchRange } from '../sensors/radarEquation';
import { SNR_REF } from '../sensors/signature';
import { hullRcs } from '../sensors/classifier';
import { powerState } from './units';
// ShipView: everything a ship's own displays may show — its flight telemetry, its register entry,
// its sensors and electronic warfare, the charted debris fields and its own tracks. The HUD, the
// plotter and (later) sound read only this, never another ship's state: the bridge knows its own
// ship, its charts and what its sensors report.
import type { Vec2 } from '../vec';
import { TICKS_PER_SECOND } from '../clock';

import type { WorldView } from '../worldView';
import type { Environment } from '../environment';

import type { Signature } from '../sensors/signature';
import type { EmitterEstimate } from '../sensors/emission';
import { activeEmitters } from '../sensors/emitterActivity';
import { motionKnown, radialEstimate, recentSources, shownPosition, trackDatum, trackMode, trackVelocity, trackUncertainty } from '../sensors/tracker';
import { flightWorldView, type RouteBudget } from './flightState';
import type { IffReply, ShipIdentity } from './registry';

import type { Rwr, SpaceShip } from './spaceShip';
import { guidanceLaw, type Torpedo } from '../weapons/torpedo';

import type { TorpedoType } from '../weapons/torpedoBlueprints';
import type { ePowerState, eRank, eSide, eStandardIdentity } from './enums';
import { eFireControlMode, eSensorUnitKey, type eEmitterKind, type eAssessment, eTrackMode, type eTrackSource, eTrackStatus, type eCategory } from '../sensors/enums';
import { type eGuidanceLaw, eGuidanceMode } from '../weapons/enums';

/** One of the ship's own tracks, as its tracker holds it. */
export interface TrackView {
  number: number;
  /** Tracker-local lifetime reference; unlike the displayed number it is never recycled. */
  reference?: number;
  /** FC reach at this view's time, from the track estimate rather than its smoothed symbol. */
  fireControlEligible?: boolean;
  status: eTrackStatus;
  sources: readonly eTrackSource[];
  /** Estimated position now (predicted while coasting); null for a bearing-only track. */
  pos: Vec2 | null;
  vel: Vec2;
  /** Receiver radial velocity, km/s, positive opening; read only when radialAvailable is not false. */
  radial: number;
  /** Production views always set this; omitted only by older hand-built fixtures. */
  radialAvailable?: boolean;
  /** The value comes from mature position-derived velocity, not a direct receiver Doppler observation. */
  radialEstimated?: boolean;
  /** One-sigma errors along and across the line of sight, km (across: radians for a bearing-only track). */
  errAlong: number;
  errCross: number;
  /** A bearing-only track's glow, 0 to 1 (sensor-model §5.3): how bright its line is drawn. */
  glow?: number;
  bearing: number;
  origin: Vec2;
  /** Seconds since the last plot: the LDT. */
  age: number;
  /** Seconds since the last ranged plot (radar or passive radar); absent for a hand-built view. */
  sinceRange?: number;
  /**
   * What holds the contact now (§7.1): ACQ a range sensor, its error still converging; TRK a range
   * sensor, at its accuracy; PSV bearings only (IR, ESM) correcting a remembered position; DR
   * nothing: a virtual target dead-reckoned from its last velocity; DATUM a virtual target whose
   * uncertainty passed its distance (pos is then the place of last contact and uncertainty the
   * furthest-on radius); BRG a bearing-only contact; TEN a first plot; LOST forgotten.
   */
  mode?: eTrackMode;
  /** One-sigma position uncertainty now, km, growing while the track coasts. */
  uncertainty: number;
  /** Its radar cross-section as the CMS measured it from the echoes' amplitudes, m² (§7.6); none before a radar look. */
  rcs?: number;
  /** Course and speed are known (TRK, velocity error under a third of the speed): vector, CRS, SPD, CPA. */
  mature: boolean;
  emitter?: eEmitterKind;
  /** Emitter kinds heard recently; remembered fingerprints remain in `emitters`. */
  activeEmitters?: readonly eEmitterKind[];
  broadcastRole?: Signature['broadcastRole'];
  /** The contact's IFF reply; null when it stays silent; undefined before interrogation. */
  iff?: IffReply | null;
  lastIff?: IffReply;
  /** Battle damage assessment: HIT, MIA or KIA (§7.5). */
  assessment?: eAssessment;
  /** The classifier's ladder (§7.6): each rung once likely, `…Sure` once firm; the hull from its fingerprint. */
  category?: eCategory;
  categorySure?: boolean;
  rankGuess?: eRank;
  rankSure?: boolean;
  classGuess?: string;
  classSure?: boolean;
  declaredSide?: eSide;
  idSide?: eSide;
  sideSure?: boolean;
  hull?: IffReply;
  hullSure?: boolean;
  /** Standard identity: PENDING, UNKNOWN, ASSUMED FRIEND, FRIEND, NEUTRAL, SUSPECT, HOSTILE. */
  identity?: eStandardIdentity;
  /** The evidence the classifier weighed, one line each. */
  clues?: readonly string[];
  /** The emitters its intercepts resolved, as measured: carrier, pulses, latest level (the WPN spectrum). */
  emitters?: readonly Readonly<EmitterEstimate>[];
}

export interface OwnTorpedoView {
  launchNumber: number;
  pos: Vec2;
  vel: Vec2;
  seekerOn: boolean;
  type: TorpedoType;
  /** The midcourse guidance mode or the terminal receiver currently tried. */
  mode: eGuidanceMode | null;
  /** The steering law in use: proportional navigation, or pure pursuit on an infrared seeker. */
  law: eGuidanceLaw;
  /** The fuse is armed (clear of its launcher); false: still safe. */
  armed: boolean;
  flightTime: number;
  targetTrack: number;
  trackAvailable: boolean;
}

export interface ShipView extends WorldView {
  identity: ShipIdentity;
  readonly lastHit: Readonly<NonNullable<SpaceShip['lastHit']>> | null;
  navigationEffectiveness: number;
  /** ON, SCRAM (the drive reactor shut down: no thrust, no power) or DOWN (the power plant lost). */
  power: ePowerState;
  transponderOn: boolean;
  radar: { on: boolean; fireControlOn: boolean; available: boolean; channel: number; mti: boolean;
    /** Instrumented range set by RANGE, km, and the search frame it gives, s (§3.7). */
    range_km: number; frame_s: number;
    /** The search radar's longest instrumented range, km. */
    maxRange_km: number;
    /**
     * Where this frame sees a hull like ours in profile half the time (the radar equation, Pd 0.5),
     * km, no farther than RANGE; and healthy reference ESM-90 sidelobe reach (§3.6), not a
     * prediction of an unknown observer's fitted receiver or baffles. Absent in a hand-built view.
     */
    sees_km?: number; heard_km?: number;
    /** The fire-control radar works (a separate unit from the search radar). */
    fireControlAvailable: boolean;
    /** The fire-control radar's range, km: no LOCK farther, and the WPN scope's widest RANGE. */
    fireControlRange_km: number;
    /** Commanded mode; omitted only by legacy hand-built display fixtures. */
    fireControlMode?: eFireControlMode;
    /** It supports a semi-active round from launch, including terminal search and reacquisition. */
    illuminating: boolean };
  /** ESM, IR and passive radar work (the shared sensor electronics). */
  /** ESM and its radar warning receiver work. */
  esmAvailable: boolean;
  /** The combat management system works: without it no return becomes a track. */
  cmsAvailable: boolean;
  ew: { available: boolean; jammer: boolean; drfmActive: boolean; drfmReadyIn: number; chaff: number };
  /** Charted debris fields. */
  fields: readonly { center: Vec2; radius: number }[];
  tracks: readonly TrackView[];
  /** Fused lifetime references redirected to the surviving contact, across simulation ticks. */
  trackAliases?: ReadonlyMap<number, number>;
  /** Raw radar plots in the afterglow: position and age, s. */
  plots: readonly { pos: Vec2; age: number }[];
  weapons: {
    tubesReady: number;
    tubes: number;
    /** Game seconds for each tube to finish reloading, in tube order (0: ready or empty). */
    tubeReadyIn: readonly number[];
    /** The type in each tube, in tube order (null: empty). */
    tubeLoads: readonly (TorpedoType | null)[];
    /** A salvo is firing. */
    salvo: boolean;
    /** Game seconds until the first occupied tube finishes, or zero when all are ready. */
    nextTubeReadyIn: number;
    magazine: number;
    /** Torpedoes in the magazine by type. */
    stores: Readonly<Record<TorpedoType, number>>;
    /** The type each tube's loader feeds, in tube order. */
    tubeLoaders: readonly TorpedoType[];
    /** Point defence: mounts, those able to fire now, loaded and reserve seconds of fire, effectiveness. */
    pds: { mounts: number; ready: number; reloading: number; loaded_s: number; reserve_s: number; effectiveness: number };
    hull: number;
    destroyed: boolean;
    bayEffectiveness: number;
  };
  rwr: Readonly<Rwr>;
  /** The track number our radar holds a LOCK on, or null. */
  lock: number | null;
  /** Our own torpedoes, known over their datalinks. */
  torpedoes: readonly OwnTorpedoView[];
}

/** The view at encounter time `time`, s (coasting tracks are predicted to it). */
export function shipView(ship: SpaceShip, budget?: RouteBudget | null, time = ship.helm.timeTicks / TICKS_PER_SECOND, environment?: Environment,
  torpedoes: readonly Torpedo[] = []): ShipView {
  let own: WorldView;
  if (budget === undefined) own = flightWorldView(ship.helm);
  else own = flightWorldView(ship.helm, budget);
  const tracks = ship.sensors.tracker.tracks.map((track): TrackView => {
    const radial = radialEstimate(track, time, ship.helm.s.pos, ship.helm.s.vel);
    return {
    number: track.number, reference: track.reference,
    fireControlEligible: fireControlTrack(ship, track.number, time) !== undefined,
    status: track.status, sources: recentSources(track, time), pos: shownPosition(track, time),
    vel: { ...trackVelocity(track) }, radial: radial?.value ?? 0,
    radialAvailable: radial !== undefined, radialEstimated: radial?.estimated ?? false,
    errAlong: track.errAlong, errCross: track.errCross, glow: track.pos === null ? track.glow : undefined,
    bearing: track.bearing, origin: { ...track.origin }, age: time - track.lastUpdate, sinceRange: time - track.lastRange, mode: trackMode(track, time, ship.helm.s.pos), emitter: track.emitter,
    activeEmitters: activeEmitters(track, time),
    iff: track.iff, lastIff: track.lastIff, broadcastRole: track.broadcastRole, declaredSide: track.declaredSide, idSide: track.idSide, assessment: track.assessment,
    category: track.category, categorySure: track.categorySure, rankGuess: track.rankGuess, rankSure: track.rankSure, classGuess: track.classGuess,
    classSure: track.classSure, sideSure: track.sideSure, hull: track.hull, hullSure: track.hullSure, identity: track.identity, clues: track.clues,
    emitters: track.emitters?.map((emitter) => ({ ...emitter })),
    uncertainty: track.pos === null ? 0 : trackUncertainty(track, track.lostAt ?? time),
    rcs: track.rcs,
    mature: motionKnown(track, time),
    };
  });
  // A DATUM is no longer a point: where the contact was, and how far from there it could be.
  for (const [i, view] of tracks.entries()) {
    if (view.mode !== eTrackMode.Datum) continue;
    const datum = trackDatum(ship.sensors.tracker.tracks[i], time);
    view.pos = datum.pos;
    view.uncertainty = datum.radius;
    view.mature = false;
  }
  const radar = ship.sensors.radar;
  const fcMode = fireControlMode(ship, torpedoes, time);
  const radarAvailable = radarEffectiveness(ship) > 0;
  const fireControlAvailable = fireControlEffectiveness(ship) > 0;
  const drfm = ship.ew.drfm;
  const tubeReadyIn = ship.weapons.tubes.map(tube => tube.loaded ? Math.max(0, tube.readyAt - time) : 0);
  const reloading = tubeReadyIn.filter(seconds => seconds > 0);
  const loadedReady = ship.weapons.tubes.filter(tube => tube.loaded && tube.readyAt <= time).length;
  return {
    ...own, identity: ship.identity, transponderOn: ship.transponder.on,
    lastHit: ship.lastHit && { ...ship.lastHit }, navigationEffectiveness: ship.units.flight.computer.effectiveness(),
    power: powerState(ship.units),
    radar: { on: radar.on && radarAvailable, fireControlOn: radar.fireControlOn && fireControlAvailable,
      available: radarAvailable, channel: radar.channel, mti: radar.mti, range_km: radar.range_km, frame_s: radarFrame(radar), maxRange_km: radar.spec.maxRange_km,
      sees_km: Math.min(radar.range_km, searchRange(radar.spec, radarFrame(radar), hullRcs(ship.blueprint), SNR_REF, radarEffectiveness(ship))),
      heard_km: esmReach_km(esmPowerOf(radar.spec, false, radarEffectiveness(ship))),
      fireControlAvailable, fireControlRange_km: ship.units.avionics.fireControl.spec.range_km,
      fireControlMode: fcMode, illuminating: fcMode === eFireControlMode.Illuminate },
    esmAvailable: sensorEffectiveness(ship, eSensorUnitKey.Esm) > 0,
    cmsAvailable: sensorEffectiveness(ship, eSensorUnitKey.Cms) > 0,
    ew: { available: ewEffectiveness(ship) > 0, jammer: ship.ew.jammer, drfmActive: drfm.ghosts.length > 0,
      drfmReadyIn: Math.max(0, drfm.ready - time), chaff: ship.ew.chaff },
    fields: (environment?.fields ?? []).map((field) => ({ center: { ...field.center }, radius: field.radius_km })),
    tracks, trackAliases: ship.sensors.tracker.referenceAliases,
    plots: ship.sensors.radar.afterglow.map((plot) => ({ pos: { ...plot.pos }, age: time - plot.time })),
    weapons: {
      tubesReady: ship.weapons.destroyed || ship.units.weapons.bay.effectiveness() === 0 ? 0 : loadedReady,
      tubeReadyIn, tubeLoads: ship.weapons.tubes.map(tube => tube.loaded), salvo: ship.weapons.salvo !== null, nextTubeReadyIn: reloading.length ? Math.min(...reloading) : 0,
      tubes: ship.weapons.tubes.length, bayEffectiveness: ship.units.weapons.bay.effectiveness(),
      magazine: ship.weapons.magazine, stores: { ...ship.weapons.stores }, tubeLoaders: ship.weapons.tubes.map(tube => tube.load),
      pds: {
        mounts: ship.weapons.pds.mounts.length,
        ready: ship.weapons.pds.mounts.filter((mount) => mount.ammo_s > 0 && mount.reloadUntil === 0).length,
        reloading: ship.weapons.pds.mounts.filter((mount) => mount.reloadUntil > 0).length,
        loaded_s: ship.weapons.pds.mounts.reduce((sum, mount) => sum + mount.ammo_s, 0),
        reserve_s: ship.weapons.pds.reserve_s,
        effectiveness: ship.weapons.destroyed ? 0 : ship.units.weapons.pds.effectiveness(),
      }, hull: ship.weapons.hull, destroyed: ship.weapons.destroyed,
    },
    rwr: { ...ship.rwr },
    lock: radar.fireControlOn && fireControlAvailable ? radar.lock : null,
    torpedoes: torpedoes.filter((t) => t.ownerId === ship.id).map((t) => ({
      launchNumber: t.launchNumber, pos: { ...t.pos }, vel: { ...t.vel }, seekerOn: t.seekerOn, type: t.type, mode: t.mode, law: guidanceLaw(t), armed: t.armed === true,
      flightTime: time - t.launched,
      targetTrack: t.trackNumber,
      trackAvailable: tracks.some(track => track.number === t.trackNumber && track.pos !== null
        && (track.status === eTrackStatus.Confirmed || track.status === eTrackStatus.Coasting)),
    })),
  };
}
