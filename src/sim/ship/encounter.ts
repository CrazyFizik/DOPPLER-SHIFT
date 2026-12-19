import type { IffResponse } from '../sensors/picture/ICmsPicture';
import type { ContactRecord } from '../sensors/picture/ContactRecord';
import { ContactQueries } from '../sensors/picture/ContactQueries';
// Encounter: every ship of one battle, the space around them, and the fixed order of one 60 Hz
// tick. Steps whose units are still stubs are empty and named, so
// each stage fills its own step without reordering the others.
import { createRng } from '../rng';
import { crossedInterval, SIM_DT, TICKS_PER_SECOND } from '../clock';
import { setFlightStep, stepFlightState } from './flightState';
import { answersSecurely, applyOrder, esmReceiveScale, ewEffectiveness, ewSuite, fireControlEffectiveness, fireControlMode, fireControlTrack, interrogate, launchTrack, lockedTrack, radarEffectiveness, requestedContact, sensorEffectiveness, type SpaceShip } from './spaceShip';
import { SHIP_TYPES, iffReply, relationTo } from './registry';
import { ENVIRONMENT_IDS, largeBodies, stepEnvironment, type Environment, type SpaceObject } from '../environment';
import { fireControlBeam, illuminatedObject, radarFrame, type LockAim } from '../sensors/radar';
import type { SenseContext } from '../sensors/units/SenseContext';
import { crossSection, DEG, gaussian, radialVelocity, type Signature, type Transmission } from '../sensors/signature';
import { averagePower_kW, eirp_W, esmPowerOf, esmPowerOfEirp, jammerDensity, jammerEsmPower, searchSolidAngle, type Illumination } from '../sensors/radarEquation';
import { emittedParams, fingerprintOf, type Fingerprint } from '../sensors/emission';
import { chaffPeakRcs, hullRcs, type HullFile } from '../sensors/classifier';
import { activeSeekerIllumination, hasSeekerTarget, type AimPoint, type Torpedo } from '../weapons/torpedo';
import { TorpedoFlight } from '../weapons/TorpedoFlight';
import { positionAt, spherePass, type TorpedoDetonation } from '../weapons/fuse';
import { ChaffPass } from '../weapons/ChaffPass';
import { TorpedoCatalogue } from '../weapons/TorpedoCatalogue';
import { fragmentDamage, irPickupRange, TORPEDOES, seekerModes, type TorpedoType } from '../weapons/torpedoBlueprints';
import { LaunchChannel } from '../weapons/LaunchChannel';
import { activeSnr, antiRadiationMargin, inView, SEEKER_SNR, seekerNoise, semiActiveSnr } from '../weapons/seeker';
import { drfmAim } from '../sensors/radarEcho';
import { WEAPON_TUNING } from '../weapons/tuning';
import { reportCombat, type BridgeReports } from '../weapons/combatReport';
import { applyShipDamage, DAMAGE_TUNING, loseShip, stepShipEffects, stepUnitRepairs, syncFlightUnits } from './damage';
import { allUnits, powerState } from './units';
import { radiatorIntensity } from './electricalBudget';
import { propulsionIntensity } from './thermalSignature';
import { equipmentTransmissions } from './electromagneticSignature';
import { SENSOR_TUNING } from '../sensors/tuning';
import { irBearingSigma_rad } from '../sensors/passive';
import { add, angleOf, fromAngle, scale, sub, wrapAngle, type Vec2 } from '../vec';
import { eCrewStatus, ePropulsionCycle, eRelation, eShipLoss } from './enums';
import { eFireControlMode, eObjectKind, eBroadcastRole, eSpectralClass, eEmitterKind, eAssessment, eTrackStatus, eSensorUnitKey } from '../sensors/enums';
import { eGuidanceMode, eDisarmReason } from '../weapons/enums';
import { eStreamPurpose } from '../enums';
import { BandPlan } from '../comms/BandPlan';
import { CommsNet } from '../comms/CommsNet';

/** Append only: a purpose's index seeds its stream. `events`: the bearings of one-off events (a flash, a declaration). */
const PURPOSES: readonly eStreamPurpose[] = [eStreamPurpose.Radar, eStreamPurpose.FireControl, eStreamPurpose.Passive, eStreamPurpose.Esm, eStreamPurpose.Ir, eStreamPurpose.Tracker, eStreamPurpose.Ai, eStreamPurpose.Ew, eStreamPurpose.Weapons, eStreamPurpose.Damage, eStreamPurpose.Faults, eStreamPurpose.Fuse, eStreamPurpose.Events, eStreamPurpose.Crew,
  eStreamPurpose.Ghost, eStreamPurpose.Display, eStreamPurpose.Existence, eStreamPurpose.Identification];

/** A direct damage call can precede encounter dispatch; physical loss effects are emitted once. */
const reportedLosses = new WeakMap<Encounter, WeakSet<SpaceShip>>();

/** A chaff cloud's radius at `time`, km (0: a point reflector, the cloud model off). */
function chaffRadius(object: { kind: eObjectKind; born?: number }, time: number): number {
  const cloud = SENSOR_TUNING.chaffCloud;
  if (!cloud.on || object.kind !== eObjectKind.Chaff || object.born === undefined) return 0;
  return Math.min(cloud.maxRadius_km, cloud.bloom_kms * Math.max(0, time - object.born));
}

/** Snapshot of a reactor flash, including who witnessed it at event time. */
export class ReactorBlast
{
    public readonly pos: Vec2;
    private readonly _witnesses: ReadonlySet<number>;

    public constructor(public readonly shipId: number, pos: Vec2, public readonly time: number, witnesses: Iterable<number>)
    {
        this.pos = { ...pos };
        this._witnesses = new Set(witnesses);
    }

    public SeenBy(observerId: number): boolean
    {
        return this._witnesses.has(observerId);
    }
}

export interface Encounter {
  seed: number;
  tick: number;
  /** Elapsed game time in 1/60 s units, independent of the selected simulation rate. */
  timeTicks: number;
  /** In id order: the flight step runs in this order. */
  ships: SpaceShip[];
  environment: Environment;
  streams: Map<string, () => number>;
  /** What every object gave away on this tick, frozen after flight: the only thing sensors read. */
  snapshot: Signature[];
  torpedoes: Torpedo[];
  nextTorpedoId: number;
  combatReports: BridgeReports;
  /** Optional sector adjudication of an actual hit. True clears the local incident notice. */
  onDamage?: (source: SpaceShip, target: SpaceShip, lost: boolean, time: number) => boolean;
  /** The ids of the last rounds that disarmed and left without a burst (bounded), for the plot. */
  disarmed: number[];
  /** Recent physical warhead bursts (bounded), including those between two render frames. */
  detonations: TorpedoDetonation[];
  /**
   * Drive reactors that went up, newest last (bounded): where and when. Working IRSTs within range
   * register the flash for loss assessment and the plot.
   */
  blasts: ReactorBlast[];
  /**
   * Reactors on a countdown: a lost STERN's own ship, or the stern piece
   * (`pieceId`, an environment object) a broken hull left. Each goes up at `at`.
   */
  countdowns: { shipId: number; pieceId: number | null; at: number }[];
  /** The level's limit on route orders, km/s (speedLimit.ts); none when absent. */
  speedCeiling?: number;
  /**
   * Diagnostics: run the sensing phase in reverse id order. Reading a common snapshot keeps
   * each picture independent of which ship runs first.
   */
  reverseSensing?: boolean;
}

/**
 * A reactor that went up leaves small fast fragments (WEAPON_TUNING.fragments) where it was, about
 * its drift: radar tracks them like rocks for a little while, and they are soon gone.
 */
export function shatter(encounter: Encounter, ship: SpaceShip, time: number, pos = ship.helm.s.pos, vel = ship.helm.s.vel): void {
  const d = WEAPON_TUNING.fragments;
  const random = streamFor(encounter, ship.id, eStreamPurpose.Damage);
  const count = d.min + Math.floor(random() * (d.max - d.min + 1));
  for (let i = 0; i < count; i++) {
    encounter.environment.objects.push({
      id: encounter.environment.nextId++, kind: eObjectKind.Debris, originProject: ship.blueprint.id, pos: { ...pos },
      vel: add(vel, { x: d.spread_kms * gaussian(random), y: d.spread_kms * gaussian(random) }),
      rcs: sizeFactor(ship) * d.rcsShare, ir: 0, expires: time + d.life_s,
    });
  }
}

/**
 * A ship lost, as the sector sees it. A drive loss goes up at once: a flash
 * and fragments, and nothing of the hull is left. A lost STERN goes up after a countdown. A broken
 * hull parts: the bow drifts as the ship's hulk, and the stern piece, a separate contact, goes up
 * after the countdown. A lost bow or a derelict is a dark hulk.
 */
export function shipLost(encounter: Encounter, ship: SpaceShip, loss: eShipLoss, time: number, pose = ship.helm.s,
  eventPoses?: ReadonlyMap<number, SpaceShip['helm']['s']>): void {
  let reported = reportedLosses.get(encounter);
  if (!reported) {
    reported = new WeakSet();
    reportedLosses.set(encounter, reported);
  }
  if (reported.has(ship)) return;
  loseShip(ship, loss, time);
  loss = ship.loss!;
  time = ship.lossAt!;
  reported.add(ship);
  reportCombat(encounter.combatReports, ship.id, time, { kind: 'loss', loss });
  const count = ship.blueprint.payload.crew;
  if (ship.crew.status === eCrewStatus.Dead) {
    reportCombat(encounter.combatReports, ship.id, ship.crew.resolvedAt!, { kind: 'crew-dead', count });
  } else if (ship.crew.status === eCrewStatus.Evacuating) {
    const { min, max } = DAMAGE_TUNING.evacuation_s;
    ship.crew.evacuationAt ??= time + min + streamFor(encounter, ship.id, eStreamPurpose.Crew)() * (max - min);
    reportCombat(encounter.combatReports, ship.id, time, {
      kind: 'crew-evacuation-started', count, evacuationAt: ship.crew.evacuationAt,
    });
  }
  if (loss === eShipLoss.Reactor) {
    explode(encounter, ship, pose.pos, pose.vel, time, eventPoses);
    return;
  }
  if (loss !== eShipLoss.Stern && loss !== eShipLoss.Split) return;
  const random = streamFor(encounter, ship.id, eStreamPurpose.Damage);
  const { min, max } = DAMAGE_TUNING.blastCountdown_s;
  const at = time + min + random() * (max - min);
  let pieceId: number | null = null;
  if (loss === eShipLoss.Split) {
    const piece = WEAPON_TUNING.sternPiece;
    // The stern parts astern along the hull's axis.
    const astern = fromAngle(pose.heading + Math.PI);
    pieceId = encounter.environment.nextId++;
    encounter.environment.objects.push({
      id: pieceId, kind: eObjectKind.Debris, originProject: ship.blueprint.id, pos: { ...pose.pos },
      vel: add(pose.vel, { x: piece.parting_kms * astern.x, y: piece.parting_kms * astern.y }),
      rcs: sizeFactor(ship) * piece.rcsShare, ir: 0, expires: Infinity,
    });
  }
  encounter.countdowns.push({ shipId: ship.id, pieceId, at });
}

/** Crew deadlines continue after hull loss. Crossing a deadline reports its scheduled time. */
function stepCrew(encounter: Encounter, time: number): void {
  for (const ship of encounter.ships) {
    if (ship.loss !== null) shipLost(encounter, ship, ship.loss, ship.lossAt ?? time);
    const crew = ship.crew;
    if (crew.status !== eCrewStatus.Evacuating || crew.evacuationAt === null || crew.evacuationAt > time) continue;
    crew.status = eCrewStatus.Evacuated;
    crew.resolvedAt = crew.evacuationAt;
    reportCombat(encounter.combatReports, ship.id, crew.resolvedAt, { kind: 'crew-evacuated', count: ship.blueprint.payload.crew });
  }
}

/** A reactor goes up here: the local flash and the fragments. */
function explode(encounter: Encounter, ship: SpaceShip, pos: Vec2, vel: Vec2, time: number,
  eventPoses?: ReadonlyMap<number, SpaceShip['helm']['s']>): void {
  recordBlast(encounter, ship, time, pos, eventPoses);
  shatter(encounter, ship, time, pos, vel);
}

/** Countdowns that ran out this tick: the stern (or the stern piece) goes up. */
function stepCountdowns(encounter: Encounter, time: number): void {
  if (encounter.countdowns.length === 0) return;
  const objects = encounter.environment.objects;
  encounter.countdowns = encounter.countdowns.filter((countdown) => {
    if (countdown.at > time) return true;
    const ship = encounter.ships.find((other) => other.id === countdown.shipId);
    const at = countdown.pieceId === null ? -1 : objects.findIndex((object) => object.id === countdown.pieceId);
    if (!ship) {
      // The hulk left the sector: its piece goes with it.
      if (at >= 0) objects.splice(at, 1);
      return false;
    }
    if (countdown.pieceId === null) {
      ship.reactorLost = true;
      explode(encounter, ship, ship.helm.s.pos, ship.helm.s.vel, time);
    } else if (at >= 0) {
      const [piece] = objects.splice(at, 1);
      explode(encounter, ship, piece.pos, piece.vel, time);
    }
    return false;
  });
}

/**
 * The hull library: the intelligence files on every hull commissioned in the sector, their
 * identities and their emitters' parameters as recorded (each unit's own deviation). A CMS
 * recognises a hull only by matching what its ESM measured against these. Built once per change
 * of the sector's ships.
 */
const libraries = new WeakMap<Encounter, { ships: readonly SpaceShip[]; files: HullFile[] }>();
function hullLibrary(encounter: Encounter): readonly HullFile[] {
  const cached = libraries.get(encounter);
  // A departure and an arrival can leave the count unchanged between sensor passes.
  if (cached && cached.ships.length === encounter.ships.length
    && cached.ships.every((ship, index) => ship === encounter.ships[index])) return cached.files;
  const files = encounter.ships.map((ship): HullFile => {
    const units = fingerprintsOf(ship);
    const iff = SENSOR_TUNING.iff;
    const emitters: HullFile['emitters'][number][] = [
      { kind: eEmitterKind.Radar, params: emittedParams(ship.blueprint.radar.emission, units[eEmitterKind.Radar]) },
      { kind: eEmitterKind.Iff, params: emittedParams(iff.interrogator[ship.identity.side], units[eEmitterKind.Iff]) },
      { kind: eEmitterKind.Transponder, params: emittedParams(iff.transponder, units[eEmitterKind.Transponder]) },
      { kind: eEmitterKind.Datalink, params: emittedParams(BandPlan.BurstEmission(BandPlan.NetOf(ship.identity.side)), units[eEmitterKind.Datalink]) },
    ];
    if (ship.blueprint.radar.fireControl.emission.prf_kHz > 0) emitters.push({ kind: eEmitterKind.FireControl, params: emittedParams(ship.blueprint.radar.fireControl.emission, units[eEmitterKind.FireControl]) });
    return { source: ship.id, reply: iffReply(ship.identity), blueprintId: ship.blueprint.id, emitters };
  });
  libraries.set(encounter, { ships: [...encounter.ships], files });
  return files;
}

/** A ship's reactor went up at `pos` (the ship, or its stern piece): recorded once for witnesses within IRST range. */
export function recordBlast(encounter: Encounter, lost: SpaceShip, time: number, pos: Vec2 = lost.helm.s.pos,
  eventPoses?: ReadonlyMap<number, SpaceShip['helm']['s']>): void {
  if (encounter.blasts.some((blast) => blast.shipId === lost.id)) return;
  const seenBy = [lost.id];
  const err = irBearingSigma_rad(Infinity);
  for (const observer of encounter.ships) {
    if (observer === lost || sensorEffectiveness(observer, eSensorUnitKey.Irst) === 0) continue;
    const own = eventPoses?.get(observer.id)?.pos ?? observer.helm.s.pos;
    const offset = sub(pos, own);
    if (Math.hypot(offset.x, offset.y) > SENSOR_TUNING.ir.maxRange_km) continue;
    seenBy.push(observer.id);
    const bearing = wrapAngle(angleOf(offset) + err * gaussian(streamFor(encounter, observer.id, eStreamPurpose.Events)));
    const track = observer.sensors.contacts.AssessBlast(own, pos, time, bearing, err, lost.id);
    reportCombat(encounter.combatReports, observer.id, time, { kind: 'blast', bearing, ...(track === undefined ? {} : { track }) });
  }
  encounter.blasts.push(new ReactorBlast(lost.id, pos, time, seenBy));
  if (encounter.blasts.length > BLASTS_LIMIT) encounter.blasts.shift();
}

/** All responders transmit. Only a single reply in the measured gate can be decoded. */
function iffAnswer(encounter: Encounter, ship: SpaceShip, track: ContactRecord, time: number, bearings: number[]): IffResponse | null | undefined {
  const matches = ContactQueries.Gate(track, ship.helm.s.pos, time, bearings);
  let answer: IffResponse | null | undefined = null;
  for (let index = 0; index < encounter.ships.length; index++) {
    const other = encounter.ships[index];
    if (other === ship || !withinPicture(ship.helm.s.pos, other.helm.s.pos) || !matches(other.helm.s.pos, index)) continue;
    const reply = interrogate(other, ship);
    if (!reply) continue;
    // XPDR can give everyone a full name. Only a second, private path authenticates a fleet mate.
    const secure = !other.transponder.On || answersSecurely(other, ship);
    if (other.transponder.On) other.transponder.Answer(time, other.helm.s.pos, other.helm.s.vel, reply);
    if (secure) other.units.avionics.comms.Burst(time);
    answer = answer === null ? { Source: other.id, Reply: secure ? reply : { ...reply, publicOnly: true } } : undefined;
  }
  return answer;
}

/** How many reactor blasts the encounter remembers. */
const BLASTS_LIMIT = 32;

/** How many disarmed round ids the encounter remembers. */
const DISARMED_LIMIT = 64;

/** Torpedo ids start here, above ship and environment ids. */
export const TORPEDO_IDS = 500_000;

export function emptyEnvironment(): Environment {
  return { fields: [], objects: [], nextId: ENVIRONMENT_IDS };
}

export function createEncounter(seed: number, ships: SpaceShip[], environment: Environment = emptyEnvironment()): Encounter {
  return {
    seed, tick: 0, timeTicks: 0, ships: [...ships].sort((a, b) => a.id - b.id), environment, streams: new Map(), snapshot: [],
    torpedoes: [], nextTorpedoId: TORPEDO_IDS, combatReports: new Map(), disarmed: [], detonations: [], blasts: [], countdowns: [],
  };
}

/** A 32-bit integer mix (the murmur3 finaliser), for deriving stream seeds. */
function mix(h: number): number {
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/** The random stream of one (ship, purpose) pair, derived from the encounter seed. */
export function streamFor(encounter: Encounter, shipId: number, purpose: eStreamPurpose): () => number {
  const key = `${shipId}:${purpose}`;
  let stream = encounter.streams.get(key);
  if (!stream) {
    const seed = mix(mix(mix(encounter.seed) ^ (shipId + 1)) ^ (PURPOSES.indexOf(purpose) + 1));
    stream = createRng(seed);
    encounter.streams.set(key, stream);
  }
  return stream;
}

function issueOrders(encounter: Encounter, dt: number): void {
  for (const ship of encounter.ships) {
    if (ship.weapons.destroyed) continue;
    ship.weapons.rounds = encounter.torpedoes.filter((torpedo) => torpedo.ownerId === ship.id);
    if (ship.helm.dt !== dt) setFlightStep(ship.helm, dt);
    for (const order of ship.controller.orders(ship, dt)) applyOrder(ship, order, encounterTime(encounter), encounter.speedCeiling);
  }
}

function fly(encounter: Encounter, dt: number): void {
  for (const ship of encounter.ships) {
    if (ship.weapons.destroyed) {
      // A wreck has no drive or pilot: it drifts. Skipping the flight model keeps wrecks cheap.
      const s = ship.helm.s;
      s.pos = { x: s.pos.x + s.vel.x * dt, y: s.pos.y + s.vel.y * dt };
      ship.helm.thrust = 0;
      ship.helm.rcsTranslation = 0;
      ship.helm.rcsTorque = 0;
      ship.helm.rcsVector = undefined;
      continue;
    }
    syncFlightUnits(ship);
    stepFlightState(ship.helm, dt);
  }
}

/** Space moves on; chaff and flares asked for this tick leave their ships; DRFM periods start and end. */
function stepSpace(encounter: Encounter, time: number, dt: number): SpaceObject[] {
  const environment = encounter.environment;
  // Sensors see only survivors. A round can also cross a decoy before it expires during this step.
  const expired: SpaceObject[] = [];
  if (encounter.torpedoes.length) for (const object of environment.objects) {
    if (object.expires === undefined || object.expires > time || object.expires <= time - dt) continue;
    expired.push({ ...object, pos: add(object.pos, scale(object.vel, dt)) });
  }
  stepEnvironment(environment, time, dt);
  for (const ship of encounter.ships) {
    const random = streamFor(encounter, ship.id, eStreamPurpose.Ew);
    while (ship.ew.pendingDrops > 0) {
      ship.ew.pendingDrops--;
      const { chaff, flare, decoyEject_kms } = SENSOR_TUNING;
      // One mixed kit: the chaff and the flare leave together, in one random direction.
      const eject = fromAngle(2 * Math.PI * random(), decoyEject_kms);
      const release = () => ({ id: environment.nextId++, pos: { ...ship.helm.s.pos }, vel: add(ship.helm.s.vel, eject) });
      environment.objects.push(
        (() => {
          // The peak the cloud blooms to; at release its dipoles are still packed.
          const { lo, hi } = chaffPeakRcs(ship.blueprint);
          const peak = lo + (hi - lo) * random();
          return { ...release(), kind: eObjectKind.Chaff as const, rcs: 0, ir: 0, initial: peak, born: time, expires: time + chaff.life_s };
        })(),
        { ...release(), kind: eObjectKind.Flare, rcs: 0, ir: flare.ir, initial: flare.ir, born: time, expires: time + flare.life_s },
      );
    }
    const drfm = ship.ew.drfm;
    const suite = ewSuite(ship);
    if (drfm.requested && time >= drfm.ready && suite.drfmGhosts > 0) {
      const d = SENSOR_TUNING.drfm;
      drfm.ghosts = Array.from({ length: suite.drfmGhosts }, (_, i) => ({
        key: 1_000_000 + ship.id * 10_000 + drfm.activations * suite.drfmGhosts + i,
        range_km: d.rangeSpread_km * (2 * random() - 1),
        radial_kms: d.radialSpread_kms * (2 * random() - 1),
        bearing: 0,
      }));
      drfm.activations++;
      drfm.duration_s = suite.drfmActive_s;
      drfm.until = time + drfm.duration_s;
      drfm.ready = drfm.until + suite.drfmReload_s;
    }
    drfm.requested = false;
    if (time >= drfm.until) drfm.ghosts = [];
  }
  return expired.length ? environment.objects.concat(expired) : environment.objects;
}

function balanceEnergy(_encounter: Encounter): void {}
function collectEmissions(_encounter: Encounter): void {}

/** Radar cross-section in profile, m²: the hull's silhouette times its skin (classifier.hullRcs). */
function sizeFactor(ship: SpaceShip): number {
  return hullRcs(ship.blueprint);
}

/** A navigation beacon's ESM power: its peak through its fan beam (every listener lies in its plane). */
function beaconEsmPower(): number {
  const beacon = SENSOR_TUNING.beacon;
  return esmPowerOfEirp(eirp_W(beacon.peakPower_kW, beacon.gain_dBi), SENSOR_TUNING.beaconEmission.band_GHz);
}

/** A beacon's illumination for passive radar: its average power over its fan beam's solid angle, every scan. */
export function beaconIllumination(): { power: number } & Illumination {
  const beacon = SENSOR_TUNING.beacon;
  return { power: beaconEsmPower(), power_W: averagePower_kW(beacon.peakPower_kW, SENSOR_TUNING.beaconEmission) * 1_000,
    solidAngle_sr: 4 * Math.PI / 10 ** (beacon.gain_dBi / 10), frame_s: SENSOR_TUNING.radar.scan_s, band_GHz: SENSOR_TUNING.beaconEmission.band_GHz };
}

/** A torpedo's active seeker as ESM hears it: through its sidelobes, or its main lobe on the target it homes on. */
function seekerEsmPower(type: TorpedoType, mainLobe: boolean): number {
  const seeker = TORPEDOES[type].seeker.active!;
  return esmPowerOf({ peakPower_kW: seeker.peakPower_kW, aperture_m2: seeker.aperture_m2, emission: seeker.emission }, mainLobe);
}

/** An active seeker's illumination for passive radar: its average power spread over the sky it searches, every scan. */
function seekerIllumination(type: TorpedoType): { power: number } & Illumination {
  const seeker = TORPEDOES[type].seeker.active!;
  return { power: seekerEsmPower(type, false), power_W: averagePower_kW(seeker.peakPower_kW, seeker.emission) * 1_000,
    solidAngle_sr: 4 * Math.PI, frame_s: SENSOR_TUNING.radar.scan_s, band_GHz: seeker.emission.band_GHz };
}

/** A jammer buoy's noise at its share of the buoy transmitter. */
const buoyDensity = (share: number): number => jammerDensity(SENSOR_TUNING.buoyJammer, share);

/** A unit made exactly to its model (a torpedo's seeker: one of thousands, nobody keeps its fingerprint). */
const NO_DEVIATION: Fingerprint = { carrier: 0, prf: 0, pulse: 0 };

/** A navigation beacon on its channel, or a jammer buoy's noise: each its own unit. */
function navTransmissions(object: Environment['objects'][number]): Transmission[] {
  if (object.channel !== undefined) {
    return [{ kind: eEmitterKind.Radar, power: beaconEsmPower(),
      params: emittedParams(SENSOR_TUNING.beaconEmission, fingerprintOf(`object:${object.id}`, eEmitterKind.Radar), object.channel + 1) }];
  }
  if (object.jamming) {
    return [{ kind: eEmitterKind.Jammer, power: jammerEsmPower(SENSOR_TUNING.buoyJammer, SENSOR_TUNING.buoyEmission.band_GHz, object.jamming), bandwidth_MHz: SENSOR_TUNING.buoyJammer.bandwidth_MHz, params: emittedParams(SENSOR_TUNING.buoyEmission, fingerprintOf(`object:${object.id}`, eEmitterKind.Jammer)) }];
  }
  return [];
}

/** Each ship's emitters' fingerprints, drawn once from its hull and slot. */
type ShipEmitter = Exclude<eEmitterKind, eEmitterKind.Seeker | eEmitterKind.Equipment>;
const fingerprints = new WeakMap<SpaceShip, Record<ShipEmitter, Fingerprint>>();
function fingerprintsOf(ship: SpaceShip): Record<ShipEmitter, Fingerprint> {
  let units = fingerprints.get(ship);
  if (!units) {
    const hull = `${ship.identity.side}:${ship.identity.pennant}:${ship.identity.name}`;
    units = { [eEmitterKind.Radar]: fingerprintOf(hull, eEmitterKind.Radar), [eEmitterKind.FireControl]: fingerprintOf(hull, eEmitterKind.FireControl), [eEmitterKind.Jammer]: fingerprintOf(hull, eEmitterKind.Jammer),
      [eEmitterKind.Iff]: fingerprintOf(hull, eEmitterKind.Iff), [eEmitterKind.Transponder]: fingerprintOf(hull, eEmitterKind.Transponder),
      [eEmitterKind.Datalink]: fingerprintOf(hull, eEmitterKind.Datalink) };
    fingerprints.set(ship, units);
  }
  return units;
}

/** When each ship last interrogated (IFF bursts, heard by ESM), s. */
const iffBursts = new WeakMap<SpaceShip, { interrogated: number }>();
function burstsOf(ship: SpaceShip): { interrogated: number } {
  let bursts = iffBursts.get(ship);
  if (!bursts) {
    bursts = { interrogated: -Infinity };
    iffBursts.set(ship, bursts);
  }
  return bursts;
}

/**
 * Every transmission of a ship this tick: its search radar on its channel, its LOCK (heard
 * by the locked contact only), its noise jammer, and the IFF bursts of the last `burst_s`.
 */
function transmissionsOf(ship: SpaceShip, time: number, held: ContactRecord | undefined): Transmission[] {
  const out = equipmentTransmissions(ship);
  const units = fingerprintsOf(ship);
  const radar = ship.sensors.radar;
  const radarPower = radarEffectiveness(ship);
  if (radar.on && radarPower > 0) {
    out.push({ kind: eEmitterKind.Radar, power: esmPowerOf(radar.spec, false, radarPower), params: emittedParams(radar.spec.emission, units[eEmitterKind.Radar], radar.channel + 1) });
  }
  if (held) {
    // Only the object the beam lies on hears the LOCK (none: it lights empty space).
    out.push({ kind: eEmitterKind.FireControl, power: esmPowerOf(radar.spec.fireControl, true, fireControlEffectiveness(ship)), receiverId: radar.illuminated ?? NOBODY,
      params: emittedParams(ship.blueprint.radar.fireControl.emission, units[eEmitterKind.FireControl]) });
  }
  const ew = ewEffectiveness(ship);
  if (ship.ew.jammer && ew > 0) out.push({ kind: eEmitterKind.Jammer, power: jammerEsmPower(ewSuite(ship).jammer, ewSuite(ship).emission.band_GHz, ew), bandwidth_MHz: ewSuite(ship).jammer.bandwidth_MHz, params: emittedParams(ewSuite(ship).emission, units[eEmitterKind.Jammer]) });
  const bursts = burstsOf(ship);
  const iff = SENSOR_TUNING.iff;
  if (time - bursts.interrogated <= iff.burst_s) {
    out.push({ kind: eEmitterKind.Iff, power: esmPowerOfEirp(eirp_W(iff.interrogatorPower_kW, iff.interrogatorGain_dBi), iff.interrogator[ship.identity.side].band_GHz), params: emittedParams(iff.interrogator[ship.identity.side], units[eEmitterKind.Iff]) });
  }
  out.push(...ship.units.avionics.comms.Transmissions(time, units[eEmitterKind.Datalink]));
  out.push(...ship.beacon.Transmissions(time, units[eEmitterKind.Datalink]));
  if (ship.transponder.Reply(time) !== null) out.push({ kind: eEmitterKind.Transponder, power: esmPowerOfEirp(eirp_W(iff.transponderPower_kW, iff.transponderGain_dBi), iff.transponder.band_GHz), params: emittedParams(iff.transponder, units[eEmitterKind.Transponder]) });
  return out;
}

/**
 * Radiator heat: hotel and active-emitter loads on the fixed IR calibration.
 * This instantaneous proxy makes a wreck's radiators cold; it does not model heat storage.
 */
function radiatorHeat(ship: SpaceShip, transmissions: readonly Transmission[]): number {
  if (ship.weapons.destroyed) return 0;
  const active = new Set(transmissions.map((transmission) => transmission.kind));
  return radiatorIntensity(ship.blueprint, {
    radar: active.has(eEmitterKind.Radar), fireControl: active.has(eEmitterKind.FireControl),
    jammer: active.has(eEmitterKind.Jammer), iff: active.has(eEmitterKind.Iff),
    transponder: active.has(eEmitterKind.Transponder),
  });
}

/** The receiver of a transmission nobody hears. */
const NOBODY = -1;

/** All receivers sample the same geometry and repeater motion before a beam is addressed. */
function takeSnapshot(encounter: Encounter, time: number): void {
  const ships: Signature[] = encounter.ships.map(ship => {
    const ew = ewEffectiveness(ship);
    const radar = ship.sensors.radar;
    const radarPower = radarEffectiveness(ship);
    const { ghosts, duration_s, until } = ship.ew.drfm;
    const drfm = ew > 0 && ghosts.length ? ghosts : null;
    return {
      id: ship.id, kind: eObjectKind.Ship, blueprintId: ship.blueprint.id, wreck: ship.loss !== null,
      broadcastRole: eBroadcastRole.Ship, pos: { ...ship.helm.s.pos }, vel: { ...ship.helm.s.vel }, heading: ship.helm.s.heading,
      // A ship whose reactor went up is gone: nothing of it echoes or glows.
      rcs: ship.reactorLost ? 0 : sizeFactor(ship), aspectDependent: true, ir: 0,
      throttle: ship.helm.thrust, reply: ship.transponder.Reply(time) ?? undefined,
      radar: radar.on && radarPower > 0 ? { power: esmPowerOf(radar.spec, false, radarPower), channel: radar.channel,
        power_W: radarPower * radar.spec.averagePower_kW * 1_000, solidAngle_sr: searchSolidAngle(radar.spec), frame_s: radarFrame(radar),
        band_GHz: radar.spec.emission.band_GHz } : null,
      jammer: ship.ew.jammer ? jammerDensity(ewSuite(ship).jammer, ew) : 0, drfm,
      markerMotion: drfm && duration_s > 0 ? { age_s: time - (until - duration_s), duration_s } : undefined,
    };
  });
  const objects: Signature[] = encounter.environment.objects.map((object) => ({
    broadcastRole: object.chart ? eBroadcastRole.Nav : undefined,
    id: object.id, kind: object.kind, blueprintId: object.originProject, pos: { ...object.pos }, vel: { ...object.vel }, heading: 0, rcs: object.rcs,
    cloudRadius_km: chaffRadius(object, time),
    aspectDependent: false, ir: object.ir, irClass: object.ir > 0 ? (object.radius_km ? eSpectralClass.Body : eSpectralClass.Flare) : null, throttle: 0,
    transmissions: navTransmissions(object),
    // A navigation beacon is a weak transmitter (a sixtieth of a warship's radar): heard far by
    // ESM, but its echoes light passive radar only close to it.
    radar: object.channel !== undefined ? { ...beaconIllumination(), channel: object.channel } : null,
    jammer: object.jamming ? buoyDensity(object.jamming) : 0, drfm: null,
  }));
  const torpedoes: Signature[] = encounter.torpedoes.map((torpedo) => {
    const spec = TorpedoCatalogue.ForRound(torpedo);
    // Only an active seeker transmits; semi-active and anti-radiation seekers are silent.
    const active = torpedo.mode === eGuidanceMode.Active;
    const illuminated = activeSeekerIllumination(torpedo);
    return {
      id: torpedo.id, kind: eObjectKind.Torpedo, pos: { ...torpedo.pos }, vel: { ...torpedo.vel }, heading: 0, rcs: spec.rcs,
      aspectDependent: false, ir: torpedo.burning ? spec.ir : 0, irClass: torpedo.burning ? eSpectralClass.Chemical : null, throttle: 0,
      // Its sidelobes reach everyone; the target it homes on sits in its main lobe.
      transmissions: active ? [{ kind: eEmitterKind.Seeker, power: seekerEsmPower(torpedo.type, false), params: emittedParams(spec.seeker.active!.emission, NO_DEVIATION),
        boresight: illuminated !== null ? { receiverId: illuminated, power: seekerEsmPower(torpedo.type, true) } : undefined }] : [],
      radar: active ? { ...seekerIllumination(torpedo.type), channel: spec.seeker.active!.channel } : null,
      jammer: 0, drfm: null, ownerId: torpedo.ownerId,
    };
  });
  encounter.snapshot = [...ships, ...objects, ...torpedoes];
  // Address the physical beam on that same scene, then publish the resulting emissions and heat.
  for (let i = 0; i < ships.length; i++) {
    const ship = encounter.ships[i];
    const own = ships[i];
    const radar = ship.sensors.radar;
    const aim = radar.fireControlOn ? lockAim(ship, time) : undefined;
    radar.illuminated = aim ? illuminatedObject(radar.spec, own, encounter.snapshot, aim) : null;
    const held = radar.fireControlOn ? fireControlTrack(ship, radar.lock, time) : undefined;
    own.transmissions = transmissionsOf(ship, time, held);
    if (held && radar.illuminated !== null) {
      own.directedRadar = { receiverId: radar.illuminated, power: esmPowerOf(radar.spec.fireControl, true, fireControlEffectiveness(ship)) };
    }
    const plume = propulsionIntensity(ship.blueprint, ship.helm);
    const radiators = radiatorHeat(ship, own.transmissions);
    own.ir = ship.reactorLost ? 0 : plume.main + plume.rcs + radiators;
    own.irClass = Math.max(plume.main, plume.rcs) > radiators
      ? (plume.main >= plume.rcs && ship.blueprint.thruster.engine.cycle === ePropulsionCycle.Fusion ? eSpectralClass.Fusion : eSpectralClass.Ntr)
      : radiators > 0 ? eSpectralClass.Radiator : null;
  }
}

/** Reject distant sources before allocating a sensor look for this observer. */
function withinPicture(a: Vec2, b: Vec2): boolean {
  const x = a.x - b.x, y = a.y - b.y;
  return x * x + y * y <= SENSOR_TUNING.contactRange_km ** 2;
}

/** Each ship samples the snapshot with its own sensors and random streams, then updates its tracks. */
function sense(encounter: Encounter, nextTime: number, time: number, dt: number): void {
  const reservedByOwner = new Map<number, Set<number>>();
  for (const { ownerId, trackNumber } of encounter.torpedoes) {
    const numbers = reservedByOwner.get(ownerId);
    if (numbers) numbers.add(trackNumber);
    else reservedByOwner.set(ownerId, new Set([trackNumber]));
  }
  const others: Signature[] = [];
  const library = hullLibrary(encounter);
  // Each CMS reads the snapshot and writes only its own ship, so the order cannot matter; the
  // diagnostic reverse order checks that it does not.
  const indices = encounter.ships.map((_, index) => index);
  if (encounter.reverseSensing) indices.reverse();
  const bodies = largeBodies(encounter.environment);
  for (const index of indices) {
    const ship = encounter.ships[index];
    if (ship.weapons.destroyed) continue;
    const own = encounter.snapshot[index];
    const bearings: number[] = [];
    others.length = 0;
    for (const signature of encounter.snapshot) {
      if (signature.id !== ship.id && signature.ownerId !== ship.id && withinPicture(own.pos, signature.pos)) {
        others.push(signature);
      }
    }
    const context: SenseContext = {
      Ship: ship, Own: own, Others: others, Environment: encounter.environment, Bodies: bodies, Library: library,
      SampleEsm: crossedInterval(encounter.timeTicks, nextTime, SENSOR_TUNING.esm.update_s, ship.id - 1),
      SampleIr: crossedInterval(encounter.timeTicks, nextTime, SENSOR_TUNING.ir.update_s, ship.id - 1),
      Reserved: reservedByOwner.get(ship.id) ?? new Set<number>(),
      SearchEffectiveness: radarEffectiveness(ship), FireControlEffectiveness: fireControlEffectiveness(ship),
      CmsEffectiveness: sensorEffectiveness(ship, eSensorUnitKey.Cms), EsmEffectiveness: sensorEffectiveness(ship, eSensorUnitKey.Esm),
      IrstEffectiveness: sensorEffectiveness(ship, eSensorUnitKey.Irst), PclEffectiveness: sensorEffectiveness(ship, eSensorUnitKey.Pcl),
      EsmScale: esmReceiveScale(ship),
      Random: purpose => streamFor(encounter, ship.id, purpose),
      AimLock: () => lockAim(ship, time) ?? null,
      HoldsFireControl: track => fireControlTrack(ship, track, time) !== undefined,
      Interrogate: track => {
        // The interrogation and any reply are bursts on the air: every ESM in range hears them. The
        // secure challenge goes out on the comms terminal's net.
        burstsOf(ship).interrogated = time;
        ship.units.avionics.comms.Burst(time);
        return iffAnswer(encounter, ship, track, time, bearings);
      },
      CallContacts: () => callContacts(encounter.combatReports, ship, own.pos, time),
    };
    const radar = ship.sensors.radar;
    const before = radar.lock === null ? undefined : ship.sensors.contacts.RecordByNumber(radar.lock);
    ship.units.avionics.cms.Update(context, time, dt);
    if (before && radar.lock !== null) {
      const after = ship.sensors.contacts.RecordByNumber(radar.lock);
      if (after && before.reference !== after.reference) followEcho(encounter, ship, before, after);
    }
  }
}

/** Only a transfer during sensing carries the old selection forward. Manual orders run before
 * this interval. The original tube list and the channel check at execution still apply. */
function followEcho(encounter: Encounter, ship: SpaceShip, from: ContactRecord, to: ContactRecord): void {
  const follow = (request: { track: number; reference: number }) => {
    if (request.track !== from.number || request.reference !== from.reference) return;
    request.track = to.number;
    request.reference = to.reference;
  };
  for (const request of ship.weapons.launches) follow(request);
  if (ship.weapons.salvo) follow(ship.weapons.salvo);
  if (from.number === to.number) return;
  for (const torpedo of encounter.torpedoes) {
    if (torpedo.ownerId !== ship.id || torpedo.trackNumber !== from.number) continue;
    if (TorpedoCatalogue.ForRound(torpedo).midcourse?.mode === eGuidanceMode.SemiActive) torpedo.trackNumber = to.number;
  }
}

/** The projection lasts one pass. Its announcement history lives with the owner. */
function callContacts(reports: BridgeReports, ship: SpaceShip, origin: Vec2, time: number): void {
  const picture = ship.sensors.contacts;
  for (const track of picture.BridgeRecords) {
    picture.CallsFor(track).Update(track, ship.identity.side, origin, time, reports, ship.id);
  }
}

/** Each dwell starts from the last held echo, including an automatic transfer. */
function lockAim(ship: SpaceShip, time: number): LockAim | undefined {
  const track = fireControlTrack(ship, ship.sensors.radar.lock, time);
  if (!track) return undefined;
  const pos = ContactQueries.Position(track, time)!;
  // The track's RV centres the LOCK's velocity gate; its error is the velocity's along the line.
  const own = ship.helm.s;
  return { pos, uncertainty: track.uncertainty,
    radial: radialVelocity({ pos: own.pos, vel: own.vel } as Signature, { pos, vel: track.vel }),
    radialSigma: Math.sqrt(track.velocityVariance) };
}

/** A fresh ship update is independent of any observation made by the round itself. */
function supportEstimate(torpedo: Torpedo, owner: SpaceShip | undefined, time: number): AimPoint | undefined {
  const mode = TorpedoCatalogue.ForRound(torpedo).midcourse?.mode;
  const locked = owner && sensorEffectiveness(owner, eSensorUnitKey.Cms) > 0
    ? mode === eGuidanceMode.SemiActive ? lockedTrack(owner, torpedo.trackNumber, time)
      : mode === eGuidanceMode.Command ? launchTrack(owner, torpedo.trackNumber) : undefined
    : undefined;
  const track = locked?.status === eTrackStatus.Confirmed ? locked : undefined;
  return track ? { pos: ContactQueries.Position(track, time)!, vel: track.vel } : undefined;
}

/**
 * The first aim point: the track's estimate, or for a bearing-only emitter a point far along its
 * bearing (the anti-radiation seeker looks along that line).
 */
function launchAim(ship: SpaceShip, track: ContactRecord, time: number): Torpedo['aim'] {
  if (track.pos !== null) return { pos: ContactQueries.Position(track, time)!, vel: { ...track.vel }, time };
  const along = fromAngle(track.bearing, WEAPON_TUNING.guidance.bearingAim_km);
  return { pos: { x: ship.helm.s.pos.x + along.x, y: ship.helm.s.pos.y + along.y }, vel: { ...ship.helm.s.vel }, time };
}

/**
 * What a fitted receiver supplies: a detected physical target, a commanded track estimate, or
 * nothing. Command guidance never converts an observer's track into a hidden physical target.
 */
function acquire(encounter: Encounter, torpedo: Torpedo, owner: SpaceShip | undefined, mode: eGuidanceMode, center: Vec2, time: number): number | (AimPoint & { ghostKey?: number; ghostSourceId?: number }) | null {
  if (mode === eGuidanceMode.Command) {
    const track = owner && sensorEffectiveness(owner, eSensorUnitKey.Cms) > 0 ? launchTrack(owner, torpedo.trackNumber) : undefined;
    return track ? { pos: ContactQueries.Position(track, time)!, vel: { ...track.vel } } : null;
  }
  const seeker = TorpedoCatalogue.ForRound(torpedo).seeker;
  const others = encounter.snapshot.filter((object) => object.id !== torpedo.ownerId && object.kind !== eObjectKind.Torpedo);
  if (mode === eGuidanceMode.Infrared) {
    // The hottest source in view that its brightness lets the seeker pick up: a drive that burns,
    // or a flare dropped to decoy it.
    const infrared = seeker.infrared!;
    let best: number | null = null;
    let bestHeat = 0;
    for (const object of others) {
      if (object.ir <= 0 || !inView(infrared.fov_deg, torpedo.pos, center, object.pos)) continue;
      const range = Math.max(1, Math.hypot(object.pos.x - torpedo.pos.x, object.pos.y - torpedo.pos.y));
      if (range > irPickupRange(torpedo.type, object.ir)) continue;
      const heat = object.ir / (range * range);
      if (heat > bestHeat) {
        best = object.id;
        bestHeat = heat;
      }
    }
    return best;
  }
  if (mode === eGuidanceMode.AntiRadiation) {
    // The strongest deliberate RF signal above this seeker's own intercept threshold.
    const line = angleOf(sub(center, torpedo.pos));
    let best: number | null = null;
    let bestPower = 0;
    for (const object of others) {
      const loud = antiRadiationMargin(seeker.antiRadiation!, object, torpedo.id, torpedo.pos);
      if (loud < 1) continue;
      // A co-located emitter has no bearing. atan2(0, 0) would point due east.
      const offset = sub(object.pos, torpedo.pos);
      if (offset.x === 0 && offset.y === 0) continue;
      const off = Math.abs(wrapAngle(angleOf(offset) - line));
      if (off <= seeker.antiRadiation!.fov_deg * DEG && loud > bestPower) {
        best = object.id;
        bestPower = loud;
      }
    }
    return best;
  }
  const rangeOf = (object: Signature) => Math.hypot(object.pos.x - torpedo.pos.x, object.pos.y - torpedo.pos.y);
  let snrOf: (object: Signature, rcs: number) => number;
  let fov: number;
  let lit: Signature | undefined;
  let illumination: ReturnType<typeof fireControlBeam> | undefined;
  if (mode === eGuidanceMode.SemiActive) {
    // The reflection of the owner's LOCK: only while it is held, on what that beam lights (the
    // locked object, and chaff, whose dipoles answer both radar channels).
    const semiActive = seeker.semiActive!;
    if (!owner || !lockedTrack(owner, torpedo.trackNumber, time)) return null;
    const key = owner.sensors.radar.illuminated;
    lit = key === null ? undefined : others.find((object) => object.id === key);
    if (!lit) return null;
    const fireControl = owner.sensors.radar.spec.fireControl;
    const effectiveness = fireControlEffectiveness(owner);
    const from = owner.helm.s.pos;
    const aim = lockAim(owner, time);
    if (!aim) return null;
    illumination = fireControlBeam(owner.sensors.radar.spec, from, aim);
    fov = semiActive.fov_deg;
    const noise = seekerNoise(semiActive, torpedo.pos, center, encounter.snapshot);
    snrOf = (object, rcs) => semiActiveSnr(semiActive, fireControl, effectiveness, rcs,
      Math.hypot(object.pos.x - from.x, object.pos.y - from.y), rangeOf(object)) / noise;
  } else {
    const active = seeker.active!;
    fov = active.fov_deg;
    const noise = seekerNoise(active, torpedo.pos, center, encounter.snapshot);
    snrOf = (object, rcs) => activeSnr(active, rcs, rangeOf(object)) / noise;
  }
  // Active: the strongest echo detected. Semi-active: the lit target or chaff it detects.
  let best: number | (AimPoint & { ghostKey: number; ghostSourceId: number }) | null = null;
  let bestScore = 0;
  for (const object of others) {
    if (lit && object !== lit && object.kind !== eObjectKind.Chaff) continue;
    if (illumination && Math.abs(wrapAngle(angleOf(sub(object.pos, owner!.helm.s.pos)) - illumination.bearing)) > illumination.halfWidth) continue;
    // Active transmission and reception share the torpedo's basket. SARH receives there too,
    // but only from physical sources lit by the launcher's separate beam (including chaff).
    if (!inView(fov, torpedo.pos, center, object.pos)) continue;
    // The strongest echo (chaff can win): a ship's by its aspect to the round. The 50 km weighs
    // position against strength: lower (20 km) narrows a decoy's window, the held target sticks;
    // higher (100 km) lets a separated kit keep winning.
    const strength = crossSection(object, torpedo.pos);
    const detected = snrOf(object, crossSection(object, lit ? owner!.helm.s.pos : torpedo.pos)) >= SEEKER_SNR;
    if (detected) {
      const miss = Math.max(0, Math.hypot(object.pos.x - center.x, object.pos.y - center.y) - (object.cloudRadius_km ?? 0));
      const score = strength / (miss + 50);
      if (score > bestScore) { best = object.id; bestScore = score; }
    }
    if (object.drfm?.length && snrOf(object, object.rcs) >= SEEKER_SNR) for (const ghost of object.drfm) {
      const aim = drfmAim(torpedo.pos, object, ghost);
      if (!aim || !inView(fov, torpedo.pos, center, aim.pos)) continue;
      const score = object.rcs / (Math.hypot(aim.pos.x - center.x, aim.pos.y - center.y) + 50);
      if (score > bestScore) { best = { ...aim, ghostKey: ghost.key, ghostSourceId: object.id }; bestScore = score; }
    }
  }
  return best;
}

/**
 * A midcourse-supported round's terminal phase opens `handover_km` from the aim point; otherwise it
 * searches from the tube. Every tick it tries the type's seeker components in order around its
 * current target (or the aim point): semi-active while the owner's LOCK lights the target, then
 * its own radar; an anti-radiation seeker loses a target that stops transmitting and flies on its
 * last estimate until something transmits again.
 */
function updateSeeker(encounter: Encounter, torpedo: Torpedo, owner: SpaceShip | undefined, time: number, dt: number): void {
  const spec = TorpedoCatalogue.ForRound(torpedo);
  const support = spec.midcourse ? supportEstimate(torpedo, owner, time) : undefined;
  const aim = support && !hasSeekerTarget(torpedo) ? support : TorpedoFlight.Estimate(torpedo, time);
  if (!torpedo.seekerOn && (!spec.midcourse || Math.hypot(aim.pos.x - torpedo.pos.x, aim.pos.y - torpedo.pos.y) < spec.midcourse.handover_km)) {
    torpedo.seekerOn = true;
  }
  // Commit at most one observation per step. Ship support is the fallback when none of the
  // fitted receivers reports. A previous id alone cannot refresh the last observation.
  let observed = support;
  if (torpedo.seekerOn) for (const mode of seekerModes(spec)) {
    const target = acquire(encounter, torpedo, owner, mode, aim.pos, time);
    torpedo.mode = mode === eGuidanceMode.Command && target === null ? null : mode;
    torpedo.homing = typeof target === 'number' ? target : null;
    const virtual = target !== null && typeof target !== 'number' ? target.ghostKey : undefined;
    if (virtual !== undefined || torpedo.virtualHoming !== undefined) {
      torpedo.virtualHoming = virtual ?? null;
      torpedo.virtualSourceId = target !== null && typeof target !== 'number' ? target.ghostSourceId ?? null : null;
    }
    const fix = typeof target === 'number' ? encounter.snapshot.find(object => object.id === target) : target;
    if (fix) {
      observed = fix;
      break;
    }
  }
  if (!observed) return;
  TorpedoFlight.Observe(torpedo, observed, time, dt);
}

/** Apply one swept burst at its own pose, after all fuses have sampled the same flight interval. */
function resolveBurst(encounter: Encounter, torpedo: Torpedo, owner: SpaceShip | undefined, burstTime: number,
  burstAt: number, shipStarts: ReadonlyMap<number, SpaceShip['helm']['s']>): void {
  const spec = TorpedoCatalogue.ForRound(torpedo);
  encounter.detonations.push({ id: torpedo.id, ownerId: torpedo.ownerId, homing: torpedo.homing,
    pos: { ...torpedo.pos }, time: burstTime });
  if (encounter.detonations.length > DISARMED_LIMIT) encounter.detonations.shift();
  const eventPoses = new Map(encounter.ships.map(ship => {
    const start = shipStarts.get(ship.id)!;
    const end = ship.helm.s;
    return [ship.id, { ...end, pos: positionAt(start.pos, end.pos, burstAt),
      vel: positionAt(start.vel, end.vel, burstAt),
      heading: start.heading + wrapAngle(end.heading - start.heading) * burstAt }];
  }));
  // The fragment field strikes every ship inside it, whoever's.
  // Battle damage assessment: fragments striking a hull flash, and the owner sees the flash
  // where its track of the round's target stands (inside the fragment radius plus 3σ): HIT.
  const aimed = owner?.sensors.contacts.RecordByNumber(torpedo.trackNumber);
  const aimedAt = aimed && aimed.status !== eTrackStatus.Lost ? ContactQueries.Position(aimed, burstTime) : null;
  const assessed = aimed && aimedAt && Math.hypot(aimedAt.x - torpedo.pos.x, aimedAt.y - torpedo.pos.y)
    <= spec.warhead.fragmentRadius_km + 3 * aimed.uncertainty ? aimed : undefined;
  for (const ship of encounter.ships) {
    if (ship.weapons.destroyed) continue;
    const pose = eventPoses.get(ship.id)!;
    const damage = fragmentDamage(spec, Math.hypot(torpedo.pos.x - pose.pos.x, torpedo.pos.y - pose.pos.y));
    if (damage <= 0) continue;
    const hostile = relationTo(ship.identity.side, owner?.identity.side) === eRelation.Hostile;
    const struck = applyShipDamage(ship, damage, streamFor(encounter, ship.id, eStreamPurpose.Damage), torpedo.pos, burstTime, pose);
    if (assessed && !assessed.assessment) {
      assessed.assessment = eAssessment.Hit;
      assessed.hitAt = burstTime;
    }
    if (struck) {
      reportCombat(encounter.combatReports, ship.id, burstTime, { kind: 'damage', hull: ship.weapons.hull, side: struck.side });
      for (const change of struck.changed) reportCombat(encounter.combatReports, ship.id, burstTime, { kind: 'casualty', ...change });
      if (struck.loss) shipLost(encounter, ship, struck.loss, burstTime, pose, eventPoses);
    }
    const cleared = struck && owner && encounter.onDamage?.(owner, ship, !!struck.loss, burstTime);
    if (ship.id !== torpedo.ownerId && !hostile && !cleared) {
      reportCombat(encounter.combatReports, torpedo.ownerId, burstTime, {
        kind: 'collateral', weapon: torpedo.launchNumber, ship: `${ship.identity.name} ${ship.identity.pennant}`,
      });
    }
  }
  // Every burst is a HIT: on a ship, a decoy, a rock or by collision.
  reportCombat(encounter.combatReports, torpedo.ownerId, burstTime, { kind: 'hit', weapon: torpedo.launchNumber });
}

/** Launches, torpedo guidance and fuses, point defence, and what the radar warning receivers see. */
function resolveWeapons(encounter: Encounter, shipsById: ReadonlyMap<number, SpaceShip>, time: number, dt: number,
  shipStarts: ReadonlyMap<number, SpaceShip['helm']['s']>, roundStarts: ReadonlyMap<Torpedo, Vec2>,
  fuseObjects: readonly SpaceObject[]): void {
  const t = WEAPON_TUNING;
  for (const ship of encounter.ships) {
    const w = ship.weapons;
    const bay = ship.weapons.destroyed ? 0 : ship.units.weapons.bay.effectiveness();
    // Resolve one action. Return only original members still available after this pass.
    const launch = (track: ContactRecord, requested: readonly number[] | null): number[] => {
      if (bay <= 0) return [];
      const size = ship.blueprint.tubeSize;
      const sources = ContactQueries.RecentSources(track, time);
      const locked = !!lockedTrack(ship, track.number, time);
      const cms = sensorEffectiveness(ship, eSensorUnitKey.Cms) > 0;
      const eligible: number[] = [];
      for (const [index, candidate] of w.tubes.entries()) {
        if (requested && !requested.includes(index)) continue;
        if (candidate.loaded === null || candidate.readyAt > time) continue;
        if (LaunchChannel.Available(TorpedoCatalogue.Get(candidate.loaded, size), track, sources, locked, cms)) eligible.push(index);
      }
      const [first, ...pending] = eligible;
      if (first === undefined) return [];
      const tube = w.tubes[first];
      if (!tube?.loaded) return [];
      const type = tube.loaded;
      const model = TorpedoCatalogue.Get(type, size);
      tube.loaded = null;
      const launchNumber = ++ship.weapons.totalLaunches;
      ship.weapons.lastLaunch_s = time;
      encounter.torpedoes.push({
        id: encounter.nextTorpedoId++, ownerId: ship.id, trackNumber: track.number, pos: { ...ship.helm.s.pos },
        launchNumber, type, size, closest: null,
        mode: model.midcourse?.mode ?? null,
        seekerOn: !model.midcourse,
        vel: { ...ship.helm.s.vel }, launchVelocity: { ...ship.helm.s.vel },
        deltaVLeft: model.motor.deltaV_kms, homing: null, burning: false,
        aim: launchAim(ship, track, time), launched: time,
      });
      reportCombat(encounter.combatReports, ship.id, time, { kind: 'launch', weapon: launchNumber, track: track.number });
      return pending;
    };
    for (const request of w.launches) {
      const track = requestedContact(ship, request.track, request.reference);
      if (track) launch(track, request.tube === null ? null : [request.tube]);
    }
    w.launches.length = 0;
    if (w.salvo) {
      const track = requestedContact(ship, w.salvo.track, w.salvo.reference);
      if (!track) w.salvo = null;
      else if (time >= w.salvo.nextAt) {
        const pending = launch(track, w.salvo.pending);
        w.salvo = pending.length ? { ...w.salvo, pending, nextAt: time + t.tubes.salvoInterval_s } : null;
      }
    }
    // Each empty tube's loader feeds it its type from the magazine.
    for (const tube of w.tubes) {
      if (tube.loaded !== null || bay === 0 || w.stores[tube.load] <= 0) continue;
      w.stores[tube.load]--;
      tube.loaded = tube.load;
      tube.readyAt = time + t.tubes.reload_s / bay;
    }
  }
  const sideOf = (id: number) => shipsById.get(id)?.identity.side;
  const survivors: Torpedo[] = [];
  const bursts: { torpedo: Torpedo; burstAt: number }[] = [];
  for (const torpedo of encounter.torpedoes) {
    const spec = TorpedoCatalogue.ForRound(torpedo);
    const owner = shipsById.get(torpedo.ownerId);
    const before = roundStarts.get(torpedo);
    updateSeeker(encounter, torpedo, owner, time, dt);
    // Launches occur at this step's end, after flight and sensing. Receivers can acquire now,
    // but a new round cannot move, arm against the launcher's old pose, or hit before AWAY.
    if (!before) {
      survivors.push(torpedo);
      continue;
    }
    // Fuse: safe until the round first clears its launcher by its fragment radius with a margin.
    // Armed, it bursts within the proximity distance of any ship but the one that fired it
    // (whoever's: a passing civilian too), of an asteroid, a beacon, a buoy, a wreck, chaff or a
    // flare (decoys exist to set it off); or on the way out of a near miss of a live ship whose
    // closest approach fell inside the fragment field.
    const after = torpedo.pos;
    const armedAt = torpedo.armed || !owner ? 0 : spherePass(
      sub(before, shipStarts.get(owner.id)!.pos), sub(after, owner.helm.s.pos),
      spec.warhead.fragmentRadius_km * WEAPON_TUNING.fuse.armMargin).exit;
    torpedo.armed ||= armedAt <= 1;
    const armed = torpedo.armed;
    const passOf = (start: Vec2, end: Vec2, radius = spec.fuse.proximity_km) =>
      spherePass(sub(before, start), sub(after, end), radius, armedAt);
    const closest: NonNullable<Torpedo['closest']>[number][] = [];
    let burstAt = Infinity;
    if (armed) for (const ship of encounter.ships) {
      if (ship.id === torpedo.ownerId) continue;
      const pass = passOf(shipStarts.get(ship.id)!.pos, ship.helm.s.pos);
      burstAt = Math.min(burstAt, pass.entry);
      if (ship.weapons.destroyed) continue;
      if (pass.closest === 1 && pass.closest > armedAt && pass.distance <= spec.warhead.fragmentRadius_km) {
        closest.push({ shipId: ship.id, distance: pass.distance });
      }
      // A real near miss turns from closing to opening inside the active interval. The memory
      // covers a closest approach exactly on the previous step's boundary, without backdating it.
      const turning = pass.closest > armedAt && pass.closest < 1;
      const opening = armedAt === 0 && pass.closest === 0 && pass.opening
        && torpedo.closest?.some(previous => previous.shipId === ship.id && pass.distance >= previous.distance);
      if ((turning || opening) && pass.distance <= spec.warhead.fragmentRadius_km) {
        burstAt = Math.min(burstAt, pass.closest);
      }
    }
    // A chaff cloud trips the fuse by chance: the thinner the cloud, the likelier a clean pass.
    const clouds: ChaffPass[] = [];
    const cloud = SENSOR_TUNING.chaffCloud;
    if (armed) for (const object of fuseObjects) {
      const from = object.born === undefined ? armedAt : Math.max(armedAt, 1 + (object.born - time) / dt);
      const expiry = object.expires === undefined ? Infinity : 1 + (object.expires - time) / dt;
      if (from > 1 || from >= expiry) continue;
      const start = { x: object.pos.x - object.vel.x * dt, y: object.pos.y - object.vel.y * dt };
      const relativeStart = sub(before, start);
      const relativeEnd = sub(after, object.pos);
      const core = spherePass(relativeStart, relativeEnd, spec.fuse.proximity_km, from);
      if (core.entry < expiry) burstAt = Math.min(burstAt, core.entry);
      if (!cloud.on || object.kind !== eObjectKind.Chaff || core.distance > cloud.maxRadius_km) continue;
      const pass = ChaffPass.Trace(object, relativeStart, relativeEnd, time, dt,
        from, Math.min(1, expiry, burstAt), spec.fuse.proximity_km);
      if (pass) clouds.push(pass);
    }
    // A later entry can trigger first when clouds overlap. Draw once per eligible cloud.
    clouds.sort((a, b) => a.Entry - b.Entry || a.Id - b.Id);
    for (const candidate of clouds) {
      if (candidate.Entry >= burstAt) break;
      const draw = streamFor(encounter, torpedo.ownerId, eStreamPurpose.Fuse)();
      burstAt = Math.min(burstAt, candidate.Trigger(draw, burstAt));
    }
    // The near-miss memory starts once the fuse is armed: a pass before then is not a miss.
    torpedo.closest = closest.length > 0 ? closest : null;
    if (torpedo.deltaVLeft <= 0) torpedo.dryAt ??= time;
    if (burstAt <= 1) {
      torpedo.pos = positionAt(before, after, burstAt);
      bursts.push({ torpedo, burstAt });
      continue;
    }
    // Only the fuse bursts. A round that missed or outlived its fuel or its life disarms and is lost.
    // A torpedo whose seeker target has opened past it has missed. One with no target in its
    // seeker only passed its estimate: it searches on (WEAPON_TUNING.guidance.pastEstimate)
    // until its life runs out.
    const tracking = hasSeekerTarget(torpedo);
    // A real miss needs an armed pass. An empty estimate can guide a search at any time.
    const past = TorpedoFlight.Passed(torpedo, before, time, dt, tracking ? armedAt : 0);
    const opening = past && tracking;
    if (tracking) torpedo.passed = false;
    else if (past) torpedo.passed = true;
    // Its Δv spent and the coast run out, or its life over. The life runs from the last fix on the
    // target (the aim time): a round that held a target (its seeker's or its ship's datalink
    // track) lives lostLifetime_s after losing it; one that never held a target (sent down a
    // bearing) lives its type's life_s from the launch, its only fix.
    const dry = torpedo.dryAt !== undefined && time - torpedo.dryAt >= WEAPON_TUNING.guidance.fuelOut_s;
    const life = torpedo.held === true ? WEAPON_TUNING.guidance.lostLifetime_s : spec.life_s;
    if (opening || dry || time - torpedo.aim.time >= life) {
      const weapon = torpedo.launchNumber;
      reportCombat(encounter.combatReports, torpedo.ownerId, time, opening ? { kind: 'miss', weapon }
        : { kind: 'expired', weapon, reason: dry ? eDisarmReason.Fuel : torpedo.held === true ? eDisarmReason.Lost : eDisarmReason.Unfound });
      encounter.disarmed.push(torpedo.id);
      if (encounter.disarmed.length > DISARMED_LIMIT) encounter.disarmed.shift();
    } else {
      survivors.push(torpedo);
    }
  }
  // The first lethal hit determines crew fate. Break exact ties by global round ID, independent of array order.
  if (bursts.length > 1) bursts.sort((a, b) => a.burstAt - b.burstAt || a.torpedo.id - b.torpedo.id);
  for (const { torpedo, burstAt } of bursts) {
    resolveBurst(encounter, torpedo, shipsById.get(torpedo.ownerId), time - dt + burstAt * dt, burstAt, shipStarts);
  }
  encounter.torpedoes = survivors;
  // Point defence: each mount engages one enemy torpedo in range, nearest first; an empty mount
  // reloads from the reserve.
  for (const ship of encounter.ships) {
    const set = ship.units.weapons.pds.spec.set;
    const effectiveness = ship.weapons.destroyed ? 0 : ship.units.weapons.pds.effectiveness();
    if (effectiveness === 0 || set.mounts === 0) continue;
    const pds = ship.weapons.pds;
    for (const mount of pds.mounts) {
      if (mount.reloadUntil > 0 && time >= mount.reloadUntil) {
        mount.ammo_s = Math.min(set.magazine_s, pds.reserve_s);
        pds.reserve_s -= mount.ammo_s;
        mount.reloadUntil = 0;
      }
      if (mount.ammo_s <= 0 && mount.reloadUntil === 0 && pds.reserve_s > 0) mount.reloadUntil = time + set.reload_s / effectiveness;
    }
    const own = ship.helm.s.pos;
    const range = (torpedo: Torpedo) => Math.hypot(torpedo.pos.x - own.x, torpedo.pos.y - own.y);
    const incoming = encounter.torpedoes
      .filter((torpedo) => relationTo(ship.identity.side, sideOf(torpedo.ownerId)) === eRelation.Hostile && range(torpedo) <= set.range_km)
      .sort((a, b) => range(a) - range(b));
    let next = 0;
    for (const mount of pds.mounts) {
      if (mount.ammo_s <= 0 || mount.reloadUntil > 0) continue;
      const target = incoming[next++];
      if (!target) break;
      mount.ammo_s = Math.max(0, mount.ammo_s - dt);
      if (streamFor(encounter, ship.id, eStreamPurpose.Weapons)() < 1 - Math.exp(-set.killRate_s * effectiveness * dt)) {
        encounter.torpedoes = encounter.torpedoes.filter((torpedo) => torpedo !== target);
        reportCombat(encounter.combatReports, target.ownerId, time, { kind: 'intercepted', weapon: target.launchNumber });
        reportCombat(encounter.combatReports, ship.id, time, { kind: 'defence' });
      }
    }
  }
  reportRadarWarnings(encounter, time);
}

function appendFor<T>(groups: Map<number, T[]>, key: number, item: T): void {
  const group = groups.get(key);
  if (group) group.push(item);
  else groups.set(key, [item]);
}

/** Match warnings to recent FCR intercepts in the receiver's own picture.
 * Two beams on one possible emitter are ambiguous, even across STT and ICW. */
function correlateBeams(ship: SpaceShip, time: number): void
{
    const rwr = ship.rwr;
    if (!rwr.lock && !rwr.launch)
    {
        rwr.lockReferences = [];
        rwr.launchReferences = [];
        return;
    }
    const own = ship.helm.s.pos;
    const err = SENSOR_TUNING.classifier.hostileActBearing_rad / Math.sqrt(SENSOR_TUNING.esm.bearingGate);
    const matches = [...rwr.lockBearings, ...rwr.launchBearings].map(bearing =>
    {
        const candidates = ship.sensors.contacts.OnBearing(own, bearing, err, time,
            track => track.emitters?.some(estimate => estimate.kind === eEmitterKind.FireControl
                && time - estimate.heard <= 2 * SENSOR_TUNING.esm.update_s) ?? false);
        return candidates.length === 1 ? candidates[0].reference : undefined;
    });
    const unique = (ref: number | undefined): ref is number =>
        ref !== undefined && matches.indexOf(ref) === matches.lastIndexOf(ref);
    rwr.lockReferences = matches.slice(0, rwr.lockBearings.length).filter(unique);
    rwr.launchReferences = matches.slice(rwr.lockBearings.length).filter(unique);
}

/** Group emitters by receiver once, after damage and point defence have been resolved. */
function reportRadarWarnings(encounter: Encounter, time: number): void {
  const locks = new Map<number, SpaceShip[]>();
  const seekersByTarget = new Map<number, Torpedo[]>();
  const illuminations = new Map<number, SpaceShip[]>();
  const roundsByOwner = new Map<number, Torpedo[]>();
  for (const torpedo of encounter.torpedoes) {
    appendFor(roundsByOwner, torpedo.ownerId, torpedo);
    const illuminated = activeSeekerIllumination(torpedo);
    if (illuminated !== null) appendFor(seekersByTarget, illuminated, torpedo);
  }
  for (const ship of encounter.ships) {
    if (ship.weapons.destroyed) continue;
    const radar = ship.sensors.radar;
    const mode = fireControlMode(ship, roundsByOwner.get(ship.id) ?? [], time);
    if (radar.illuminated === null) continue;
    if (mode === eFireControlMode.Track) appendFor(locks, radar.illuminated, ship);
    if (mode === eFireControlMode.Illuminate) appendFor(illuminations, radar.illuminated, ship);
  }
  for (const ship of encounter.ships) {
    // The radar warning receiver is part of the ESM receiver.
    const listening = sensorEffectiveness(ship, eSensorUnitKey.Esm) > 0;
    if (!listening) ship.rwr.radarSignal = false;
    const previousLock = ship.rwr.lock;
    const previousSeeker = ship.rwr.seeker;
    const own = ship.helm.s.pos;
    const previousLaunch = ship.rwr.launch;
    const bearing = (other: SpaceShip) => angleOf(sub(other.helm.s.pos, own));
    const seekers = listening ? seekersByTarget.get(ship.id) : undefined;
    const lockBearings = (listening ? locks.get(ship.id) : undefined)?.map(bearing) ?? [];
    const launchBearings = (listening ? illuminations.get(ship.id) : undefined)?.map(bearing) ?? [];
    ship.rwr.lock = lockBearings.length > 0;
    ship.rwr.launch = launchBearings.length > 0;
    ship.rwr.seeker = seekers !== undefined;
    ship.rwr.lockBearings = lockBearings;
    ship.rwr.launchBearings = launchBearings;
    correlateBeams(ship, time);
    ship.rwr.seekerBearings = seekers?.map((torpedo) => angleOf(sub(torpedo.pos, own))) ?? [];
    // A new warning carries the bearing of the emitter or round that raised it.
    const first = (bearings: readonly number[]) => bearings[0] ?? 0;
    if (ship.rwr.lock && !previousLock) reportCombat(encounter.combatReports, ship.id, time, { kind: 'lock-warning', bearing: first(lockBearings) });
    if (ship.rwr.launch && !previousLaunch) reportCombat(encounter.combatReports, ship.id, time, { kind: 'launch-warning', bearing: first(ship.rwr.launchBearings) });
    if (ship.rwr.seeker && !previousSeeker) reportCombat(encounter.combatReports, ship.id, time, { kind: 'seeker-warning', bearing: first(ship.rwr.seekerBearings) });
  }
}
function runCrew(_encounter: Encounter): void {}

/**
 * Communications: after weapons, so a launch and a LOCK of this tick
 * go out in this tick's report; each terminal forms its report, then the net delivers them.
 */
function communicate(encounter: Encounter, time: number): void {
  for (const ship of encounter.ships) {
    if (ship.weapons.destroyed) continue;
    ship.units.avionics.comms.Report({
      Id: ship.id, Pos: ship.helm.s.pos, Vel: ship.helm.s.vel, Thrusting: ship.helm.thrust > 0,
      Lock: ship.units.avionics.fireControl.LockedTrack, Tracks: ship.sensors.contacts.Records,
      Launches: ship.weapons.totalLaunches, Units: allUnits(ship.units),
    }, time);
    if (ship.beacon.On) ship.beacon.Call(ship.id, ship.helm.s.pos, ship.helm.s.vel, `${SHIP_TYPES[ship.identity.shipType].prefix} ${ship.identity.pennant}`, time);
  }
  CommsNet.Exchange(encounter.ships, largeBodies(encounter.environment));
}

/** One tick: orders → flight → space → energy → emissions → snapshot → sensing → weapons → comms → crew. */
export function stepEncounter(encounter: Encounter, dt: number): void {
  const nextTime = encounter.timeTicks + dt * TICKS_PER_SECOND;
  const time = nextTime * SIM_DT;
  stepCrew(encounter, time);
  stepCountdowns(encounter, time);
  // Settle continuous losses for the elapsed interval, then restore service for new orders.
  for (const ship of encounter.ships) {
    for (const effect of stepShipEffects(ship, time, dt)) {
      if (effect.kind === 'airLow') reportCombat(encounter.combatReports, ship.id, time, { kind: 'air' });
      else shipLost(encounter, ship, effect.loss, time);
    }
    for (const change of stepUnitRepairs(ship, dt)) reportCombat(encounter.combatReports, ship.id, time, { kind: 'casualty', ...change });
    // Every change of power goes to the bridge's log: a SCRAM or POWER DOWN when it begins (after a
    // hit, a fault or an ENG switch), and the restart when the crew brings it back.
    const power = ship.weapons.destroyed ? ship.power : powerState(ship.units);
    if (power !== ship.power) {
      reportCombat(encounter.combatReports, ship.id, time, { kind: 'power', state: power, from: ship.power });
      ship.power = power;
    }
  }
  issueOrders(encounter, dt);
  const shipStarts = new Map(encounter.ships.map(ship => [ship.id,
    { ...ship.helm.s, pos: { ...ship.helm.s.pos }, vel: { ...ship.helm.s.vel } }]));
  fly(encounter, dt);
  const fuseObjects = stepSpace(encounter, time, dt);
  const roundStarts = new Map<Torpedo, Vec2>();
  for (const round of encounter.torpedoes) {
    if (round.launched >= time) continue;
    roundStarts.set(round, round.pos);
    TorpedoFlight.Advance(round, time, dt);
  }
  balanceEnergy(encounter);
  collectEmissions(encounter);
  takeSnapshot(encounter, time);
  const shipsById = new Map<number, SpaceShip>();
  for (const ship of encounter.ships) shipsById.set(ship.id, ship);
  sense(encounter, nextTime, time, dt);
  resolveWeapons(encounter, shipsById, time, dt, shipStarts, roundStarts, fuseObjects);
  communicate(encounter, time);
  // A coarse step may also contain a newly created evacuation's deadline.
  stepCrew(encounter, time);
  runCrew(encounter);
  encounter.tick++;
  encounter.timeTicks = nextTime;
}

/** Game time of the encounter, s. */
export function encounterTime(encounter: Encounter): number {
  return encounter.timeTicks * SIM_DT;
}
