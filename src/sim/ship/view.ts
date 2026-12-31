import type { WeaponSignal } from '../weapons/reports/WeaponSignals';
import { DefencePicture, type IDefenceContact } from '../sensors/picture/DefencePicture';
import type { TacticalPicture } from '../sensors/picture/TacticalPicture';
import type { DefenceReadout } from '../weapons/defence/PointDefence';
import type { ShipStatus } from './core/SpaceShip';
import type { IDisplayReading } from '../sensors/InformationLadder';
import { ewEffectiveness, fireControlEffectiveness, fireControlMode, radarEffectiveness, sensorEffectiveness } from './spaceShip';
import { RadarControls } from '../sensors/units/RadarControls';
import { RadarEquation } from '../sensors/radar/RadarEquation';
import { Detection } from '../sensors/signals/Detection';
import { Signature, type ISignature } from '../sensors/signals/Signature';
import { powerState } from './units';
// ShipView: everything a ship's own displays may show — its flight telemetry, its register entry,
// its sensors and electronic warfare, the charted debris fields and its own tracks. The HUD, the
// plotter and (later) sound read only this, never another ship's state: the bridge knows its own
// ship, its charts and what its sensors report.
import type { Vec2 } from '../vec';
import { TICKS_PER_SECOND } from '../clock';

import type { WorldView } from '../worldView';
import type { Environment } from '../environment';
import { ChartedIdentity, type IChartEntry } from '../sensors/picture/ChartedIdentity';

import type { IEmitterEstimate } from '../sensors/signals/Emission';
import { flightWorldView, type RouteBudget } from './flightState';
import type { IffReply, InterrogationReply, ShipIdentity } from './registry';

import type { SpaceShip } from './spaceShip';
import type { IRwr } from '../sensors/units/EsmReceiver';

import type { TorpedoType } from '../weapons/catalog/TorpedoBlueprint';
import type { ePowerState, eShipRank, eSide, eTubeSize } from './enums';
import { type eStandardIdentity, eFireControlMode, type eSearchStage, eSensorUnitKey, type eEmitterKind, type eAssessment, type eTrackMode, type eTrackSource, eTrackStatus, type eCategory } from '../sensors/enums';
import { type eFixSource, type eGuidanceLaw, eGuidanceMode, type eGuidanceState, type eNavigationPhase, type eThrustPhase } from '../weapons/enums';

/** One of the ship's own tracks, as its tracker holds it. */
export interface TrackView {
  number: number;
  /** Observer-local history key assigned before the permanent display number. */
  reference?: number;
  /** FC reach from the same published estimate used by weapon control. */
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
  radialDisplay?: IDisplayReading | null;
  /** Largest observed acceleration in km/s squared. No claim about the current burn. */
  acceleration?: number;
  /** Duration of the supporting interval and age of its end, in seconds. */
  accelerationSpan?: number;
  accelerationAge?: number;
  /** Sensor times on the ship clock. A predicted radial rate carries no measurement time. */
  bearingAt?: number;
  rateAt?: number;
  replyAt?: number;
  supported?: boolean;
  rangeHeld?: boolean;
  /** Shortest active range revisit in seconds and per-axis motion uncertainty in km/s². */
  rangePeriod?: number;
  manoeuvreSigma?: number;
  /** One-sigma errors along and across the line of sight, km (across: radians for a bearing-only track). */
  errAlong: number;
  errCross: number;
  /** The direction of the errAlong axis, radians, fixed in space between looks; unset: `bearing`. */
  errAxis?: number;
  /** Track quality, 0 to 1, where the contact core reports one. */
  quality?: number;
  bearing: number;
  /** False when the predicted position spans the full circle around us. */
  bearingAvailable?: boolean;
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
  /** Received strength of the signal that draws the bearing, over its receiver's threshold (1: barely heard or seen). */
  bearingSignal?: number;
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
  /** A fresh heat bearing. The receiver history outlives this cue. */
  activeInfrared?: boolean;
  /** Radiant IR intensity inferred from IRST looks once ranged, in reference plume units. */
  irRadiant?: number;
  broadcastRole?: ISignature['broadcastRole'];
  /** The contact's IFF reply; null when it stays silent; undefined before interrogation. */
  iff?: InterrogationReply | null;
  lastIff?: InterrogationReply;
  /** Battle damage assessment: HIT, MIA or KIA. */
  assessment?: eAssessment;
  /** The classifier's ladder: each rung once likely, `…Sure` once firm; the hull from its fingerprint. */
  category?: eCategory;
  categorySure?: boolean;
  /** Firmly a rock, debris or a decoy: no threat, a small grey mark, and the vessel filter hides it. */
  inert?: boolean;
  /** Inert, and known for the dead ship it was: it keeps the symbol, the name and the colour of that ship. */
  wreck?: boolean;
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
  /** The observer's estimate of the operator, independent of any current attack. */
  identity?: eStandardIdentity;
  /** This observer currently attributes a guidance beam to this contact. */
  hostileAction?: boolean;
  /** The evidence the classifier weighed, one line each. */
  clues?: readonly string[];
  /** The emitters its intercepts resolved, as measured: carrier, pulses, latest level (the WPN spectrum). */
  emitters?: readonly Readonly<IEmitterEstimate>[];
  /** Maximum measured equipment leakage by ESM channel over this contact lifetime. */
  peakSnr?: readonly number[];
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
  navigationPhase: eNavigationPhase;
  thrustPhase: eThrustPhase;
  guidanceState: eGuidanceState;
  seekerState: eGuidanceState | null;
  /** The fuse is armed (clear of its launcher); false: still safe. */
  armed: boolean;
  flightTime: number;
  targetTrack: number;
  /** The assigned contact is still on our plot, including a bearing between observations. */
  trackAvailable: boolean;
  hasSeeker: boolean;
  linked: boolean;
  /** Packet arrival and the age of the observation it carries are distinct. */
  lastShipUpdate: number | null;
  lastSource: eFixSource;
  sourceTime: number;
  rangedAt: number | null;
  rangeHeld: boolean;
}

export interface ShipView extends WorldView {
  readonly shipStatus: ShipStatus;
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
     * km, no farther than RANGE, through the background it measures; and healthy reference ESM-90 sidelobe reach, not a
     * prediction of an unknown observer's fitted receiver or baffles. Absent in a hand-built view.
     */
    sees_km?: number; heard_km?: number;
    /** Foreign noise all round over the receiver's own: jammers and other sets on our carrier. Absent in a hand-built view. */
    background?: number;
    /** The fire-control radar works (a separate unit from the search radar). */
    fireControlAvailable: boolean;
    /** The fire-control radar's range, km: no LOCK farther, and the WPN scope's widest RANGE. */
    fireControlRange_km: number;
    /** Commanded mode; omitted only by legacy hand-built display fixtures. */
    fireControlMode?: eFireControlMode;
    /** The designated track has a usable FCR solution, including through a short gap. */
    fireControlReady: boolean;
    /** Fire control had its full run of looks at the designated track and holds no solution. Absent in a hand-built view. */
    acquisitionFailed?: boolean;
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
  ew: { available: boolean; jammer: boolean; drfmActive: boolean; drfmReadyIn: number };
  cmee: { available: boolean; packs: number; busy: boolean; readyIn_s: number };
  /** Charted debris fields. */
  fields: readonly { center: Vec2; radius: number }[];
  /** Public navigation aids and buoys, independent of numbered contacts. */
  charted: readonly IChartEntry[];
  tracks: readonly TrackView[];
  defenceContacts: readonly IDefenceContact[];
  /** Temporary display ownership. A split restores the selected lifetime. */
  bearingOwners?: ReadonlyMap<number, number>;
  /** Raw radar plots in the afterglow: position and age, s. */
  plots: readonly { pos: Vec2; age: number }[];
  weapons: {
    readonly signals: readonly WeaponSignal[];
    tubesReady: number;
    tubes: number;
    tubeSize: eTubeSize;
    /** Game seconds for each tube to finish reloading, in tube order (0: ready or empty). */
    tubeReadyIn: readonly number[];
    /** The type in each tube, in tube order (null: empty). */
    tubeLoads: readonly (TorpedoType | null)[];
    /** Loaded positions committed to the ship release queue. */
    tubeQueued: readonly boolean[];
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
    pds: DefenceReadout;
    bayEffectiveness: number;
  };
  rwr: Readonly<IRwr>;
  /** The nearest round our radar sees coming at us, with or without a warning tone, or null. Absent in a hand-built view. */
  inbound?: IDefenceContact | null;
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

/** Both helms use the same instruments and detached picture at decision time. */
export type CommandView = Pick<ShipView, 'tracks' | 'identity' | 'radar' | 'ew' | 'cmee' | 'cmsAvailable' | 'rwr' | 'lock'>
  & { readonly inbound: IDefenceContact | null };

export function commandView(ship: SpaceShip, picture: TacticalPicture): CommandView
{
  const time = picture.Time;
  const radar = ship.sensors.radar;
  const fcMode = fireControlMode(ship, ship.OwnRounds, time);
  const power = radarEffectiveness(ship);
  const transmitter = power > 0;
  const frame = RadarControls.Frame_s(radar);
  const background = ship.units.avionics.radar.Background;
  const fireControlAvailable = fireControlEffectiveness(ship) > 0;
  const drfm = ship.ew.drfm;
  // The programme can outlive a power interruption. Report only effective transmission.
  const ewAvailable = ewEffectiveness(ship) > 0;
  return {
    tracks: picture.Tracks, identity: { ...ship.identity },
    radar: { on: radar.on && transmitter, fireControlOn: fcMode !== eFireControlMode.Off,
      available: transmitter && picture.Available, channel: radar.channel, background, mti: radar.mti, range_km: radar.range_km, frame_s: frame, maxRange_km: radar.spec.maxRange_km,
      sees_km: !picture.Available ? 0 : Math.min(radar.range_km, RadarEquation.SearchRange(radar.spec, frame, Signature.HullRcs(ship.blueprint), Detection.ReferenceSnr, power / (1 + background))),
      heard_km: RadarEquation.EsmReach_km(RadarEquation.SearchEsmPower(radar.spec, power)),
      fireControlAvailable, fireControlRange_km: ship.units.avionics.fireControl.spec.range_km,
      fireControlReady: picture.SupportedTarget !== null, acquisitionFailed: ship.units.avionics.fireControl.AcquisitionFailed,
      fireControlMode: fcMode, illuminating: fcMode === eFireControlMode.Illuminate },
    cmsAvailable: picture.Available,
    ew: { available: ewAvailable, jammer: ewAvailable && ship.ew.jammer, drfmActive: ewAvailable && drfm.ghosts.length > 0,
      drfmReadyIn: Math.max(0, drfm.ready - time) },
    cmee: { available: !ship.Destroyed && ship.Cmee.effectiveness() > 0, packs: ship.Cmee.Packs,
      busy: ship.Cmee.Busy, readyIn_s: ship.Cmee.ReadyIn_s },
    rwr: { ...ship.rwr, lockReferences: [...ship.rwr.lockReferences], launchReferences: [...ship.rwr.launchReferences],
      lockBearings: [...ship.rwr.lockBearings], launchBearings: [...ship.rwr.launchBearings], seekerBearings: [...ship.rwr.seekerBearings] },
    lock: picture.Lock, inbound: DefencePicture.Inbound(picture.DefenceContacts),
  };
}

/**
 * The view at encounter time `time`, s (coasting tracks are predicted to it). `snapshot`, the
 * encounter's last sensor snapshot, supplies our own emitted signature for the exposure rings.
 */
export function shipView(ship: SpaceShip, budget?: RouteBudget | null, time = ship.helm.timeTicks / TICKS_PER_SECOND, environment?: Environment,
  snapshot?: readonly ISignature[]): ShipView {
  let own: WorldView;
  if (budget === undefined) own = flightWorldView(ship.helm);
  else own = flightWorldView(ship.helm, budget);
  const telemetry = ship.OwnRounds;
  const picture = ship.PublishPicture(time);
  // Radial graduation belongs to the station. Leave the published estimates untouched.
  const tracks = picture.Tracks.map(row => ({ ...row }));
  const tubeReadyIn = ship.Bay.Tubes.map(tube => tube.loaded ? Math.max(0, tube.readyAt - time) : 0);
  const reloading = tubeReadyIn.filter(seconds => seconds > 0);
  const wcs = ship.Wcs;
  const tubeQueued = ship.Bay.Tubes.map((_, index) =>
    wcs.Launches.some(shot => shot.tube === index) || !!wcs.Salvo?.pending.includes(index));
  const loadedReady = ship.Bay.Tubes.filter((tube, i) => !tubeQueued[i] && tube.loaded && tube.readyAt <= time).length;
  return {
    // A wreck's helm stops ticking while the encounter and evacuation continue.
    ...own, time, shipStatus: ship.CreateStatus(), ...commandView(ship, picture), transponderOn: ship.transponder.On,
    lastHit: ship.lastHit && { ...ship.lastHit }, navigationEffectiveness: ship.units.flight.computer.effectiveness(),
    power: powerState(ship.units),
    esmAvailable: sensorEffectiveness(ship, eSensorUnitKey.Esm) > 0,
    irSeen_km: ownInfrared(ship, snapshot),
    fields: (environment?.fields ?? []).map((field) => ({ center: { ...field.center }, radius: field.radius_km })),
    charted: ChartedIdentity.Entries(environment?.objects ?? []),
    tracks, defenceContacts: picture.DefenceContacts, bearingOwners: picture.CopyOwners(),
    plots: ship.sensors.radar.afterglow.map((plot) => ({ pos: { ...plot.pos }, age: time - plot.time })),
    weapons: {
      signals: ship.WeaponSignals,
      tubesReady: ship.Destroyed || ship.units.weapons.bay.effectiveness() === 0 ? 0 : loadedReady,
      tubeReadyIn, tubeQueued, tubeLoads: ship.Bay.Tubes.map(tube => tube.loaded), salvo: wcs.Salvo !== null, nextTubeReadyIn: reloading.length ? Math.min(...reloading) : 0,
      tubes: ship.Bay.Tubes.length, tubeSize: ship.blueprint.tubeSize, bayEffectiveness: ship.units.weapons.bay.effectiveness(),
      magazine: ship.Bay.Total, stores: { ...ship.Bay.Stores }, families: ship.Bay.Families,
      tubeLoaders: ship.Bay.Tubes.map(tube => tube.load),
      pds: ship.Pds.CreateView(ship.Destroyed),
    },
    distress: ship.units.avionics.comms.Distress(time).map((call) => ({ id: call.From, pos: { ...call.Pos }, label: call.Caller ?? '' })),
    torpedoes: telemetry.map((t) => ({
      launchNumber: t.launchNumber, pos: { ...t.pos }, vel: { ...t.vel }, seekerOn: t.seekerOn, type: t.type, size: t.size, mode: t.mode, law: t.law, armed: t.armed === true,
      navigationPhase: t.navigationPhase, thrustPhase: t.thrustPhase, guidanceState: t.guidanceState, seekerState: t.seekerState,
      tracking: t.tracking, burning: t.burning, deltaVLeft: t.deltaVLeft,
      flightTime: time - t.launched,
      targetTrack: t.trackNumber, hasSeeker: t.hasSeeker, linked: t.linked,
      lastShipUpdate: t.lastShipUpdate, lastSource: t.lastSource, sourceTime: t.sourceTime, rangedAt: t.rangedAt, rangeHeld: t.rangeHeld,
      trackAvailable: tracks.some(track => track.number === t.trackNumber && track.reference === t.trackReference
        && track.status !== eTrackStatus.Lost),
    })),
  };
}

/** IR SEEN: the reference IRST's reach on our own signature as the snapshot emitted it. */
function ownInfrared(ship: SpaceShip, snapshot: readonly ISignature[] | undefined): number | undefined {
  const own = snapshot?.find(signature => signature.id === ship.id);
  return own ? Detection.IrstReach_km(own.ir) : undefined;
}
