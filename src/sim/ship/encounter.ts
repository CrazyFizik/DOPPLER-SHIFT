// Encounter: every ship of one battle, the space around them, and the fixed order of one 60 Hz
// tick (ship-systems.md "The tick"). Steps whose units are still stubs are empty and named, so
// each stage fills its own step without reordering the others.
import { createRng } from '../rng';
import { crossedInterval, SIM_DT, TICKS_PER_SECOND } from '../clock';
import { setFlightStep, stepFlightState } from './flightState';
import { applyOrder, emitterTrack, ewEffectiveness, ewSuite, fireControlEffectiveness, fireControlTrack, interrogate, launchTrack, radarEffectiveness, rangedTrack, sensorEffectiveness, shipMass, type SpaceShip } from './spaceShip';
import { iffReply, rankOf, relationTo, FLEET_CLASSES } from './registry';
import { KESTREL_BLUEPRINT, massBudget } from '../blueprints';
import { ENVIRONMENT_IDS, stepEnvironment, type Environment } from '../environment';
import { radarFrame, recordAfterglow, setRadarLock, stepRadar, type RadarPlot } from '../sensors/radar';
import { stepEsm, stepInfrared, stepPassiveRadar, type BearingPlot } from '../sensors/passive';
import { crossSection, DEG, gaussian, type Signature } from '../sensors/signature';
import { recentSources, trackPosition, trackUncertainty, trackVelocity, updateTracker, type Track } from '../sensors/tracker';
import { guidance, missDistance, stepTorpedo, type AimPoint, type Torpedo } from '../weapons/torpedo';
import { fragmentDamage, irPickupRange, TORPEDOES, type SeekerMode, bearingEngageable } from '../weapons/torpedoBlueprints';
import { WEAPON_TUNING } from '../weapons/tuning';
import { reportCombat, type BridgeReports } from '../weapons/combatReport';
import { applyShipDamage, stepUnitRepairs, syncFlightUnits } from './damage';
import { powerState } from './units';
import { SENSOR_TUNING } from '../sensors/tuning';
import { add, angleOf, fromAngle, sub, wrapAngle, type Vec2 } from '../vec';

/** Every consumer of randomness gets its own stream, so a new one never shifts anyone else's noise. */
export type StreamPurpose = 'radar' | 'passive' | 'esm' | 'ir' | 'tracker' | 'ai' | 'ew' | 'weapons' | 'damage' | 'faults' | 'fuse';
const PURPOSES: readonly StreamPurpose[] = ['radar', 'passive', 'esm', 'ir', 'tracker', 'ai', 'ew', 'weapons', 'damage', 'faults', 'fuse'];

/** A chaff cloud's radius at `time`, km (0: a point reflector, the cloud model off). */
function chaffRadius(object: { kind: string; born?: number }, time: number): number {
  const cloud = SENSOR_TUNING.chaffCloud;
  if (!cloud.on || object.kind !== 'chaff' || object.born === undefined) return 0;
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
  /**
   * Drive reactors that went up, newest last (bounded): where and when. A blast is a flash every
   * working IRST in the sector sees (kill confirmation) and a big burst on the plot.
   */
  blasts: { shipId: number; pos: Vec2; time: number }[];
}

/** A destroyed ship breaks into a few large fragments that radar tracks like rocks (WEAPON_TUNING.debris). */
export function shatter(encounter: Encounter, ship: SpaceShip, time: number): void {
  const d = WEAPON_TUNING.debris;
  const random = streamFor(encounter, ship.id, 'damage');
  const count = d.min + Math.floor(random() * (d.max - d.min + 1));
  for (let i = 0; i < count; i++) {
    encounter.environment.objects.push({
      id: encounter.environment.nextId++, kind: 'debris', pos: { ...ship.helm.s.pos },
      vel: add(ship.helm.s.vel, { x: d.spread_kms * gaussian(random), y: d.spread_kms * gaussian(random) }),
      rcs: sizeFactor(ship) * d.rcsShare, ir: 0, expires: time + d.life_s,
    });
  }
}

/** What a radar set's pulse pattern tells about the class that carries it (data/radars.json keys). */
const CLASS_BY_RADAR: Readonly<Record<string, string>> = {
  corvette: FLEET_CLASSES.corvette.name, patrol: FLEET_CLASSES.patrolShip.name, boat: FLEET_CLASSES.boat.name,
  frigate: FLEET_CLASSES.frigate.name, destroyer: FLEET_CLASSES.destroyer.name, cruiser: FLEET_CLASSES.cruiser.name,
  battlecruiser: FLEET_CLASSES.battlecruiser.name, merchant: 'Merchant',
};

/** What an echo that is no ship looks like, once a few looks show no hull (CLS). */
const OBJECT_CLASS: Partial<Record<string, string>> = { asteroid: 'Rock', debris: 'Debris' };

/**
 * Non-cooperative identification (sensor-model 7.6), piece by piece. Our radar's looks at the
 * echo give the rank, then the class and so the navy, then the hull itself (its name). ESM that
 * has heard a search radar long enough knows the set, so the likely class and navy, never the
 * name. (The tracker's hidden key finds the contact, the jam simplification used for association.)
 */
function identifyTrack(encounter: Encounter, shipsById: ReadonlyMap<number, SpaceShip>, track: Track, time: number): void {
  if (track.key < 0 || track.status === 'lost' || track.recognised) return;
  const t = SENSOR_TUNING.radar.identify;
  const looks = track.looks ?? 0;
  const contact = shipsById.get(track.key);
  if (!contact) {
    // A rock or a wreck: a few looks show there is no hull to it.
    if (looks >= t.rankLooks && track.classGuess === undefined) {
      const object = encounter.environment.objects.find((other) => other.id === track.key);
      if (object) track.classGuess = OBJECT_CLASS[object.kind];
    }
    return;
  }
  if (looks >= t.rankLooks) track.rankGuess ??= rankOf(shipMass(contact));
  if (looks >= t.classLooks) {
    track.classGuess = FLEET_CLASSES[contact.identity.fleetClass].name;
    track.idSide = contact.identity.side;
  }
  if (looks >= t.nameLooks && !track.lastIff) {
    track.lastIff = iffReply(contact.identity);
    track.recognised = true;
  }
  if (track.sourceSeen.E !== undefined && track.emitter !== 'jammer') {
    track.esmSince ??= track.sourceSeen.E;
    if (!track.classGuess && time - track.esmSince >= t.esmId_s) {
      track.classGuess = CLASS_BY_RADAR[contact.units.avionics.radar.spec.set.id];
      // Each navy fields its own sets: the set gives away whose ship it is, friend or foe.
      track.idSide = contact.identity.side;
    }
  }
}

/** A ship's drive reactor went up: recorded once, and seen by every working IRST. */
export function recordBlast(encounter: Encounter, lost: SpaceShip, time: number): void {
  if (encounter.blasts.some((blast) => blast.shipId === lost.id)) return;
  encounter.blasts.push({ shipId: lost.id, pos: { ...lost.helm.s.pos }, time });
  if (encounter.blasts.length > BLASTS_LIMIT) encounter.blasts.shift();
  seeBlast(encounter, lost, time);
}

/**
 * A reactor going up is a flash every working IRST in the sector sees: each observer logs its
 * bearing, and a track it holds of that ship becomes KIA: nobody survives it.
 */
function seeBlast(encounter: Encounter, lost: SpaceShip, time: number): void {
  for (const observer of encounter.ships) {
    if (observer === lost || sensorEffectiveness(observer, 'irst') === 0) continue;
    const offset = sub(lost.helm.s.pos, observer.helm.s.pos);
    reportCombat(encounter.combatReports, observer.id, time, { kind: 'blast', bearing: angleOf(offset) });
    for (const track of observer.sensors.tracker.tracks) {
      if (track.key === lost.id && track.status !== 'lost') track.assessment = 'KIA';
    }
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
    torpedoes: [], nextTorpedoId: TORPEDO_IDS, combatReports: new Map(), disarmed: [], blasts: [],
  };
}

/** A 32-bit integer mix (the murmur3 finaliser), for deriving stream seeds. */
function mix(h: number): number {
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/** The random stream of one (ship, purpose) pair, derived from the encounter seed. */
export function streamFor(encounter: Encounter, shipId: number, purpose: StreamPurpose): () => number {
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
    if (ship.helm.dt !== dt) setFlightStep(ship.helm, dt);
    for (const order of ship.controller.orders(ship, dt)) applyOrder(ship, order);
  }
}

function fly(encounter: Encounter, dt: number): void {
  for (const ship of encounter.ships) {
    if (ship.weapons.destroyed) {
      // A wreck has no drive or pilot: it drifts. Skipping the flight model keeps wrecks cheap.
      const s = ship.helm.s;
      s.pos = { x: s.pos.x + s.vel.x * dt, y: s.pos.y + s.vel.y * dt };
      ship.helm.thrust = 0;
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
    const random = streamFor(encounter, ship.id, 'ew');
    while (ship.ew.pendingDrops > 0) {
      ship.ew.pendingDrops--;
      const { chaff, flare, decoyEject_kms } = SENSOR_TUNING;
      // One mixed kit: the chaff and the flare leave together, in one random direction.
      const eject = fromAngle(2 * Math.PI * random(), decoyEject_kms);
      const release = () => ({ id: environment.nextId++, pos: { ...ship.helm.s.pos }, vel: add(ship.helm.s.vel, eject) });
      environment.objects.push(
        (() => {
          const rcs = chaff.rcsMin + (chaff.rcsMax - chaff.rcsMin) * random();
          return { ...release(), kind: 'chaff' as const, rcs, ir: 0, initial: rcs, born: time, expires: time + chaff.life_s };
        })(),
        { ...release(), kind: 'flare', rcs: 0, ir: flare.ir, initial: flare.ir, born: time, expires: time + flare.life_s },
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

/** Radar cross-section scales with the hull's area: (mass / Kestrel's)^(2/3). */
function sizeFactor(ship: SpaceShip): number {
  return (massBudget(ship.blueprint).wet / massBudget(KESTREL_BLUEPRINT).wet) ** (2 / 3);
}

/** A drive's plume at full throttle relative to Kestrel's: its exhaust power, thrust times exhaust speed. */
function plumeFactor(ship: SpaceShip): number {
  const engine = ship.blueprint.thruster.engine;
  const reference = KESTREL_BLUEPRINT.thruster.engine;
  return (engine.thrust_kN * engine.exhaustVelocity_kms) / (reference.thrust_kN * reference.exhaustVelocity_kms);
}

function takeSnapshot(encounter: Encounter): void {
  const ships: Signature[] = encounter.ships.map((ship) => {
    const ew = ewEffectiveness(ship);
    const radar = ship.sensors.radar;
    const radarPower = radarEffectiveness(ship);
    const fcPower = fireControlEffectiveness(ship);
    const held = radar.fireControlOn ? fireControlTrack(ship, radar.lock) : undefined;
    return {
      id: ship.id, kind: 'ship', broadcastRole: 'SHIP', pos: { ...ship.helm.s.pos }, vel: { ...ship.helm.s.vel }, heading: ship.helm.s.heading,
      rcs: sizeFactor(ship), aspectDependent: true, ir: ship.helm.thrust * plumeFactor(ship), throttle: ship.helm.thrust,
      radar: radar.on && radarPower > 0 ? { power: radarPower * radar.spec.power, channel: radar.channel, frame_s: radarFrame(radar) } : null,
      directedRadar: held ? { receiverId: held.key, power: fcPower * radar.spec.power } : undefined,
      jammer: ship.ew.jammer ? ew * ewSuite(ship).jammerPower : 0, drfm: ship.ew.drfm.ghosts.length > 0 && ew > 0 ? ship.ew.drfm.ghosts : null,
    };
  });
  const objects: Signature[] = encounter.environment.objects.map((object) => ({
    broadcastRole: object.kind === 'beacon' || object.kind === 'jammerBuoy' ? 'NAV' : undefined,
    id: object.id, kind: object.kind, pos: { ...object.pos }, vel: { ...object.vel }, heading: 0, rcs: object.rcs,
    aspectDependent: false, ir: object.ir, throttle: 0,
    // A navigation beacon is a weak transmitter (a fiftieth of a warship's radar): heard far by
    // ESM, but its echoes light passive radar only close to it.
    radar: object.channel !== undefined ? { power: SENSOR_TUNING.beaconPower, channel: object.channel, frame_s: SENSOR_TUNING.radar.scan_s } : null,
    jammer: object.jamming ?? 0, drfm: null,
  }));
  const torpedoes: Signature[] = encounter.torpedoes.map((torpedo) => {
    const spec = TORPEDOES[torpedo.type];
    // Only an active seeker transmits; semi-active and anti-radiation seekers are silent.
    const active = torpedo.mode === 'active';
    return {
      id: torpedo.id, kind: 'torpedo', pos: { ...torpedo.pos }, vel: { ...torpedo.vel }, heading: 0, rcs: spec.rcs,
      aspectDependent: false, ir: torpedo.burning ? spec.ir : 0, throttle: 0,
      radar: active ? { power: spec.seeker.activePower, channel: spec.seeker.activeChannel, frame_s: SENSOR_TUNING.radar.scan_s } : null,
      jammer: 0, drfm: null, ownerId: torpedo.ownerId,
    };
  });
  encounter.snapshot = [...ships, ...objects, ...torpedoes];
}

/** Whether each ship's radar was on at its last IFF pass. */
const radarWasOn = new WeakMap<SpaceShip, boolean>();
const NO_RESERVED_NUMBERS: ReadonlySet<number> = new Set();

/** Each ship samples the snapshot with its own sensors and random streams, then updates its tracks. */
function sense(encounter: Encounter, shipsById: ReadonlyMap<number, SpaceShip>, nextTime: number, time: number, dt: number): void {
  const sampleEsm = crossedInterval(encounter.timeTicks, nextTime, SENSOR_TUNING.esm.update_s);
  const sampleIr = crossedInterval(encounter.timeTicks, nextTime, SENSOR_TUNING.ir.update_s);
  const reservedByOwner = new Map<number, Set<number>>();
  for (const { ownerId, trackNumber } of encounter.torpedoes) {
    const numbers = reservedByOwner.get(ownerId);
    if (numbers) numbers.add(trackNumber);
    else reservedByOwner.set(ownerId, new Set([trackNumber]));
  }
  const others: Signature[] = [];
  for (const [index, ship] of encounter.ships.entries()) {
    if (ship.weapons.destroyed) continue;
    const own = encounter.snapshot[index];
    others.length = 0;
    for (const signature of encounter.snapshot) {
      if (signature.id !== ship.id && signature.ownerId !== ship.id) others.push(signature);
    }
    const tracker = ship.sensors.tracker;
    // Without the CMS no return becomes a track: the tracks age into DR, no LOCK, no IFF. The ESM
    // receiver still drives the radar warning receiver.
    if (sensorEffectiveness(ship, 'cms') === 0) {
      setRadarLock(ship.sensors.radar, null);
      // The radar keeps its own display: its echoes still show, untracked.
      recordAfterglow(ship.sensors.radar, stepRadar(ship.sensors.radar, own, others, encounter.environment, radarEffectiveness(ship), dt,
        streamFor(encounter, ship.id, 'radar')), time);
      updateTracker(tracker, [], [], time, own.pos);
      for (const track of tracker.tracks) track.iff = undefined;
      if (sampleEsm) {
        const esm = sensorEffectiveness(ship, 'esm');
        ship.rwr.radarSignal = esm > 0 && stepEsm(own, others, esm, streamFor(encounter, ship.id, 'esm'))
          .some(plot => plot.emitter === 'radar' && plot.broadcastRole !== 'NAV');
      }
      continue;
    }
    const rangePlots: RadarPlot[] = [
      ...stepRadar(ship.sensors.radar, own, others, encounter.environment, radarEffectiveness(ship), dt, streamFor(encounter, ship.id, 'radar'),
        fireControlTrack(ship, ship.sensors.radar.lock)?.key ?? null, lockAim(ship, time)),
      ...stepPassiveRadar(own, others, sensorEffectiveness(ship, 'pcl'), dt, streamFor(encounter, ship.id, 'passive'), tracker.byKey, time),
    ];
    const bearingPlots: BearingPlot[] = [];
    if (sampleEsm) {
      const emissions = stepEsm(own, others, sensorEffectiveness(ship, 'esm'), streamFor(encounter, ship.id, 'esm'));
      ship.rwr.radarSignal = emissions.some(plot => plot.emitter === 'radar' && plot.broadcastRole !== 'NAV');
      bearingPlots.push(...emissions);
    }
    if (sampleIr) bearingPlots.push(...stepInfrared(own, others, sensorEffectiveness(ship, 'irst'), streamFor(encounter, ship.id, 'ir')));
    // Clutter map: the charted debris fields raise the confirmation threshold inside them.
    const fields = encounter.environment.fields;
    const inClutter = (pos: { x: number; y: number }): boolean =>
      fields.some((field) => Math.hypot(pos.x - field.center.x, pos.y - field.center.y) <= field.radius_km);
    // The echoes carry the error their track's estimate still has (recorded after the tracker has
    // taken them, so a new track's first-estimate offset applies to its first echo too).
    const echoError = (plot: RadarPlot) => {
      const bias = plot.objectId === null ? undefined : tracker.byKey.get(plot.objectId)?.bias;
      return bias ? { x: bias.x, y: bias.y } : { x: 0, y: 0 };
    };
    // A number our round in flight follows is never given to a new contact.
    tracker.reserved = reservedByOwner.get(ship.id) ?? NO_RESERVED_NUMBERS;
    const aged = updateTracker(tracker, rangePlots, bearingPlots, time, own.pos, inClutter, own.vel);
    recordAfterglow(ship.sensors.radar, rangePlots, time, echoError);
    // The LOCK drops when the track goes, the contact leaves the fire-control range, or the set fails.
    if (ship.sensors.radar.lock !== null && !fireControlTrack(ship, ship.sensors.radar.lock)) setRadarLock(ship.sensors.radar, null);
    // Active IFF can interrogate a fresh confirmed contact. The last signed reply stays with
    // that track while silent. A launch declaration contains only a faction and adds no plot.
    // It runs with the tracker's ageing pass, or when the radar was switched: only then can a
    // status, a plot or the ability to interrogate have changed.
    const radarSwitched = radarWasOn.get(ship) !== ship.sensors.radar.on;
    radarWasOn.set(ship, ship.sensors.radar.on);
    if (!aged && !radarSwitched) continue;
    for (const track of tracker.tracks) {
      if (aged) {
        identifyTrack(encounter, shipsById, track, time);
        // A struck contact with no further emissions is MIA until it burns or transmits again.
        if (track.hitAt !== undefined) {
          const sign = Math.max(track.hitAt, track.sourceSeen.E ?? -Infinity, track.sourceSeen.I ?? -Infinity);
          if (track.assessment === 'HIT' && time - sign >= SENSOR_TUNING.radar.mia_s) {
            track.assessment = 'MIA';
            track.miaAt = time;
          } else if (track.assessment === 'MIA' && sign > (track.miaAt ?? Infinity)) {
            track.assessment = 'HIT';
          }
        }
      }
      const interrogating = ship.sensors.radar.on && track.status === 'confirmed';
      if (!interrogating) track.iff = undefined;
      if (track.status !== 'confirmed' || track.lastUpdate !== time) continue;
      const contact = shipsById.get(track.key);
      if (interrogating) {
        track.iff = contact ? interrogate(contact, ship.identity.side) : null;
        if (track.iff) track.lastIff = track.iff;
      }
      if (contact && contact.weapons.declarationUntil > time) {
        track.declaredSide = contact.identity.side;
      }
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
  if (torpedo.homing !== null) {
    const target = encounter.snapshot.find((signature) => signature.id === torpedo.homing);
    if (target) {
      // The seeker's own estimate: kept if the seeker loses the target.
      torpedo.aim = { pos: { ...target.pos }, vel: { ...target.vel }, time };
      torpedo.held = true;
      return { pos: target.pos, vel: target.vel };
    }
  }
  // Only a torpedo with a datalink is steered by its ship's track.
  // A coasting track is our own guess: the torpedo keeps its last estimate instead, and the
  // lost-target clock runs.
  const track = owner && !owner.weapons.destroyed && TORPEDOES[torpedo.type].datalink
    ? launchTrack(owner, torpedo.trackNumber)
    : undefined;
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

/** What one seeker mode finds around `center`, or null (torpedoBlueprints.ts). */
function acquire(encounter: Encounter, torpedo: Torpedo, owner: SpaceShip | undefined, mode: SeekerMode, center: Vec2, time: number): number | null {
  const seeker = TORPEDOES[torpedo.type].seeker;
  if (mode === 'infrared') {
    // The hottest source near the line to the aim point, inside the IR gate: a drive that burns,
    // or a flare dropped to decoy it.
    const line = angleOf(sub(center, torpedo.pos));
    let best: number | null = null;
    let bestHeat = 0;
    for (const object of encounter.snapshot) {
      if (object.id === torpedo.ownerId || object.kind === 'torpedo' || object.ir <= 0) continue;
      const off = Math.abs(wrapAngle(angleOf(sub(object.pos, torpedo.pos)) - line));
      if (off > seeker.irGate_deg * DEG) continue;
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
  if (mode === 'antiRadiation') {
    // The transmitter nearest the line to the aim point, inside the seeker's gate.
    const line = angleOf(sub(center, torpedo.pos));
    let best: number | null = null;
    let bestOff = seeker.gate_deg * DEG;
    for (const object of encounter.snapshot) {
      if (object.id === torpedo.ownerId || object.kind === 'torpedo') continue;
      const loud = Math.max(object.radar?.power ?? 0, object.directedRadar?.power ?? 0, object.jammer);
      if (loud <= 0) continue;
      const off = Math.abs(wrapAngle(angleOf(sub(object.pos, torpedo.pos)) - line));
      if (off <= bestOff) {
        best = object.id;
        bestOff = off;
      }
    }
    return best;
  }
  const basket = seeker.basket_km;
  const inBasket = (object: Signature) => Math.hypot(object.pos.x - center.x, object.pos.y - center.y) <= basket;
  let lit: Signature | undefined;
  if (mode === 'semiActive') {
    // The reflection of the owner's LOCK: only while it is held on an object in the basket.
    if (!owner || !owner.sensors.radar.fireControlOn) return null;
    const key = fireControlTrack(owner, owner.sensors.radar.lock)?.key;
    lit = key === undefined ? undefined : encounter.snapshot.find((object) => object.id === key);
    if (!lit || !inBasket(lit)) return null;
  }
  // Active: the strongest echo. Semi-active: the lit target or chaff in the basket, which the
  // LOCK's beam lights as well (a decoy kit's dipoles jam both radar channels).
  let best: number | null = null;
  let bestScore = 0;
  for (const object of encounter.snapshot) {
    if (object.id === torpedo.ownerId || object.kind === 'torpedo' || !inBasket(object)) continue;
    if (lit && object !== lit && object.kind !== 'chaff') continue;
    const miss = Math.max(0, Math.hypot(object.pos.x - center.x, object.pos.y - center.y) - chaffRadius(object, time));
    // The strongest echo (chaff can win): a ship's by its aspect to the round. The 50 km weighs
    // position against strength: lower (20 km) narrows a decoy's window, the held target sticks;
    // higher (100 km) lets a separated kit keep winning (countermeasures.md §3).
    const strength = crossSection(object, torpedo.pos);
    const score = strength / (miss + 50);
    if (score > bestScore) {
      best = object.id;
      bestScore = score;
    }
  }
  return best;
}

/**
 * The terminal phase opens within the seeker's range of the aim point. Every tick it tries the
 * type's modes in order around its current target (or the aim point): semi-active while the
 * owner's LOCK lights the target, then its own radar; an anti-radiation seeker loses a target
 * that stops transmitting and flies on its last estimate until something transmits again.
 */
function updateSeeker(encounter: Encounter, torpedo: Torpedo, owner: SpaceShip | undefined, aim: AimPoint, time: number): void {
  const seeker = TORPEDOES[torpedo.type].seeker;
  if (!torpedo.seekerOn) {
    if (Math.hypot(aim.pos.x - torpedo.pos.x, aim.pos.y - torpedo.pos.y) >= seeker.range_km) return;
    torpedo.seekerOn = true;
  }
  for (const mode of seeker.modes) {
    const target = acquire(encounter, torpedo, owner, mode, aim.pos, time);
    torpedo.mode = mode;
    torpedo.homing = target;
    if (target !== null) return;
  }
}

/** Launches, torpedo guidance and fuses, point defence, and what the radar warning receivers see. */
function resolveWeapons(encounter: Encounter, shipsById: ReadonlyMap<number, SpaceShip>, time: number, dt: number): void {
  const t = WEAPON_TUNING;
  for (const ship of encounter.ships) {
    const w = ship.weapons;
    const bay = ship.weapons.destroyed ? 0 : ship.units.weapons.bay.effectiveness();
    const ready = (index: number) => w.tubes[index]?.loaded != null && w.tubes[index].readyAt <= time;
    // A ranged track takes any torpedo; a bearing-only one is sent a round down the bearing with
    // its seeker open: an ESM bearing only an ARM, an infrared one any round (bearingEngageable).
    const targetFor = (index: number, number: number) => {
      const ranged = launchTrack(ship, number);
      if (ranged) return ranged;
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
        // A torpedo without a datalink, or one sent down a bearing, flies on its own seeker from the tube.
        mode: TORPEDOES[type].datalink && track.pos !== null ? null : TORPEDOES[type].seeker.modes[0],
        seekerOn: !TORPEDOES[type].datalink || track.pos === null,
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
    const before = { ...torpedo.pos };
    // Past its estimate with nothing in its seeker, a round either keeps seeking or coasts on.
    if (torpedo.homing !== null) torpedo.passed = false;
    const coasting = torpedo.passed === true && WEAPON_TUNING.guidance.pastEstimate === 'coast';
    stepTorpedo(torpedo, coasting ? { x: 0, y: 0 } : guidance(torpedo, aimFor(encounter, torpedo, owner, time), torpedo.seekerOn), dt);
    // Fuse: safe until the round first clears its launcher by its fragment radius with a margin.
    // Armed, it bursts within the proximity distance of any ship but the one that fired it
    // (whoever's: a passing civilian too), of an asteroid, a beacon, a buoy, a wreck, chaff or a
    // flare (decoys exist to set it off); or on the way out of a near miss of a live ship whose
    // closest approach fell inside the fragment field.
    const passOf = (pos: Vec2, vel: Vec2) =>
      missDistance(before, torpedo.pos, { x: pos.x - vel.x * dt, y: pos.y - vel.y * dt }, pos);
    const shipPass = (ship: SpaceShip) => passOf(ship.helm.s.pos, ship.helm.s.vel);
    // A hit is a burst on a hostile ship or on the ship the torpedo was fired at.
    let nearest = Infinity;
    let obstacle = Infinity;
    for (const ship of encounter.ships) {
      if (ship.id === torpedo.ownerId) continue;
      if (ship.weapons.destroyed) obstacle = Math.min(obstacle, shipPass(ship));
      else nearest = Math.min(nearest, shipPass(ship));
    }
    const launcher = owner?.helm.s.pos;
    torpedo.armed ||= !launcher || Math.hypot(torpedo.pos.x - launcher.x, torpedo.pos.y - launcher.y)
      >= spec.warhead.fragmentRadius_km * WEAPON_TUNING.fuse.armMargin;
    const armed = torpedo.armed;
    // A chaff cloud trips the fuse by chance: the thinner the cloud, the likelier a clean pass.
    let dipole = false;
    const cloud = SENSOR_TUNING.chaffCloud;
    for (const object of encounter.environment.objects) {
      const pass = passOf(object.pos, object.vel);
      // Any body, and a kit's dense core, within the fuse distance: a certain burst.
      if (!cloud.on || object.kind !== 'chaff' || pass <= spec.fuse.proximity_km) {
        obstacle = Math.min(obstacle, pass);
        continue;
      }
      const r = Math.max(chaffRadius(object, time), spec.fuse.proximity_km);
      if (!armed || dipole || pass > r) continue;
      const path = Math.hypot(torpedo.pos.x - before.x, torpedo.pos.y - before.y);
      const thinning = object.initial ? object.rcs / object.initial : 1;
      if (streamFor(encounter, torpedo.ownerId, 'fuse')() < 1 - Math.exp(-cloud.fuseDensity * thinning * path / (Math.PI * r * r))) dipole = true;
    }
    const fused = armed && (dipole || Math.min(nearest, obstacle) <= spec.fuse.proximity_km
      || (torpedo.closest !== null && nearest > torpedo.closest && torpedo.closest <= spec.warhead.fragmentRadius_km));
    // The near-miss memory starts once the fuse is armed: a pass before then is not a miss.
    torpedo.closest = armed ? nearest : null;
    if (torpedo.deltaVLeft <= 0) torpedo.dryAt ??= time;
    if (fused) {
      // The fragment field strikes every ship inside it, whoever's.
      const intended = owner?.sensors.tracker.byNumber.get(torpedo.trackNumber)?.key;
      let hostileHit = false;
      for (const ship of encounter.ships) {
        if (ship.weapons.destroyed) continue;
        const damage = fragmentDamage(spec, shipPass(ship));
        if (damage <= 0) continue;
        const hostile = relationTo(ship.identity.side, owner?.identity.side) === 'hostile';
        hostileHit ||= hostile || ship.id === torpedo.homing || ship.id === intended;
        const intact = !ship.weapons.destroyed;
        applyShipDamage(ship, damage, streamFor(encounter, ship.id, 'damage'), torpedo.pos, time);
        if (intact && ship.weapons.destroyed) shatter(encounter, ship, time);
        // Battle damage assessment: the round's owner holds a track of the struck ship: HIT.
        const struck = owner?.sensors.tracker.byKey.get(ship.id);
        if (struck && struck.status !== 'lost' && !struck.assessment) {
          struck.assessment = 'HIT';
          struck.hitAt = time;
        }
        if (ship.reactorLost) recordBlast(encounter, ship, time);
        reportCombat(encounter.combatReports, ship.id, time, {
          kind: 'damage', hull: ship.weapons.hull, casualty: ship.lastHit && { ...ship.lastHit },
        });
        // A neutral or an ally struck: the owner's log says so (the sector fines it).
        if (ship.id !== torpedo.ownerId && !hostile) {
          reportCombat(encounter.combatReports, torpedo.ownerId, time, {
            kind: 'collateral', weapon: torpedo.launchNumber, ship: `${ship.identity.name} ${ship.identity.pennant}`,
          });
        }
      }
      reportCombat(encounter.combatReports, torpedo.ownerId, time, { kind: hostileHit ? 'hit' : 'miss', weapon: torpedo.launchNumber });
      continue;
    }
    // Only the fuse bursts. A round that missed or outlived its fuel or its life disarms and is lost.
    // A torpedo whose seeker target has opened past it has missed. One with no target in its
    // seeker only passed its estimate: it searches on (WEAPON_TUNING.guidance.pastEstimate)
    // until its life runs out.
    const past = torpedo.seekerOn && toAim > 2 * spec.fuse.proximity_km
      && Math.hypot(aim.pos.x - torpedo.pos.x, aim.pos.y - torpedo.pos.y) > toAim && toAim < 200;
    const opening = past && torpedo.homing !== null;
    if (past && torpedo.homing === null) torpedo.passed = true;
    // Its Δv spent and the coast run out, or its life over. The life runs from the last fix on the
    // target (the aim time): a round that held a target (its seeker's or its ship's datalink
    // track) lives lostLifetime_s after losing it; one that never held a target (sent down a
    // bearing) lives its type's life_s from the launch, its only fix.
    const dry = torpedo.dryAt !== undefined && time - torpedo.dryAt >= WEAPON_TUNING.guidance.fuelOut_s;
    const life = torpedo.held === true ? WEAPON_TUNING.guidance.lostLifetime_s : spec.life_s;
    if (opening || dry || time - torpedo.aim.time >= life) {
      const weapon = torpedo.launchNumber;
      reportCombat(encounter.combatReports, torpedo.ownerId, time, opening ? { kind: 'miss', weapon }
        : { kind: 'expired', weapon, reason: dry ? 'fuel' : torpedo.held === true ? 'lost' : 'unfound' });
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
      .filter((torpedo) => relationTo(ship.identity.side, sideOf(torpedo.ownerId)) === 'hostile' && range(torpedo) <= set.range_km)
      .sort((a, b) => range(a) - range(b));
    let next = 0;
    for (const mount of pds.mounts) {
      if (mount.ammo_s <= 0 || mount.reloadUntil > 0) continue;
      const target = incoming[next++];
      if (!target) break;
      mount.ammo_s = Math.max(0, mount.ammo_s - dt);
      if (streamFor(encounter, ship.id, 'weapons')() < 1 - Math.exp(-set.killRate_s * effectiveness * dt)) {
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

/** Group emitters by receiver once, after damage and point defence have been resolved. */
function reportRadarWarnings(encounter: Encounter, time: number): void {
  const lockersByTarget = new Map<number, SpaceShip[]>();
  const seekersByTarget = new Map<number, Torpedo[]>();
  const illuminatorsByTarget = new Map<number, number[]>();
  const distress = [];
  for (const ship of encounter.ships) {
    if (ship.weapons.destroyed) continue;
    const radar = ship.sensors.radar;
    const track = radar.fireControlOn ? fireControlTrack(ship, radar.lock) : undefined;
    if (track && track.key !== ship.id) appendFor(lockersByTarget, track.key, ship);
    if (ship.sosBeacon) distress.push(ship);
  }
  for (const torpedo of encounter.torpedoes) {
    if (torpedo.homing === null) continue;
    if (torpedo.mode === 'active') appendFor(seekersByTarget, torpedo.homing, torpedo);
    else if (torpedo.seekerOn && torpedo.mode === 'semiActive') appendFor(illuminatorsByTarget, torpedo.homing, torpedo.ownerId);
  }
  for (const ship of encounter.ships) {
    // The radar warning receiver is part of the ESM receiver.
    const listening = sensorEffectiveness(ship, 'esm') > 0;
    if (!listening) ship.rwr.radarSignal = false;
    const previousLock = ship.rwr.lock;
    const previousSeeker = ship.rwr.seeker;
    const own = ship.helm.s.pos;
    const previousLaunch = ship.rwr.launch;
    const lockers = listening ? lockersByTarget.get(ship.id) : undefined;
    // A locker illuminates once its own semi-active round homes on us in the terminal phase: the
    // radar changes from LOCK looks to continuous illumination, and the receiver hears the change.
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
    ship.rwr.seekerBearings = seekers?.map((torpedo) => angleOf(sub(torpedo.pos, own))) ?? [];
    // SOS beacons: an open distress call carries the caller's position and pennant.
    ship.rwr.distress = listening ? distress.filter((other) => other !== ship)
      .map((other) => ({ id: other.id, pos: { ...other.helm.s.pos }, label: `${FLEET_CLASSES[other.identity.fleetClass].prefix} ${other.identity.pennant}` })) : [];
    if (ship.rwr.lock && !previousLock) reportCombat(encounter.combatReports, ship.id, time, { kind: 'lock-warning' });
    if (ship.rwr.launch && !previousLaunch) reportCombat(encounter.combatReports, ship.id, time, { kind: 'launch-warning' });
    if (ship.rwr.seeker && !previousSeeker) reportCombat(encounter.combatReports, ship.id, time, { kind: 'seeker-warning' });
  }
}
function runCrew(_encounter: Encounter): void {}

/** One tick: orders → flight → space → energy → emissions → snapshot → sensing → weapons → crew. */
export function stepEncounter(encounter: Encounter, dt: number): void {
  const nextTime = encounter.timeTicks + dt * TICKS_PER_SECOND;
  const time = nextTime * SIM_DT;
  // Repairs and faults first: this tick's orders and flight see the units as they now are.
  for (const ship of encounter.ships) {
    stepUnitRepairs(ship, time, dt, streamFor(encounter, ship.id, 'faults'));
    // Every change of power goes to the bridge's log: a SCRAM or POWER DOWN when it begins (after a
    // hit, a fault or an ENG switch), and the restart when the crew brings it back.
    const power = ship.weapons.destroyed ? ship.power : powerState(ship.units);
    if (power !== ship.power) {
      reportCombat(encounter.combatReports, ship.id, time, { kind: 'power', state: power, from: ship.power });
      ship.power = power;
    }
  }
  issueOrders(encounter, dt);
  fly(encounter, dt);
  stepSpace(encounter, time, dt);
  balanceEnergy(encounter);
  collectEmissions(encounter);
  takeSnapshot(encounter);
  const shipsById = new Map<number, SpaceShip>();
  for (const ship of encounter.ships) shipsById.set(ship.id, ship);
  sense(encounter, shipsById, nextTime, time, dt);
  resolveWeapons(encounter, shipsById, time, dt);
  runCrew(encounter);
  encounter.tick++;
  encounter.timeTicks = nextTime;
}

/** Game time of the encounter, s. */
export function encounterTime(encounter: Encounter): number {
  return encounter.timeTicks * SIM_DT;
}
