// Encounter: every ship of one battle, the space around them, and the fixed order of one 60 Hz
// tick (ship-systems.md "The tick"). Steps whose units are still stubs are empty and named, so
// each stage fills its own step without reordering the others.
import { createRng } from '../rng';
import { crossedInterval, SIM_DT, TICKS_PER_SECOND } from '../clock';
import { setFlightStep, stepFlightState } from './flightState';
import { applyOrder, emitterTrack, esmReceiveScale, ewEffectiveness, ewSuite, fireControlEffectiveness, fireControlMode, fireControlTrack, interrogate, launchTrack, lockedTrack, radarEffectiveness, rangedTrack, sensorEffectiveness, type SpaceShip } from './spaceShip';
import { FLEET_CLASSES, iffReply, relationTo, type IffReply } from './registry';
import { ENVIRONMENT_IDS, stepEnvironment, type Environment } from '../environment';
import { fireControlBeam, illuminatedObject, radarFrame, recordAfterglow, searchSnrAt, setRadarLock, stepRadar, strobeDensity, type RadarPlot } from '../sensors/radar';
import { stepEsm, stepInfrared, stepPassiveRadar, type BearingPlot } from '../sensors/passive';
import { crossSection, DEG, gaussian, type Signature, type Transmission } from '../sensors/signature';
import { averagePower_kW, eirp_W, esmPowerOf, esmPowerOfEirp, jammerDensity, jammerEsmPower, searchSolidAngle } from '../sensors/radarEquation';
import { emittedParams, fingerprintOf, type Fingerprint } from '../sensors/emission';
import { classifyTrack, hullRcs, type HullFile } from '../sensors/classifier';
import { inTrackGate, recentSources, trackPosition, tracksOnBearing, trackUncertainty, trackVelocity, updateTracker, type Track } from '../sensors/tracker';
import { activeSeekerIllumination, guidance, hasSeekerTarget, stepTorpedo, type AimPoint, type Torpedo } from '../weapons/torpedo';
import { positionAt, spherePass, type TorpedoDetonation } from '../weapons/fuse';
import { fragmentDamage, irPickupRange, launchRequiresIllumination, TORPEDOES, bearingEngageable, seekerModes, type TorpedoType } from '../weapons/torpedoBlueprints';
import { activeSnr, antiRadiationMargin, inView, SEEKER_SNR, seekerNoise, semiActiveSnr } from '../weapons/seeker';
import { drfmAim } from '../sensors/radarEcho';
import { WEAPON_TUNING } from '../weapons/tuning';
import { reportCombat, type BridgeReports, type CombatDetail } from '../weapons/combatReport';
import { applyShipDamage, DAMAGE_TUNING, loseShip, stepShipEffects, stepUnitRepairs, syncFlightUnits } from './damage';
import { powerState } from './units';
import { radiatorIntensity } from './electricalBudget';
import { propulsionIntensity } from './thermalSignature';
import { equipmentTransmissions } from './electromagneticSignature';
import { SENSOR_TUNING } from '../sensors/tuning';
import { add, angleOf, fromAngle, sub, wrapAngle, type Vec2 } from '../vec';
import { eCrewStatus, ePropulsionCycle, eRelation, eShipLoss, eStandardIdentity } from './enums';
import { eFireControlMode, eObjectKind, eBroadcastRole, eSpectralClass, eEmitterKind, eCategory, eAssessment, eTrackStatus, eSensorUnitKey, eTrackSource, eContactCall } from '../sensors/enums';
import { eGuidanceMode, ePastEstimate, eDisarmReason } from '../weapons/enums';
import { eStreamPurpose } from '../enums';

/** Append only: a purpose's index seeds its stream. `events`: the bearings of one-off events (a flash, a declaration). */
const PURPOSES: readonly eStreamPurpose[] = [eStreamPurpose.Radar, eStreamPurpose.Passive, eStreamPurpose.Esm, eStreamPurpose.Ir, eStreamPurpose.Tracker, eStreamPurpose.Ai, eStreamPurpose.Ew, eStreamPurpose.Weapons, eStreamPurpose.Damage, eStreamPurpose.Faults, eStreamPurpose.Fuse, eStreamPurpose.Events, eStreamPurpose.Crew];

/** A direct damage call can precede encounter dispatch; physical loss effects are emitted once. */
const reportedLosses = new WeakMap<Encounter, WeakSet<SpaceShip>>();

/** A chaff cloud's radius at `time`, km (0: a point reflector, the cloud model off). */
function chaffRadius(object: { kind: eObjectKind; born?: number }, time: number): number {
  const cloud = SENSOR_TUNING.chaffCloud;
  if (!cloud.on || object.kind !== eObjectKind.Chaff || object.born === undefined) return 0;
  return Math.min(cloud.maxRadius_km, cloud.bloom_kms * Math.max(0, time - object.born));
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
  /** The ids of the last rounds that disarmed and left without a burst (bounded), for the plot. */
  disarmed: number[];
  /** Recent physical warhead bursts (bounded), including those between two render frames. */
  detonations: TorpedoDetonation[];
  /**
   * Drive reactors that went up, newest last (bounded): where and when. A blast is a flash every
   * working IRST in the sector sees (kill confirmation) and a big burst on the plot.
   */
  blasts: { shipId: number; pos: Vec2; time: number }[];
  /**
   * Reactors on a countdown (damage-system.md §3): a lost STERN's own ship, or the stern piece
   * (`pieceId`, an environment object) a broken hull left. Each goes up at `at`.
   */
  countdowns: { shipId: number; pieceId: number | null; at: number }[];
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
      id: encounter.environment.nextId++, kind: eObjectKind.Debris, pos: { ...pos },
      vel: add(vel, { x: d.spread_kms * gaussian(random), y: d.spread_kms * gaussian(random) }),
      rcs: sizeFactor(ship) * d.rcsShare, ir: 0, expires: time + d.life_s,
    });
  }
}

/**
 * A ship lost (damage-system.md §3), as the sector sees it. A drive loss goes up at once: a flash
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
      id: pieceId, kind: eObjectKind.Debris, pos: { ...pose.pos },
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

/** A reactor goes up here: the flash every IRST sees and the fragments. */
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
 * The hull library (§5.6): the intelligence files on every hull commissioned in the sector, their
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
    ];
    if (ship.blueprint.radar.fireControl.emission.prf_kHz > 0) emitters.push({ kind: eEmitterKind.FireControl, params: emittedParams(ship.blueprint.radar.fireControl.emission, units[eEmitterKind.FireControl]) });
    return { reply: iffReply(ship.identity), blueprintId: ship.blueprint.id, emitters };
  });
  libraries.set(encounter, { ships: [...encounter.ships], files });
  return files;
}

/** A ship's reactor went up at `pos` (the ship, or its stern piece): recorded once, and seen by every working IRST. */
export function recordBlast(encounter: Encounter, lost: SpaceShip, time: number, pos: Vec2 = lost.helm.s.pos,
  eventPoses?: ReadonlyMap<number, SpaceShip['helm']['s']>): void {
  if (encounter.blasts.some((blast) => blast.shipId === lost.id)) return;
  encounter.blasts.push({ shipId: lost.id, pos: { ...pos }, time });
  if (encounter.blasts.length > BLASTS_LIMIT) encounter.blasts.shift();
  seeBlast(encounter, lost, pos, time, eventPoses);
}

/**
 * A reactor going up is a flash every working IRST in the sector sees: each observer logs its
 * bearing, and the one track it holds on that bearing becomes KIA. This is the contact's loss,
 * not its crew's fate: an evacuated crew survives the wreck blast. With two or more tracks in
 * the bearing gate the flash names none of them.
 */
function seeBlast(encounter: Encounter, lost: SpaceShip, pos: Vec2, time: number,
  eventPoses?: ReadonlyMap<number, SpaceShip['helm']['s']>): void {
  const err = SENSOR_TUNING.ir.flashSigma_deg * DEG;
  for (const observer of encounter.ships) {
    if (observer === lost || sensorEffectiveness(observer, eSensorUnitKey.Irst) === 0) continue;
    const own = eventPoses?.get(observer.id)?.pos ?? observer.helm.s.pos;
    const bearing = wrapAngle(angleOf(sub(pos, own)) + err * gaussian(streamFor(encounter, observer.id, eStreamPurpose.Events)));
    const seen = tracksOnBearing(observer.sensors.tracker.tracks, own, bearing, err, time);
    if (seen.length === 1) seen[0].assessment = eAssessment.Kia;
    reportCombat(encounter.combatReports, observer.id, time, { kind: 'blast', bearing, ...(seen.length === 1 ? { track: seen[0].number } : {}) });
  }
}

/**
 * The answer an interrogation along a track draws (§5.3): the interrogator asks along the track's
 * bearing and times the reply, so every ship inside the track's gate hears it, and each one of
 * ours answers. One reply is the track's; none, silence; two or more garble: no answer at all.
 */
function iffAnswer(encounter: Encounter, ship: SpaceShip, track: Track, time: number): IffReply | null | undefined {
  const origin = ship.helm.s.pos;
  let answer: IffReply | null = null;
  for (const other of encounter.ships) {
    if (other === ship || !inTrackGate(track, origin, other.helm.s.pos, time)) continue;
    const reply = interrogate(other, ship.identity.side);
    if (!reply) continue;
    burstsOf(other).replied = time;
    if (answer) return undefined;
    answer = reply;
  }
  return answer;
}

/**
 * A launch declaration is a ship's radio call: the ESM's direction finder gives its bearing, and
 * the one confirmed track on that bearing that may be a ship (one the classifier has not shown to
 * be ordnance, a decoy, a rock or debris) takes the declared side. Two or more there: it names none.
 */
function hearDeclarations(encounter: Encounter, ship: SpaceShip, time: number): void {
  if (sensorEffectiveness(ship, eSensorUnitKey.Esm) === 0) return;
  const err = SENSOR_TUNING.esm.bearingFloor_deg * DEG;
  const own = ship.helm.s.pos;
  for (const declarer of encounter.ships) {
    if (declarer === ship || declarer.weapons.declarationUntil <= time) continue;
    const bearing = wrapAngle(angleOf(sub(declarer.helm.s.pos, own)) + err * gaussian(streamFor(encounter, ship.id, eStreamPurpose.Events)));
    const heard = tracksOnBearing(ship.sensors.tracker.tracks, own, bearing, err, time,
      (track) => track.status === eTrackStatus.Confirmed && (track.category === undefined || track.category === eCategory.Vessel));
    if (heard.length === 1) heard[0].declaredSide = declarer.identity.side;
  }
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
    for (const order of ship.controller.orders(ship, dt)) applyOrder(ship, order, encounterTime(encounter));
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
function stepSpace(encounter: Encounter, time: number, dt: number): void {
  const environment = encounter.environment;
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
          const rcs = chaff.rcsMin + (chaff.rcsMax - chaff.rcsMin) * random();
          return { ...release(), kind: eObjectKind.Chaff as const, rcs, ir: 0, initial: rcs, born: time, expires: time + chaff.life_s };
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
        bearing: d.bearingSpread_deg * DEG * (2 * random() - 1),
      }));
      drfm.activations++;
      drfm.until = time + suite.drfmActive_s;
      drfm.ready = drfm.until + suite.drfmReload_s;
    }
    drfm.requested = false;
    if (time >= drfm.until) drfm.ghosts = [];
  }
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
function beaconIllumination(): { power: number; power_W: number; solidAngle_sr: number; frame_s: number } {
  const beacon = SENSOR_TUNING.beacon;
  return { power: beaconEsmPower(), power_W: averagePower_kW(beacon.peakPower_kW, SENSOR_TUNING.beaconEmission) * 1_000,
    solidAngle_sr: 4 * Math.PI / 10 ** (beacon.gain_dBi / 10), frame_s: SENSOR_TUNING.radar.scan_s };
}

/** A torpedo's active seeker as ESM hears it: through its sidelobes, or its main lobe on the target it homes on. */
function seekerEsmPower(type: TorpedoType, mainLobe: boolean): number {
  const seeker = TORPEDOES[type].seeker.active!;
  return esmPowerOf({ peakPower_kW: seeker.peakPower_kW, aperture_m2: seeker.aperture_m2, emission: seeker.emission }, mainLobe);
}

/** An active seeker's illumination for passive radar: its average power spread over the sky it searches, every scan. */
function seekerIllumination(type: TorpedoType): { power: number; power_W: number; solidAngle_sr: number; frame_s: number } {
  const seeker = TORPEDOES[type].seeker.active!;
  return { power: seekerEsmPower(type, false), power_W: averagePower_kW(seeker.peakPower_kW, seeker.emission) * 1_000,
    solidAngle_sr: 4 * Math.PI, frame_s: SENSOR_TUNING.radar.scan_s };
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
    return [{ kind: eEmitterKind.Jammer, power: jammerEsmPower(SENSOR_TUNING.buoyJammer, SENSOR_TUNING.buoyEmission.band_GHz, object.jamming), params: emittedParams(SENSOR_TUNING.buoyEmission, fingerprintOf(`object:${object.id}`, eEmitterKind.Jammer)) }];
  }
  return [];
}

/** Each ship's emitters' fingerprints (§5.2.1), drawn once from its hull and slot. */
type ShipEmitter = Exclude<eEmitterKind, eEmitterKind.Seeker | eEmitterKind.Equipment>;
const fingerprints = new WeakMap<SpaceShip, Record<ShipEmitter, Fingerprint>>();
function fingerprintsOf(ship: SpaceShip): Record<ShipEmitter, Fingerprint> {
  let units = fingerprints.get(ship);
  if (!units) {
    const hull = `${ship.identity.side}:${ship.identity.pennant}:${ship.identity.name}`;
    units = { [eEmitterKind.Radar]: fingerprintOf(hull, eEmitterKind.Radar), [eEmitterKind.FireControl]: fingerprintOf(hull, eEmitterKind.FireControl), [eEmitterKind.Jammer]: fingerprintOf(hull, eEmitterKind.Jammer),
      [eEmitterKind.Iff]: fingerprintOf(hull, eEmitterKind.Iff), [eEmitterKind.Transponder]: fingerprintOf(hull, eEmitterKind.Transponder) };
    fingerprints.set(ship, units);
  }
  return units;
}

/** When each ship last interrogated and last replied (IFF bursts, heard by ESM), s. */
const iffBursts = new WeakMap<SpaceShip, { interrogated: number; replied: number }>();
function burstsOf(ship: SpaceShip): { interrogated: number; replied: number } {
  let bursts = iffBursts.get(ship);
  if (!bursts) {
    bursts = { interrogated: -Infinity, replied: -Infinity };
    iffBursts.set(ship, bursts);
  }
  return bursts;
}

/**
 * Every transmission of a ship this tick (§5.2): its search radar on its channel, its LOCK (heard
 * by the locked contact only), its noise jammer, and the IFF bursts of the last `burst_s`.
 */
function transmissionsOf(ship: SpaceShip, time: number, held: Track | undefined): Transmission[] {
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
  if (ship.ew.jammer && ew > 0) out.push({ kind: eEmitterKind.Jammer, power: jammerEsmPower(ewSuite(ship).jammer, ewSuite(ship).emission.band_GHz, ew), params: emittedParams(ewSuite(ship).emission, units[eEmitterKind.Jammer]) });
  const bursts = burstsOf(ship);
  const iff = SENSOR_TUNING.iff;
  if (time - bursts.interrogated <= iff.burst_s) {
    out.push({ kind: eEmitterKind.Iff, power: esmPowerOfEirp(eirp_W(iff.interrogatorPower_kW, iff.interrogatorGain_dBi), iff.interrogator[ship.identity.side].band_GHz), params: emittedParams(iff.interrogator[ship.identity.side], units[eEmitterKind.Iff]) });
  }
  if (time - bursts.replied <= iff.burst_s) out.push({ kind: eEmitterKind.Transponder, power: esmPowerOfEirp(eirp_W(iff.transponderPower_kW, iff.transponderGain_dBi), iff.transponder.band_GHz), params: emittedParams(iff.transponder, units[eEmitterKind.Transponder]) });
  return out;
}

/**
 * Radiator heat (§5.2.1): hotel and active-emitter loads on the fixed IR calibration.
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

/**
 * Where each LOCK's beam lies this tick (`illuminatedObject`): it searches our estimate of the held
 * track, and answers from whatever is there. Positions are this tick's, before anything moves.
 */
function illuminate(encounter: Encounter, time: number): void {
  const everything: Signature[] = [];
  for (const ship of encounter.ships) everything.push({ id: ship.id, pos: ship.helm.s.pos,
    drfm: ewEffectiveness(ship) > 0 ? ship.ew.drfm.ghosts : null } as Signature);
  for (const object of encounter.environment.objects) everything.push({ id: object.id, pos: object.pos } as Signature);
  for (const torpedo of encounter.torpedoes) everything.push({ id: torpedo.id, pos: torpedo.pos, ownerId: torpedo.ownerId } as Signature);
  for (const ship of encounter.ships) {
    const radar = ship.sensors.radar;
    const aim = radar.fireControlOn && fireControlTrack(ship, radar.lock, time) ? lockAim(ship, time) : undefined;
    radar.illuminated = aim ? illuminatedObject(radar.spec, { id: ship.id, pos: ship.helm.s.pos } as Signature, everything, aim) : null;
  }
}

function takeSnapshot(encounter: Encounter, time: number): void {
  illuminate(encounter, time);
  const ships: Signature[] = encounter.ships.map((ship) => {
    const ew = ewEffectiveness(ship);
    const radar = ship.sensors.radar;
    const radarPower = radarEffectiveness(ship);
    const fcPower = fireControlEffectiveness(ship);
    const held = radar.fireControlOn ? fireControlTrack(ship, radar.lock, time) : undefined;
    const transmissions = transmissionsOf(ship, time, held);
    const plume = propulsionIntensity(ship.blueprint, ship.helm);
    const radiators = radiatorHeat(ship, transmissions);
    return {
      id: ship.id, kind: eObjectKind.Ship, broadcastRole: eBroadcastRole.Ship, pos: { ...ship.helm.s.pos }, vel: { ...ship.helm.s.vel }, heading: ship.helm.s.heading,
      // A ship whose reactor went up is gone: nothing of it echoes or glows.
      rcs: ship.reactorLost ? 0 : sizeFactor(ship), aspectDependent: true, ir: ship.reactorLost ? 0 : plume.main + plume.rcs + radiators,
      irClass: Math.max(plume.main, plume.rcs) > radiators
        ? (plume.main >= plume.rcs && ship.blueprint.thruster.engine.cycle === ePropulsionCycle.Fusion ? eSpectralClass.Fusion : eSpectralClass.Ntr)
        : radiators > 0 ? eSpectralClass.Radiator : null,
      throttle: ship.helm.thrust, transmissions,
      radar: radar.on && radarPower > 0 ? { power: esmPowerOf(radar.spec, false, radarPower), channel: radar.channel,
        power_W: radarPower * radar.spec.averagePower_kW * 1_000, solidAngle_sr: searchSolidAngle(radar.spec), frame_s: radarFrame(radar) } : null,
      directedRadar: held && radar.illuminated !== null ? { receiverId: radar.illuminated, power: esmPowerOf(radar.spec.fireControl, true, fcPower) } : undefined,
      jammer: ship.ew.jammer ? jammerDensity(ewSuite(ship).jammer, ew) : 0, drfm: ship.ew.drfm.ghosts.length > 0 && ew > 0 ? ship.ew.drfm.ghosts : null,
    };
  });
  const objects: Signature[] = encounter.environment.objects.map((object) => ({
    broadcastRole: object.kind === eObjectKind.Beacon || object.kind === eObjectKind.JammerBuoy ? eBroadcastRole.Nav : undefined,
    id: object.id, kind: object.kind, pos: { ...object.pos }, vel: { ...object.vel }, heading: 0, rcs: object.rcs,
    aspectDependent: false, ir: object.ir, irClass: object.ir > 0 ? eSpectralClass.Flare : null, throttle: 0,
    transmissions: navTransmissions(object),
    // A navigation beacon is a weak transmitter (a sixtieth of a warship's radar): heard far by
    // ESM, but its echoes light passive radar only close to it.
    radar: object.channel !== undefined ? { ...beaconIllumination(), channel: object.channel } : null,
    jammer: object.jamming ? buoyDensity(object.jamming) : 0, drfm: null,
  }));
  const torpedoes: Signature[] = encounter.torpedoes.map((torpedo) => {
    const spec = TORPEDOES[torpedo.type];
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
}

/** Whether each ship's radar was on at its last IFF pass. */
const radarWasOn = new WeakMap<SpaceShip, boolean>();
const NO_RESERVED_NUMBERS: ReadonlySet<number> = new Set();

/** Each ship samples the snapshot with its own sensors and random streams, then updates its tracks. */
function sense(encounter: Encounter, nextTime: number, time: number, dt: number): void {
  const sampleEsm = crossedInterval(encounter.timeTicks, nextTime, SENSOR_TUNING.esm.update_s);
  const sampleIr = crossedInterval(encounter.timeTicks, nextTime, SENSOR_TUNING.ir.update_s);
  const reservedByOwner = new Map<number, Set<number>>();
  for (const { ownerId, trackNumber } of encounter.torpedoes) {
    const numbers = reservedByOwner.get(ownerId);
    if (numbers) numbers.add(trackNumber);
    else reservedByOwner.set(ownerId, new Set([trackNumber]));
  }
  const others: Signature[] = [];
  const library = hullLibrary(encounter);
  for (const [index, ship] of encounter.ships.entries()) {
    if (ship.weapons.destroyed) continue;
    const own = encounter.snapshot[index];
    others.length = 0;
    for (const signature of encounter.snapshot) {
      if (signature.id !== ship.id && signature.ownerId !== ship.id) others.push(signature);
    }
    const tracker = ship.sensors.tracker;
    const searchEffectiveness = radarEffectiveness(ship);
    // Without the CMS no return becomes a track: the tracks age into DR, no LOCK, no IFF. The ESM
    // receiver still drives the radar warning receiver.
    if (sensorEffectiveness(ship, eSensorUnitKey.Cms) === 0) {
      ship.sensors.irst.spots.clear();
      setRadarLock(ship.sensors.radar, null);
      // The radar keeps its own display: its echoes still show, untracked.
      recordAfterglow(ship.sensors.radar, stepRadar(ship.sensors.radar, own, others, encounter.environment, searchEffectiveness, dt,
        streamFor(encounter, ship.id, eStreamPurpose.Radar)), time);
      updateTracker(tracker, [], [], time, own.pos);
      for (const track of tracker.tracks) track.iff = undefined;
      if (sampleEsm) {
        const esm = esmReceiveScale(ship);
        ship.rwr.radarSignal = esm > 0 && stepEsm(own, others, esm, streamFor(encounter, ship.id, eStreamPurpose.Esm))
          .some(plot => (plot.emitter === eEmitterKind.Radar || plot.emitter === eEmitterKind.FireControl) && plot.broadcastRole !== eBroadcastRole.Nav);
      }
      continue;
    }
    const rangePlots: RadarPlot[] = [
      ...stepRadar(ship.sensors.radar, own, others, encounter.environment, searchEffectiveness, dt, streamFor(encounter, ship.id, eStreamPurpose.Radar),
        ship.sensors.radar.illuminated, lockAim(ship, time), fireControlEffectiveness(ship)),
      ...stepPassiveRadar(own, others, sensorEffectiveness(ship, eSensorUnitKey.Pcl), dt, streamFor(encounter, ship.id, eStreamPurpose.Passive), tracker.tracks, time,
        ship.units.avionics.pcl.spec.set.directReceiver),
    ];
    const bearingPlots: BearingPlot[] = [];
    if (sampleEsm) {
      const emissions = stepEsm(own, others, esmReceiveScale(ship), streamFor(encounter, ship.id, eStreamPurpose.Esm));
      ship.rwr.radarSignal = emissions.some(plot => (plot.emitter === eEmitterKind.Radar || plot.emitter === eEmitterKind.FireControl) && plot.broadcastRole !== eBroadcastRole.Nav);
      bearingPlots.push(...emissions);
    }
    if (sampleIr) bearingPlots.push(...stepInfrared(own, others, sensorEffectiveness(ship, eSensorUnitKey.Irst), streamFor(encounter, ship.id, eStreamPurpose.Ir), ship.sensors.irst));
    // The echoes carry the error their track's estimate still has (recorded after the tracker has
    // taken them, so a new track's first-estimate offset applies to its first echo too).
    const echoError = (plot: RadarPlot) => {
      const bias = tracker.associated.get(plot)?.bias;
      return bias ? { x: bias.x, y: bias.y } : { x: 0, y: 0 };
    };
    // Keep live fire-control and weapon references stable through fusion and reacquisition.
    const reserved = reservedByOwner.get(ship.id) ?? new Set<number>();
    if (ship.sensors.radar.lock !== null) reserved.add(ship.sensors.radar.lock);
    if (ship.weapons.salvo) reserved.add(ship.weapons.salvo.track);
    for (const request of ship.weapons.launches) reserved.add(request.track);
    tracker.reserved = reserved.size > 0 ? reserved : NO_RESERVED_NUMBERS;
    const sweep = ship.sensors.radar.sweep;
    // The charted debris fields raise the false-alarm density inside them: a contact there
    // takes longer to confirm, and their clutter rarely makes a track.
    const fields = encounter.environment.fields;
    const clutter = (pos: Vec2): number => {
      let density = 0;
      for (const field of fields) {
        if (Math.hypot(pos.x - field.center.x, pos.y - field.center.y) <= field.radius_km) {
          density += field.clutterPerFrame / (Math.PI * field.radius_km ** 2);
        }
      }
      return density;
    };
    const aged = updateTracker(tracker, rangePlots, bearingPlots, time, own.pos,
      { ownVel: own.vel, sweep: sweep ? { origin: own.pos, ...sweep,
        perRcsAt: pos => searchSnrAt(ship.sensors.radar, own, others, pos, searchEffectiveness) } : null, clutter,
        irLook: sampleIr ? { effectiveness: sensorEffectiveness(ship, eSensorUnitKey.Irst), heading: own.heading, throttle: own.throttle } : undefined,
        esmLook: sampleEsm ? { effectiveness: esmReceiveScale(ship), heading: own.heading, throttle: own.throttle } : undefined,
        strobes: (pos) => strobeDensity(ship.sensors.radar, own, others, pos) });
    recordAfterglow(ship.sensors.radar, rangePlots, time, echoError);
    // The LOCK drops when the track goes, the contact leaves the fire-control range, or the set fails.
    if (ship.sensors.radar.lock !== null && !fireControlTrack(ship, ship.sensors.radar.lock, time)) setRadarLock(ship.sensors.radar, null);
    // Active IFF can interrogate a fresh confirmed contact. The last signed reply stays with
    // that track while silent. A launch declaration contains only a faction and adds no plot.
    // It runs with the tracker's ageing pass, or when the radar was switched: only then can a
    // status, a plot or the ability to interrogate have changed.
    const radarSwitched = radarWasOn.get(ship) !== ship.sensors.radar.on;
    radarWasOn.set(ship, ship.sensors.radar.on);
    if (!aged && !radarSwitched) continue;
    for (const track of tracker.tracks) {
      if (aged) {
        classifyTrack(track, { side: ship.identity.side, library, time, origin: own.pos, irst: sensorEffectiveness(ship, eSensorUnitKey.Irst), esm: sensorEffectiveness(ship, eSensorUnitKey.Esm) });
        // A struck contact with no further emissions is MIA until it burns or transmits again
        // (waste heat alone is not evidence of continued activity).
        if (track.hitAt !== undefined) {
          const sign = Math.max(track.hitAt, track.sourceSeen[eTrackSource.Esm] ?? -Infinity, track.plumeAt ?? -Infinity);
          if (track.assessment === eAssessment.Hit && time - sign >= SENSOR_TUNING.radar.mia_s) {
            track.assessment = eAssessment.Mia;
            track.miaAt = time;
          } else if (track.assessment === eAssessment.Mia && sign > (track.miaAt ?? Infinity)) {
            track.assessment = eAssessment.Hit;
          }
        }
      }
      // IFF asks every confirmed contact from ACQ on. Only an ally answers: silence says only that
      // it is not one of ours (a rock, noise or an enemy); identification goes on from there.
      const interrogating = ship.sensors.radar.on && track.status === eTrackStatus.Confirmed;
      if (!interrogating) track.iff = undefined;
      if (track.status !== eTrackStatus.Confirmed || track.lastUpdate !== time) continue;
      if (interrogating) {
        // The interrogation and any reply are bursts on the air: every ESM in range hears them.
        burstsOf(ship).interrogated = time;
        track.iff = iffAnswer(encounter, ship, track, time);
        if (track.iff) track.lastIff = track.iff;
      }
    }
    if (aged) callContacts(encounter.combatReports, ship, own.pos, time);
    hearDeclarations(encounter, ship, time);
  }
}

/** Identities firm enough to call: the ones that decide whether to shoot. */
const CALLED_IDENTITIES: ReadonlySet<eStandardIdentity> = new Set([eStandardIdentity.Hostile, eStandardIdentity.Friend, eStandardIdentity.Neutral]);

/**
 * The CMS calls out each change in its contact picture once, as a sonar or radar operator would:
 * a new contact by track number and bearing, its class once firm, its identity once firm, its loss.
 * A track is called new once it is established: a ranged track past ACQ (TRK, a steady echo;
 * clutter and chaff rarely get there), a confirmed bearing (an emitter or a plume: not clutter),
 * or any track the classifier has already named or identified. The operator does not call every
 * flicker on the scope. Only a track that was called new is called lost.
 */
function callContacts(reports: BridgeReports, ship: SpaceShip, origin: Vec2, time: number): void {
  for (const track of ship.sensors.tracker.tracks) {
    if (track.status === eTrackStatus.Tentative) continue;
    const calls = track.calls ??= {};
    const call = (detail: Omit<Extract<CombatDetail, { kind: 'contact' }>, 'kind' | 'track'>) =>
      reportCombat(reports, ship.id, time, { kind: 'contact', track: track.number, ...detail });
    if (track.status === eTrackStatus.Lost) {
      if (calls.contact && !calls.lost) {
        calls.lost = true;
        call({ call: eContactCall.Lost });
      }
      continue;
    }
    if (!calls.contact) {
      const named = track.classSure || (!!track.identity && CALLED_IDENTITIES.has(track.identity));
      if (track.pos !== null && track.acquiring && !named) continue;
      calls.contact = true;
      call({ call: eContactCall.New, bearing: track.pos ? angleOf(sub(track.pos, origin)) : track.bearing });
    }
    if (!calls.classified && track.classSure && track.classGuess) {
      calls.classified = true;
      call({ call: eContactCall.Classified, label: track.classGuess });
    }
    if (track.identity && CALLED_IDENTITIES.has(track.identity) && calls.identified !== track.identity) {
      calls.identified = track.identity;
      call({ call: eContactCall.Identified, identity: track.identity });
    }
  }
}

/** Where the LOCK dwell searches: our estimate of the locked track now, and its uncertainty. */
function lockAim(ship: SpaceShip, time: number): { pos: Vec2; uncertainty: number } | undefined {
  const track = rangedTrack(ship, ship.sensors.radar.lock);
  return track ? { pos: trackPosition(track, time)!, uncertainty: trackUncertainty(track, time) } : undefined;
}

/** Where a torpedo aims: its seeker's target, the owner's track over the datalink, or its last estimate. */
function aimFor(encounter: Encounter, torpedo: Torpedo, owner: SpaceShip | undefined, time: number): AimPoint {
  if (torpedo.virtualHoming != null) {
    const age = time - torpedo.aim.time;
    return { pos: add(torpedo.aim.pos, { x: torpedo.aim.vel.x * age, y: torpedo.aim.vel.y * age }), vel: torpedo.aim.vel };
  }
  if (torpedo.homing !== null) {
    const target = encounter.snapshot.find((signature) => signature.id === torpedo.homing);
    if (target) {
      // The seeker's own estimate: kept if the seeker loses the target.
      torpedo.aim = { pos: { ...target.pos }, vel: { ...target.vel }, time };
      torpedo.held = true;
      return { pos: target.pos, vel: target.vel };
    }
  }
  // A semi-active round (FAST) is steered by its ship's illumination: the LOCK on its track.
  // Without it (the LOCK dropped or moved, the track coasting) the round keeps its last estimate
  // and the lost-target clock runs.
  const mode = TORPEDOES[torpedo.type].midcourse?.mode;
  const locked = owner && sensorEffectiveness(owner, eSensorUnitKey.Cms) > 0
    ? mode === eGuidanceMode.SemiActive ? lockedTrack(owner, torpedo.trackNumber, time)
      : mode === eGuidanceMode.Command ? launchTrack(owner, torpedo.trackNumber) : undefined
    : undefined;
  const track = locked?.status === eTrackStatus.Confirmed ? locked : undefined;
  if (track) {
    torpedo.aim = { pos: trackPosition(track, time)!, vel: { ...trackVelocity(track) }, time };
    torpedo.held = true;
  }
  const age = time - torpedo.aim.time;
  return { pos: add(torpedo.aim.pos, { x: torpedo.aim.vel.x * age, y: torpedo.aim.vel.y * age }), vel: torpedo.aim.vel };
}

/**
 * The first aim point: the track's estimate, or for a bearing-only emitter a point far along its
 * bearing (the anti-radiation seeker looks along that line).
 */
function launchAim(ship: SpaceShip, track: NonNullable<ReturnType<typeof emitterTrack>>, time: number): Torpedo['aim'] {
  if (track.pos !== null) return { pos: trackPosition(track, time)!, vel: { ...trackVelocity(track) }, time };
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
    return track ? { pos: trackPosition(track, time)!, vel: { ...trackVelocity(track) } } : null;
  }
  const seeker = TORPEDOES[torpedo.type].seeker;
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
      const off = Math.abs(wrapAngle(angleOf(sub(object.pos, torpedo.pos)) - line));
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
    // higher (100 km) lets a separated kit keep winning (countermeasures.md §3).
    const strength = crossSection(object, torpedo.pos);
    const detected = snrOf(object, crossSection(object, lit ? owner!.helm.s.pos : torpedo.pos)) >= SEEKER_SNR;
    if (detected) {
      const miss = Math.max(0, Math.hypot(object.pos.x - center.x, object.pos.y - center.y) - chaffRadius(object, time));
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
function updateSeeker(encounter: Encounter, torpedo: Torpedo, owner: SpaceShip | undefined, aim: AimPoint, time: number): void {
  const spec = TORPEDOES[torpedo.type];
  if (!torpedo.seekerOn) {
    if (spec.midcourse && Math.hypot(aim.pos.x - torpedo.pos.x, aim.pos.y - torpedo.pos.y) >= spec.midcourse.handover_km) return;
    torpedo.seekerOn = true;
  }
  for (const mode of seekerModes(spec)) {
    const target = acquire(encounter, torpedo, owner, mode, aim.pos, time);
    torpedo.mode = mode === eGuidanceMode.Command && target === null ? null : mode;
    torpedo.homing = typeof target === 'number' ? target : null;
    const virtual = target !== null && typeof target !== 'number' ? target.ghostKey : undefined;
    if (virtual !== undefined || torpedo.virtualHoming !== undefined) {
      torpedo.virtualHoming = virtual ?? null;
      torpedo.virtualSourceId = target !== null && typeof target !== 'number' ? target.ghostSourceId ?? null : null;
    }
    if (target !== null && typeof target !== 'number') {
      torpedo.aim = { ...target, time };
      torpedo.held = true;
    }
    if (target !== null) return;
  }
}

/** Launches, torpedo guidance and fuses, point defence, and what the radar warning receivers see. */
function resolveWeapons(encounter: Encounter, shipsById: ReadonlyMap<number, SpaceShip>, time: number, dt: number,
  shipStarts: ReadonlyMap<number, SpaceShip['helm']['s']>): void {
  const t = WEAPON_TUNING;
  for (const ship of encounter.ships) {
    const w = ship.weapons;
    const bay = ship.weapons.destroyed ? 0 : ship.units.weapons.bay.effectiveness();
    const ready = (index: number) => w.tubes[index]?.loaded != null && w.tubes[index].readyAt <= time;
    // A ranged track takes any torpedo; a bearing-only one is sent a round down the bearing with
    // its seeker open: a round that can home on what the bearing shows (bearingEngageable).
    const targetFor = (index: number, number: number) => {
      // A semi-active round (FAST) rides our LOCK's illumination from the tube: only a track under
      // the LOCK takes one.
      const spec = TORPEDOES[w.tubes[index].loaded!];
      if (launchRequiresIllumination(spec)) {
        const locked = lockedTrack(ship, number, time);
        return locked?.status === eTrackStatus.Confirmed ? locked : undefined;
      }
      const ranged = launchTrack(ship, number);
      if (ranged) return ranged;
      if (spec.midcourse) return undefined;
      const bearing = emitterTrack(ship, number);
      return bearing && bearingEngageable(w.tubes[index].loaded!, recentSources(bearing, time)) ? bearing : undefined;
    };
    const tubeFor = (request: { track: number; tube: number | null }) => request.tube !== null
      ? (ready(request.tube) && targetFor(request.tube, request.track) ? request.tube : -1)
      : w.tubes.findIndex((_, index) => ready(index) && targetFor(index, request.track));
    // A salvo fires every ready tube at its track, one after another.
    if (w.salvo && time >= w.salvo.nextAt) {
      const anyReady = bay > 0 && tubeFor({ track: w.salvo.track, tube: null }) >= 0;
      if (anyReady) {
        w.launches.push({ track: w.salvo.track, tube: null });
        w.salvo.nextAt = time + t.tubes.salvoInterval_s;
      } else {
        w.salvo = null;
      }
    }
    for (const request of w.launches.splice(0)) {
      const tube = bay === 0 ? -1 : tubeFor(request);
      if (tube < 0) continue;
      const track = targetFor(tube, request.track)!;
      const type = w.tubes[tube].loaded!;
      w.tubes[tube].loaded = null;
      const launchNumber = ++ship.weapons.totalLaunches;
      ship.weapons.declarationUntil = time + t.tubes.declaration_s;
      encounter.torpedoes.push({
        id: encounter.nextTorpedoId++, ownerId: ship.id, trackNumber: track.number, pos: { ...ship.helm.s.pos },
        launchNumber, type, closest: null,
        mode: TORPEDOES[type].midcourse?.mode ?? null,
        seekerOn: !TORPEDOES[type].midcourse,
        vel: { ...ship.helm.s.vel }, deltaVLeft: TORPEDOES[type].motor.deltaV_kms, homing: null, burning: false,
        aim: launchAim(ship, track, time), launched: time,
      });
      reportCombat(encounter.combatReports, ship.id, time, { kind: 'launch', weapon: launchNumber, track: track.number });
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
  for (const torpedo of encounter.torpedoes) {
    const spec = TORPEDOES[torpedo.type];
    const owner = shipsById.get(torpedo.ownerId);
    const aim = aimFor(encounter, torpedo, owner, time);
    const toAim = Math.hypot(aim.pos.x - torpedo.pos.x, aim.pos.y - torpedo.pos.y);
    updateSeeker(encounter, torpedo, owner, aim, time);
    // Launches occur at this step's end, after flight and sensing. Receivers can acquire now,
    // but a new round cannot move, arm against the launcher's old pose, or hit before AWAY.
    if (torpedo.launched >= time) {
      survivors.push(torpedo);
      continue;
    }
    const before = { ...torpedo.pos };
    // Past its estimate with nothing in its seeker, a round either keeps seeking or coasts on.
    if (hasSeekerTarget(torpedo)) torpedo.passed = false;
    const coasting = torpedo.passed === true && WEAPON_TUNING.guidance.pastEstimate === ePastEstimate.Coast;
    stepTorpedo(torpedo, coasting ? { x: 0, y: 0 } : guidance(torpedo, aimFor(encounter, torpedo, owner, time), torpedo.seekerOn), dt);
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
    const clouds: { entry: number; probability: number }[] = [];
    const cloud = SENSOR_TUNING.chaffCloud;
    for (const object of encounter.environment.objects) {
      if (!armed) continue;
      const start = { x: object.pos.x - object.vel.x * dt, y: object.pos.y - object.vel.y * dt };
      const pass = passOf(start, object.pos);
      // Any body, and a kit's dense core, within the fuse distance: a certain burst.
      if (!cloud.on || object.kind !== eObjectKind.Chaff || pass.distance <= spec.fuse.proximity_km) {
        burstAt = Math.min(burstAt, pass.entry);
        continue;
      }
      const r = Math.max(chaffRadius(object, time), spec.fuse.proximity_km);
      if (pass.distance > r) continue;
      const path = Math.hypot(torpedo.pos.x - before.x, torpedo.pos.y - before.y);
      const thinning = object.initial ? object.rcs / object.initial : 1;
      clouds.push({ entry: passOf(start, object.pos, r).entry,
        probability: 1 - Math.exp(-cloud.fuseDensity * thinning * path / (Math.PI * r * r)) });
    }
    // Preserve the per-cloud hazard and stop at the first successful draw, in physical entry
    // order. An object's array position must not select a later burst over an earlier cloud.
    clouds.sort((a, b) => a.entry - b.entry);
    for (const candidate of clouds) {
      if (streamFor(encounter, torpedo.ownerId, eStreamPurpose.Fuse)() < candidate.probability) {
        burstAt = Math.min(burstAt, candidate.entry);
        break;
      }
    }
    // The near-miss memory starts once the fuse is armed: a pass before then is not a miss.
    torpedo.closest = closest.length > 0 ? closest : null;
    if (torpedo.deltaVLeft <= 0) torpedo.dryAt ??= time;
    if (burstAt <= 1) {
      const burstTime = time - dt + burstAt * dt;
      torpedo.pos = positionAt(before, after, burstAt);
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
      const aimed = owner?.sensors.tracker.byNumber.get(torpedo.trackNumber);
      const aimedAt = aimed && aimed.status !== eTrackStatus.Lost ? trackPosition(aimed, burstTime) : null;
      const assessed = aimed && aimedAt && Math.hypot(aimedAt.x - torpedo.pos.x, aimedAt.y - torpedo.pos.y)
        <= spec.warhead.fragmentRadius_km + 3 * trackUncertainty(aimed, burstTime) ? aimed : undefined;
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
        // A neutral or an ally struck: the owner's log says so (the sector fines it).
        if (ship.id !== torpedo.ownerId && !hostile) {
          reportCombat(encounter.combatReports, torpedo.ownerId, burstTime, {
            kind: 'collateral', weapon: torpedo.launchNumber, ship: `${ship.identity.name} ${ship.identity.pennant}`,
          });
        }
      }
      // Every burst is a HIT: on a ship, a decoy, a rock or by collision.
      reportCombat(encounter.combatReports, torpedo.ownerId, burstTime, { kind: 'hit', weapon: torpedo.launchNumber });
      continue;
    }
    // Only the fuse bursts. A round that missed or outlived its fuel or its life disarms and is lost.
    // A torpedo whose seeker target has opened past it has missed. One with no target in its
    // seeker only passed its estimate: it searches on (WEAPON_TUNING.guidance.pastEstimate)
    // until its life runs out.
    const past = torpedo.seekerOn && toAim > 2 * spec.fuse.proximity_km
      && Math.hypot(aim.pos.x - torpedo.pos.x, aim.pos.y - torpedo.pos.y) > toAim && toAim < 200;
    const opening = past && hasSeekerTarget(torpedo);
    if (past && !hasSeekerTarget(torpedo)) torpedo.passed = true;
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

/**
 * A hostile act: a round guided at us. The fire control heard on a launch warning's bearing is
 * the attacker's; its track is HOSTILE from now on (classifier.ts, standard identity).
 */
function markAttackers(ship: SpaceShip, launchBearings: readonly number[], time: number): void {
  if (launchBearings.length === 0) return;
  const own = ship.helm.s.pos;
  const err = SENSOR_TUNING.classifier.hostileActBearing_rad / Math.sqrt(SENSOR_TUNING.esm.bearingGate);
  for (const bearing of launchBearings) {
    const candidates = tracksOnBearing(ship.sensors.tracker.tracks, own, bearing, err, time,
      track => track.emitters?.some(estimate => estimate.kind === eEmitterKind.FireControl
        && time - estimate.heard <= 2 * SENSOR_TUNING.esm.update_s) ?? false);
    if (candidates.length === 1) candidates[0].hostileAct ??= time;
  }
}

/** Group emitters by receiver once, after damage and point defence have been resolved. */
function reportRadarWarnings(encounter: Encounter, time: number): void {
  const lockersByTarget = new Map<number, SpaceShip[]>();
  const seekersByTarget = new Map<number, Torpedo[]>();
  const illuminatorsByTarget = new Map<number, number[]>();
  const roundsByOwner = new Map<number, Torpedo[]>();
  for (const torpedo of encounter.torpedoes) {
    appendFor(roundsByOwner, torpedo.ownerId, torpedo);
    const illuminated = activeSeekerIllumination(torpedo);
    if (illuminated !== null) appendFor(seekersByTarget, illuminated, torpedo);
  }
  const distress = [];
  for (const ship of encounter.ships) {
    if (ship.weapons.destroyed) continue;
    const radar = ship.sensors.radar;
    const mode = fireControlMode(ship, roundsByOwner.get(ship.id) ?? [], time);
    if (radar.illuminated !== null && (mode === eFireControlMode.Track || mode === eFireControlMode.Illuminate)) {
      appendFor(lockersByTarget, radar.illuminated, ship);
      if (mode === eFireControlMode.Illuminate) appendFor(illuminatorsByTarget, radar.illuminated, ship.id);
    }
    if (ship.sosBeacon) distress.push(ship);
  }
  for (const ship of encounter.ships) {
    // The radar warning receiver is part of the ESM receiver.
    const listening = sensorEffectiveness(ship, eSensorUnitKey.Esm) > 0;
    if (!listening) ship.rwr.radarSignal = false;
    const previousLock = ship.rwr.lock;
    const previousSeeker = ship.rwr.seeker;
    const own = ship.helm.s.pos;
    const previousLaunch = ship.rwr.launch;
    const lockers = listening ? lockersByTarget.get(ship.id) : undefined;
    // A locker illuminates while its own semi-active round rides the LOCK to us, from the tube to
    // the terminal phase: the radar changes from LOCK looks to continuous illumination.
    const illuminators = illuminatorsByTarget.get(ship.id);
    // An active seeker is heard by its own radar; anti-radiation and infrared seekers arrive unannounced.
    const seekers = listening ? seekersByTarget.get(ship.id) : undefined;
    ship.rwr.lock = lockers !== undefined;
    const lockBearings: number[] = [];
    const launchBearings: number[] = [];
    if (lockers) {
      for (const other of lockers) {
        const bearings = illuminators?.includes(other.id) ? launchBearings : lockBearings;
        bearings.push(angleOf(sub(other.helm.s.pos, own)));
      }
    }
    ship.rwr.launch = launchBearings.length > 0;
    ship.rwr.seeker = seekers !== undefined;
    ship.rwr.lockBearings = lockBearings;
    ship.rwr.launchBearings = launchBearings;
    markAttackers(ship, launchBearings, time);
    ship.rwr.seekerBearings = seekers?.map((torpedo) => angleOf(sub(torpedo.pos, own))) ?? [];
    // SOS beacons: an open distress call carries the caller's position and pennant.
    ship.rwr.distress = listening ? distress.filter((other) => other !== ship)
      .map((other) => ({ id: other.id, pos: { ...other.helm.s.pos }, label: `${FLEET_CLASSES[other.identity.fleetClass].prefix} ${other.identity.pennant}` })) : [];
    // A new warning carries the bearing of the emitter or round that raised it.
    const first = (bearings: readonly number[]) => bearings[0] ?? 0;
    if (ship.rwr.lock && !previousLock) reportCombat(encounter.combatReports, ship.id, time, { kind: 'lock-warning', bearing: first([...ship.rwr.lockBearings, ...ship.rwr.launchBearings]) });
    if (ship.rwr.launch && !previousLaunch) reportCombat(encounter.combatReports, ship.id, time, { kind: 'launch-warning', bearing: first(ship.rwr.launchBearings) });
    if (ship.rwr.seeker && !previousSeeker) reportCombat(encounter.combatReports, ship.id, time, { kind: 'seeker-warning', bearing: first(ship.rwr.seekerBearings) });
  }
}
function runCrew(_encounter: Encounter): void {}

/** One tick: orders → flight → space → energy → emissions → snapshot → sensing → weapons → crew. */
export function stepEncounter(encounter: Encounter, dt: number): void {
  const nextTime = encounter.timeTicks + dt * TICKS_PER_SECOND;
  const time = nextTime * SIM_DT;
  stepCrew(encounter, time);
  stepCountdowns(encounter, time);
  // Repairs and faults first: this tick's orders and flight see the units as they now are.
  for (const ship of encounter.ships) {
    for (const change of stepUnitRepairs(ship, time, dt)) reportCombat(encounter.combatReports, ship.id, time, { kind: 'casualty', ...change });
    for (const effect of stepShipEffects(ship, time, dt)) {
      if (effect.kind === 'airLow') reportCombat(encounter.combatReports, ship.id, time, { kind: 'air' });
      else shipLost(encounter, ship, effect.loss, time);
    }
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
  stepSpace(encounter, time, dt);
  balanceEnergy(encounter);
  collectEmissions(encounter);
  takeSnapshot(encounter, time);
  const shipsById = new Map<number, SpaceShip>();
  for (const ship of encounter.ships) shipsById.set(ship.id, ship);
  sense(encounter, nextTime, time, dt);
  resolveWeapons(encounter, shipsById, time, dt, shipStarts);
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
