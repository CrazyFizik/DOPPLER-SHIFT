import { TrackProjection } from './TrackProjection';
import type { DisplayReading } from '../sensors/InformationLadder';
import { ewEffectiveness, fireControlEffectiveness, fireControlMode, fireControlTrack, lockedTrack, radarEffectiveness, sensorEffectiveness } from './spaceShip';
import { radarFrame } from '../sensors/radar';
import { esmPowerOf, esmReach_km, searchRange } from '../sensors/radarEquation';
import { irstReach_km, SNR_REF } from '../sensors/signature';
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
import { ChartedIdentity, type ChartEntry } from '../sensors/picture/ChartedIdentity';

import type { Signature } from '../sensors/signature';
import type { EmitterEstimate } from '../sensors/emission';
import { flightWorldView, type RouteBudget } from './flightState';
import type { IffReply, InterrogationReply, ShipIdentity } from './registry';

import type { Rwr, SpaceShip } from './spaceShip';
import { guidanceLaw, hasSeekerTarget, type Torpedo } from '../weapons/torpedo';

import type { TorpedoType } from '../weapons/torpedoBlueprints';
import type { ePowerState, eShipRank, eSide, eStandardIdentity, eTubeSize } from './enums';
import { eFireControlMode, type eSearchStage, eSensorUnitKey, type eEmitterKind, type eAssessment, type eTrackMode, type eTrackSource, eTrackStatus, type eCategory } from '../sensors/enums';
import { type eGuidanceLaw, eGuidanceMode } from '../weapons/enums';

/** One of the ship's own tracks, as its tracker holds it. */
export interface TrackView {
  number: number;
  /** Observer-local history key assigned before the permanent display number. */
  reference?: number;
  /** FC reach at this view's time, from the track estimate rather than its smoothed symbol. */
  fireControlEligible?: boolean;
  /** Only present while the NSR contributes to this contact. */
  searchStage?: eSearchStage;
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
  /** Published component errors in km/s. Missing means unknown, zero means exact. */
  velocitySigma?: number;
  radialSigma?: number;
  /** Optional bridge-only graduation for this snapshot. The measured value and error stay unchanged. */
  radialDisplay?: DisplayReading | null;
  /** Largest observed acceleration in km/s squared. No claim about the current burn. */
  acceleration?: number;
  /** One-sigma errors along and across the line of sight, km (across: radians for a bearing-only track). */
  errAlong: number;
  errCross: number;
  /** The direction of the errAlong axis, radians, fixed in space between looks; unset: `bearing`. */
  errAxis?: number;
  bearing: number;
  origin: Vec2;
  /** Seconds since the last plot: the LDT. */
  age: number;
  /** Game seconds since the local history began. Absent only on hand-built views. */
  recordAge?: number;
  /** Seconds since the transition to LOST, independent of the last plot's age. */
  lostAge?: number;
  /** The origin and direction are a saved observation, eligible for chart history. */
  hasBearingHistory?: boolean;
  /** Actual visible angular support, including the source cell and unresolved neighbours. */
  bearingHalfWidth?: number;
  unresolvedBearing?: boolean;
  /** Seconds since the last ranged plot (radar or passive radar); absent for a hand-built view. */
  sinceRange?: number;
  /**
   * What holds the contact now: ACQ a range sensor, its error still converging; TRK a range
   * sensor, at its accuracy; PSV bearings only (IR, ESM) correcting a remembered position; DR
   * nothing: a virtual target dead-reckoned from its last velocity; DATUM a virtual target whose
   * uncertainty passed its distance (pos is then the place of last contact and uncertainty the
   * furthest-on radius); BRG a bearing-only contact; TEN a first plot; LOST forgotten.
   */
  mode?: eTrackMode;
  /** One-sigma position uncertainty now, km, growing while the track coasts. */
  uncertainty: number;
  /** Its radar cross-section as the CMS measured it from the echoes' amplitudes, m²; none before a radar look. */
  rcs?: number;
  /** Course and speed are known (TRK, velocity error under a third of the speed): vector, CRS, SPD, CPA. */
  mature: boolean;
  emitter?: eEmitterKind;
  /** Emitter kinds heard recently; remembered fingerprints remain in `emitters`. */
  activeEmitters?: readonly eEmitterKind[];
  broadcastRole?: Signature['broadcastRole'];
  /** The contact's IFF reply; null when it stays silent; undefined before interrogation. */
  iff?: InterrogationReply | null;
  lastIff?: InterrogationReply;
  /** Battle damage assessment: HIT, MIA or KIA. */
  assessment?: eAssessment;
  /** The classifier's ladder: each rung once likely, `…Sure` once firm; the hull from its fingerprint. */
  category?: eCategory;
  categorySure?: boolean;
  /** Firmly a rock, debris or a decoy: no threat, drawn muted, and the vessel filter hides it. */
  inert?: boolean;
  rankGuess?: eShipRank;
  rankSure?: boolean;
  classGuess?: string;
  classSure?: boolean;
  idSide?: eSide;
  sideSure?: boolean;
  /** A callsign suggested by uninterrupted radar tracking. */
  pennantGuess?: string;
  hull?: IffReply;
  hullSure?: boolean;
  /** Inferred project and its support, independent of the individual pennant. */
  designGuess?: string;
  designSure?: boolean;
  /** Open self-report overheard by this observer. */
  claim?: { reply: IffReply; time: number };
  claimStale?: boolean;
  /** Standard identity: PENDING, UNKNOWN, ASSUMED FRIEND, FRIEND, NEUTRAL, SUSPECT, HOSTILE. */
  identity?: eStandardIdentity;
  /** This observer currently attributes a guidance beam to this contact. */
  hostileAction?: boolean;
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
  /** Own telemetry only. No identity or distinction between physical and virtual returns. */
  tracking: boolean;
  burning: boolean;
  /** Remaining game budget, km/s. A coasting round may still have a usable balance. */
  deltaVLeft: number;
  type: TorpedoType;
  size: eTubeSize;
  /** The midcourse guidance mode or the terminal receiver currently tried. */
  mode: eGuidanceMode | null;
  /** Steering law of the loaded model, independent of the receiver in use. */
  law: eGuidanceLaw;
  /** The fuse is armed (clear of its launcher); false: still safe. */
  armed: boolean;
  flightTime: number;
  targetTrack: number;
  /** The assigned contact is still on our plot. A confirmed bearing can have no range. */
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
    /** Instrumented range set by RANGE, km, and the search frame it gives, s. */
    range_km: number; frame_s: number;
    /** The search radar's longest instrumented range, km. */
    maxRange_km: number;
    /**
     * Where this frame sees a hull like ours in profile half the time (the radar equation, Pd 0.5),
     * km, no farther than RANGE; and healthy reference ESM-90 sidelobe reach, not a
     * prediction of an unknown observer's fitted receiver or baffles. Absent in a hand-built view.
     */
    sees_km?: number; heard_km?: number;
    /** The fire-control radar works (a separate unit from the search radar). */
    fireControlAvailable: boolean;
    /** The fire-control radar's range, km: no LOCK farther, and the WPN scope's widest RANGE. */
    fireControlRange_km: number;
    /** Commanded mode; omitted only by legacy hand-built display fixtures. */
    fireControlMode?: eFireControlMode;
    /** The designated track has a usable FCR solution, including through a short gap. */
    fireControlReady: boolean;
    /** It supports a semi-active round from launch, including terminal search and reacquisition. */
    illuminating: boolean };
  /** ESM, IR and passive radar work (the shared sensor electronics). */
  /** ESM and its radar warning receiver work. */
  esmAvailable: boolean;
  /**
   * Where a healthy reference IRST sees our whole infrared signature (plume, RCS jets, radiators)
   * half the time, km: the IR SEEN ring. Absent when the view is built without the sensor snapshot.
   */
  irSeen_km?: number;
  /** The combat management system works: without it no return becomes a track. */
  cmsAvailable: boolean;
  ew: { available: boolean; jammer: boolean; drfmActive: boolean; drfmReadyIn: number; chaff: number };
  /** Charted debris fields. */
  fields: readonly { center: Vec2; radius: number }[];
  /** Public navigation aids and buoys, independent of numbered contacts. */
  charted: readonly ChartEntry[];
  tracks: readonly TrackView[];
  /** Temporary display ownership. A split restores the selected lifetime. */
  bearingOwners?: ReadonlyMap<number, number>;
  /** Raw radar plots in the afterglow: position and age, s. */
  plots: readonly { pos: Vec2; age: number }[];
  weapons: {
    tubesReady: number;
    tubes: number;
    tubeSize: eTubeSize;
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
    /** Types supplied on this ship, including any that are now exhausted. */
    families: readonly TorpedoType[];
    /** The type each tube's loader feeds, in tube order. */
    tubeLoaders: readonly TorpedoType[];
    /** Point defence: mounts, those able to fire now, loaded and reserve seconds of fire, effectiveness. */
    pds: { mounts: number; ready: number; reloading: number; loaded_s: number; reserve_s: number; effectiveness: number };
    hull: number;
    destroyed: boolean;
    bayEffectiveness: number;
  };
  rwr: Readonly<Rwr>;
  /**
   * SOS calls our comms terminal's guard receiver decodes: the caller's broadcast position (when it
   * called) and its class prefix and pennant.
   */
  distress: readonly { id: number; pos: Vec2; label: string }[];
  /** The track number our radar holds a LOCK on, or null. */
  lock: number | null;
  /** Our own torpedoes, known over their datalinks. */
  torpedoes: readonly OwnTorpedoView[];
}

/**
 * The view at encounter time `time`, s (coasting tracks are predicted to it). `snapshot`, the
 * encounter's last sensor snapshot, supplies our own emitted signature for the exposure rings.
 */
export function shipView(ship: SpaceShip, budget?: RouteBudget | null, time = ship.helm.timeTicks / TICKS_PER_SECOND, environment?: Environment,
  torpedoes: readonly Torpedo[] = [], snapshot?: readonly Signature[]): ShipView {
  let own: WorldView;
  if (budget === undefined) own = flightWorldView(ship.helm);
  else own = flightWorldView(ship.helm, budget);
  const radar = ship.sensors.radar;
  const fcMode = fireControlMode(ship, torpedoes, time);
  const radarAvailable = radarEffectiveness(ship) > 0;
  const tracks = ship.sensors.contacts.BridgeRecords.map(track => TrackProjection.Create(track, time, {
    eligible: fireControlTrack(ship, track.number, time) !== undefined,
    hostileAction: ship.rwr.launchReferences.includes(track.reference),
    searchOn: radar.on && radarAvailable,
  }));
  const fireControlAvailable = fireControlEffectiveness(ship) > 0;
  const drfm = ship.ew.drfm;
  const tubeReadyIn = ship.weapons.tubes.map(tube => tube.loaded ? Math.max(0, tube.readyAt - time) : 0);
  const reloading = tubeReadyIn.filter(seconds => seconds > 0);
  const loadedReady = ship.weapons.tubes.filter(tube => tube.loaded && tube.readyAt <= time).length;
  return {
    // A wreck's helm stops ticking while the encounter and evacuation continue.
    ...own, time, identity: ship.identity, transponderOn: ship.transponder.On,
    lastHit: ship.lastHit && { ...ship.lastHit }, navigationEffectiveness: ship.units.flight.computer.effectiveness(),
    power: powerState(ship.units),
    radar: { on: radar.on && radarAvailable, fireControlOn: radar.fireControlOn && fireControlAvailable,
      available: radarAvailable, channel: radar.channel, mti: radar.mti, range_km: radar.range_km, frame_s: radarFrame(radar), maxRange_km: radar.spec.maxRange_km,
      sees_km: Math.min(radar.range_km, searchRange(radar.spec, radarFrame(radar), hullRcs(ship.blueprint), SNR_REF, radarEffectiveness(ship))),
      heard_km: esmReach_km(esmPowerOf(radar.spec, false, radarEffectiveness(ship))),
      fireControlAvailable, fireControlRange_km: ship.units.avionics.fireControl.spec.range_km,
      fireControlReady: radar.lock !== null && !!lockedTrack(ship, radar.lock, time),
      fireControlMode: fcMode, illuminating: fcMode === eFireControlMode.Illuminate },
    esmAvailable: sensorEffectiveness(ship, eSensorUnitKey.Esm) > 0,
    irSeen_km: ownInfrared(ship, snapshot),
    cmsAvailable: sensorEffectiveness(ship, eSensorUnitKey.Cms) > 0,
    ew: { available: ewEffectiveness(ship) > 0, jammer: ship.ew.jammer, drfmActive: drfm.ghosts.length > 0,
      drfmReadyIn: Math.max(0, drfm.ready - time), chaff: ship.ew.chaff },
    fields: (environment?.fields ?? []).map((field) => ({ center: { ...field.center }, radius: field.radius_km })),
    charted: ChartedIdentity.Entries(environment?.objects ?? []),
    tracks, bearingOwners: new Map(ship.sensors.contacts.BearingOwners),
    plots: ship.sensors.radar.afterglow.map((plot) => ({ pos: { ...plot.pos }, age: time - plot.time })),
    weapons: {
      tubesReady: ship.weapons.destroyed || ship.units.weapons.bay.effectiveness() === 0 ? 0 : loadedReady,
      tubeReadyIn, tubeLoads: ship.weapons.tubes.map(tube => tube.loaded), salvo: ship.weapons.salvo !== null, nextTubeReadyIn: reloading.length ? Math.min(...reloading) : 0,
      tubes: ship.weapons.tubes.length, tubeSize: ship.blueprint.tubeSize, bayEffectiveness: ship.units.weapons.bay.effectiveness(),
      magazine: ship.weapons.magazine, stores: { ...ship.weapons.stores }, families: ship.weapons.families,
      tubeLoaders: ship.weapons.tubes.map(tube => tube.load),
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
    distress: ship.units.avionics.comms.Distress(time).map((call) => ({ id: call.From, pos: { ...call.Pos }, label: call.Caller ?? '' })),
    lock: radar.fireControlOn && fireControlAvailable ? radar.lock : null,
    torpedoes: torpedoes.filter((t) => t.ownerId === ship.id).map((t) => ({
      launchNumber: t.launchNumber, pos: { ...t.pos }, vel: { ...t.vel }, seekerOn: t.seekerOn, type: t.type, size: t.size, mode: t.mode, law: guidanceLaw(t), armed: t.armed === true,
      tracking: hasSeekerTarget(t), burning: t.burning, deltaVLeft: t.deltaVLeft,
      flightTime: time - t.launched,
      targetTrack: t.trackNumber,
      trackAvailable: tracks.some(track => track.number === t.trackNumber
        && (track.status === eTrackStatus.Confirmed || (track.pos !== null && track.status === eTrackStatus.Coasting))),
    })),
  };
}

/** IR SEEN: the reference IRST's reach on our own signature as the snapshot emitted it. */
function ownInfrared(ship: SpaceShip, snapshot: readonly Signature[] | undefined): number | undefined {
  const own = snapshot?.find(signature => signature.id === ship.id);
  return own ? irstReach_km(own.ir) : undefined;
}
