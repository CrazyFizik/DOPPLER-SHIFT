// SpaceShip: the hull, its installed units and the controller that gives it orders. Player and AI
// ships are the same type; only the controller differs (ship-systems.md "The design"). The
// FlightState holds what the ship needs to fly: route, order, autopilot and body. A forecast copies
// only the FlightState, never the other units or any random stream.
import type { InstallationId } from './equipment';
import { KESTREL_BLUEPRINT, massBudget, type ShipBlueprint } from '../blueprints';
import { allUnits, powerAvailable, unitById, unitsFromBlueprint, type ShipUnits } from './units';
import { orderRepair } from './damage';
import type { Vec2 } from '../vec';
import { TICKS_PER_SECOND } from '../clock';
import { addRoutePoint, createDefaultFlight, orderCoast, goToPoint, orderStop, toggleKeepCourse, type FlightState } from './flightState';
import { iffReply, pennantOf, rankOf, type IffReply, type ShipIdentity } from './registry';
import { createRadar, setRadarLock, setRadarRange, type RadarState } from '../sensors/radar';
import { esmReceiverGain } from '../sensors/radarEquation';
import type { EwBlueprint } from '../sensors/ewBlueprints';
import type { DrfmGhost } from '../sensors/signature';
import { createTracker, trackPosition, type Track, type Tracker } from '../sensors/tracker';
import { createIrstMemory, type IrstMemory } from '../sensors/passive';
import { TORPEDO_TYPES, type TorpedoType } from '../weapons/torpedoBlueprints';
import { WEAPON_TUNING } from '../weapons/tuning';
import { requiresIllumination, type Torpedo } from '../weapons/torpedo';
import { eCrewStatus, ePowerState, type eShipLoss, type eSide, type eSection, eUnitStatus } from './enums';
import { eFireControlMode, eTrackSource, eTrackStatus, eAssessment, type eSensorUnitKey } from '../sensors/enums';

/** What a controller can tell a ship. Player clicks and AI decisions are the same orders. */
export type Order =
  | { kind: 'goTo'; point: Vec2 }
  | { kind: 'addPoint'; point: Vec2 }
  | { kind: 'stop' }
  | { kind: 'coast' }
  | { kind: 'toggleCourse' }
  | { kind: 'radar'; on: boolean }
  | { kind: 'fireControl'; on: boolean }
  | { kind: 'channel'; channel: number }
  | { kind: 'mti'; on: boolean }
  /** RANGE: the search radar's instrumented range, km (the frame time scales with it). */
  | { kind: 'radarRange'; km: number }
  | { kind: 'transponder'; on: boolean }
  | { kind: 'jammer'; on: boolean }
  | { kind: 'drfm' }
  | { kind: 'chaff' }
  /** Radar LOCK on one of our tracks by its number, or release it (null). */
  | { kind: 'lock'; track: number | null }
  /** Fire one torpedo at one of our tracks: from the given tube, or the first ready one. */
  | { kind: 'launch'; track: number; tube?: number }
  /** Fire every ready tube at one track, one after another (null: stop the salvo). */
  | { kind: 'salvo'; track: number | null }
  /** A tube's loader feeds this type from now on; a tube holding another type unloads and reloads. */
  | { kind: 'tubeLoad'; tube: number; type: TorpedoType }
  /** CLEAR: forget every contact no sensor holds (DR and DATUM), instrument-ui §1.1. */
  | { kind: 'clearMemory' }
  /** Switch the SOS beacon on: a distress call with our position, repeated until we are saved or lost. */
  | { kind: 'sos' }
  /** REPAIR (ENG): this DAMAGED unit goes on top of the damage control party's stack (damage.ts). */
  | { kind: 'repair'; unit: InstallationId };

/** Torpedo tubes, point defence and the hull. */
export interface ShipWeapons {
  /**
   * Each tube with its own loader: the type the loader feeds (set on WPN), the type in the tube
   * (null: empty) and the game time the load is ready.
   */
  tubes: { load: TorpedoType; loaded: TorpedoType | null; readyAt: number }[];
  /** Torpedoes in the magazine, by type (not counting those in the tubes). */
  stores: Record<TorpedoType, number>;
  /** All torpedoes aboard: the magazine and the tubes. */
  readonly magazine: number;
  /** A salvo in progress: the track and the game time of its next launch. */
  salvo: { track: number; nextAt: number } | null;
  /** Count of accepted launches by this ship, independent of the ammunition on board. */
  totalLaunches: number;
  /** Game time until which a launch publicly declares our faction to observers of this contact. */
  declarationUntil: number;
  /**
   * Our own rounds in flight, as the weapons officer follows them (the launch log and the LOCK
   * they ride): the encounter refreshes the list before the captain's orders.
   */
  rounds: readonly Torpedo[];
  /** Launches requested this tick (track number, tube or null for the first ready). The encounter validates them. */
  launches: { track: number; tube: number | null }[];
  /** Point defence: each mount's loaded seconds of fire and reload end (0: not reloading), and the reserve. */
  pds: { mounts: { ammo_s: number; reloadUntil: number }[]; reserve_s: number };
  hull: number;
  readonly destroyed: boolean;
}

/** Radar warning receiver: what other ships are doing to us right now. */
export interface Rwr {
  /** The last passive receiver sample heard a radar other than a chart beacon. */
  radarSignal: boolean;
  /** An enemy radar holds a LOCK on us. */
  lock: boolean;
  /**
   * An enemy fire-control radar has gone from LOCK to illumination: it lights us for its
   * semi-active torpedo in the terminal phase. A round is on its way.
   */
  launch: boolean;
  /** A torpedo's own radar seeker is homing on us. */
  seeker: boolean;
  /** World bearings (radians) from us to each radar holding a LOCK on us without illuminating: the receiver hears its direction. */
  lockBearings: number[];
  /** World bearings (radians) from us to each radar illuminating us for a semi-active torpedo. */
  launchBearings: number[];
  /** World bearings (radians) from us to each torpedo seeker homing on us. */
  seekerBearings: number[];
  /**
   * SOS beacons heard on the open channel: the caller's broadcast position and its class prefix and
   * pennant. A beacon is heard by ESM at any range and falls silent when its ship is lost.
   */
  distress: { id: number; pos: Vec2; label: string }[];
}

/** Electronic warfare aboard: the noise jammer, DRFM and paired chaff/flare kits. */
export interface ShipEw {
  jammer: boolean;
  /** DRFM false targets while active; the game time the DRFM is active until and reloaded at. */
  drfm: { ghosts: DrfmGhost[]; until: number; ready: number; requested: boolean; activations: number };
  chaff: number;
  /** Kits released this tick, awaiting placement in the environment. */
  pendingDrops: number;
}

export interface SpaceShip {
  id: number;
  blueprint: ShipBlueprint;
  /** Name, class, pennant, rank and side: the fleet register entry. */
  identity: ShipIdentity;
  /** The transponder answers IFF interrogation while it is on (EMCON turns it off). */
  transponder: { on: boolean };
  /** The avionics' working state: the radar, the IRST's integration and the tracker with the ship's own tracks. */
  sensors: { radar: RadarState; irst: IrstMemory; tracker: Tracker };
  ew: ShipEw;
  weapons: ShipWeapons;
  lastHit: { unit: string; section: eSection; status: eUnitStatus } | null;
  /** The damage control party's orders, the job on top (damage.ts): REPAIR pushes a unit onto it. */
  repairStack: InstallationId[];
  /** The party stacks its own jobs when it has none (AI ships); the player's waits for REPAIR. */
  autoRepair: boolean;
  rwr: Rwr;
  /** The SOS beacon transmits: our position goes out on the open channel (sector.ts, hunter.ts). */
  sosBeacon: boolean;
  /**
   * The drive's reactor went up with the ship (damage.ts, encounter.ts): at once when the drive was
   * destroyed, or at the end of the countdown after the stern failed. Nothing of the hull is left.
   */
  reactorLost: boolean;
  /** How the ship was lost, or null while it is in action (damage-system.md §3). */
  loss: eShipLoss | null;
  /** Simulation time of the first hull loss, retained before encounter effects are dispatched. */
  lossAt: number | null;
  /** The full blueprint complement stays together; hull loss and crew resolution are separate. */
  crew: { status: eCrewStatus; evacuationAt: number | null; resolvedAt: number | null };
  /** The crew's air reserve, 0–1: it drains while life support is out; at zero the ship is abandoned (damage.ts). */
  air: number;
  /** The power state last reported to the bridge's log (encounter.ts): ON, SCRAM or DOWN. */
  power: ePowerState;
  units: ShipUnits;
  /** What the ship needs to fly: route, order, autopilot and body. A forecast copies only this. */
  helm: FlightState;
  controller: Controller;
}

/** Who gives a ship its orders. Called once per tick, at the start of the encounter step. */
export interface Controller {
  orders(ship: SpaceShip, dt: number): Order[];
}

/** The player's controller: orders from the input wait here for the next tick. */
export class PlayerHelm implements Controller {
  private queue: Order[] = [];

  push(order: Order): void {
    this.queue.push(order);
  }

  orders(): Order[] {
    return this.queue.splice(0);
  }
}

export interface ShipRegistration {
  side: eSide;
  /** The digits of the pennant number. */
  hullNumber: number;
  /** Defaults to the blueprint's class name. */
  name?: string;
  blueprint?: ShipBlueprint;
}

/** Commission from one design. A prepared helm can carry an existing flight or a lab configuration. */
export function createSpaceShip(id: number, registration: ShipRegistration,
  ...setup: [controller: Controller] | [helm: FlightState, controller: Controller]): SpaceShip {
  const prepared = setup.length === 2 ? setup[0] : undefined;
  const controller = setup.length === 2 ? setup[1] : setup[0];
  const blueprint = registration.blueprint ?? prepared?.blueprint ?? KESTREL_BLUEPRINT;
  if (prepared && prepared.blueprint !== blueprint) {
    throw new Error(`Ship ${id}: the supplied helm and equipment must use the same blueprint (${prepared.blueprint.id}, ${blueprint.id})`);
  }
  const helm = prepared ?? createDefaultFlight(blueprint);
  const identity: ShipIdentity = {
    name: registration.name ?? blueprint.name,
    fleetClass: blueprint.fleetClass,
    pennant: pennantOf(blueprint.fleetClass, registration.hullNumber),
    rank: rankOf(massBudget(blueprint).wet),
    side: registration.side,
  };
  const ew: ShipEw = { jammer: false, drfm: { ghosts: [], until: 0, ready: 0, requested: false, activations: 0 },
    chaff: blueprint.ew.decoyKits, pendingDrops: 0 };
  const units = unitsFromBlueprint(blueprint);
  const weapons: ShipWeapons = {
    tubes: Array.from({ length: blueprint.tubes }, () => ({ load: TORPEDO_TYPES[0], loaded: null, readyAt: 0 })),
    stores: Object.fromEntries(TORPEDO_TYPES.map((type) => [type, 0])) as Record<TorpedoType, number>,
    salvo: null,
    get magazine() {
      return TORPEDO_TYPES.reduce((sum, type) => sum + this.stores[type], 0) + this.tubes.filter((tube) => tube.loaded).length;
    },
    launches: [], rounds: [], totalLaunches: 0, declarationUntil: 0,
    pds: {
      mounts: Array.from({ length: blueprint.pds.mounts }, () => ({ ammo_s: blueprint.pds.magazine_s, reloadUntil: 0 })),
      reserve_s: blueprint.pds.reserve_s,
    },
    get hull() { return units.hull.structure.health * WEAPON_TUNING.hull.points; },
    set hull(percent: number) { units.hull.structure.hitPoints = percent / WEAPON_TUNING.hull.points * units.hull.structure.spec.maxPoints; },
    get destroyed() { return units.hull.structure.status === eUnitStatus.Destroyed; },
  };
  const ship: SpaceShip = { id, blueprint, identity, transponder: { on: true }, sensors: { radar: createRadar(0, units.avionics.radar.spec.set, controller instanceof PlayerHelm), irst: createIrstMemory(), tracker: createTracker() }, ew,
    weapons, rwr: { radarSignal: false, lock: false, launch: false, seeker: false, lockBearings: [], launchBearings: [], seekerBearings: [], distress: [] },
    sosBeacon: false, reactorLost: false, loss: null, lossAt: null, air: 1, power: ePowerState.On,
    crew: { status: eCrewStatus.Aboard, evacuationAt: null, resolvedAt: null },
    units, helm, controller, lastHit: null, repairStack: [], autoRepair: !(controller instanceof PlayerHelm) };
  stockTorpedoes(ship, blueprint.loadout);
  return ship;
}

/**
 * Stock the torpedoes (sailing, scenario stores): every loader is set to the first type that has
 * any, the tubes are loaded and ready first, the rest go to the magazine.
 */
export function stockTorpedoes(ship: SpaceShip, counts: Partial<Record<TorpedoType, number>>): void {
  const w = ship.weapons;
  for (const type of TORPEDO_TYPES) w.stores[type] = counts[type] ?? 0;
  // The tubes take the types aboard in turn: tube 1 FAST, tube 2 ARM, and so on, so a ship sails
  // with one round of each kind ready; each tube's loader keeps its type.
  const aboard = TORPEDO_TYPES.filter((type) => w.stores[type] > 0);
  for (const [index, tube] of w.tubes.entries()) {
    const type = aboard.length > 0 ? aboard[index % aboard.length] : TORPEDO_TYPES[0];
    tube.load = type;
    const loaded = w.stores[type] > 0 ? type : null;
    if (loaded) w.stores[loaded]--;
    tube.loaded = loaded;
    tube.readyAt = 0;
  }
}

/**
 * The reply to an interrogation from a ship of side `by`: a navy's secure IFF answers its own
 * side only (whatever the open transponder); an open transponder (XPDR) broadcasts the identity
 * to anyone. An enemy warship running dark never answers.
 */
export function interrogate(ship: SpaceShip, by?: eSide): IffReply | null {
  if (ship.weapons.destroyed) return null;
  if (ship.transponder.on || (by !== undefined && by === ship.identity.side)) return iffReply(ship.identity);
  return null;
}

/** Dry mass of every installed unit plus the propellant aboard, t. */
export function shipMass(ship: SpaceShip): number {
  let mass = ship.helm.s.propellant;
  for (const unit of allUnits(ship.units)) mass += unit.installedMass();
  return mass;
}

export function applyOrder(ship: SpaceShip, order: Order, time = ship.helm.timeTicks / TICKS_PER_SECOND): void {
  const helm = ship.helm;
  if (ship.weapons.destroyed) return;
  const nav = ship.units.flight.computer.effectiveness();
  if (nav < 1 && (order.kind === 'goTo' || order.kind === 'addPoint' || order.kind === 'toggleCourse')) return;
  if (nav === 0 && order.kind === 'stop') return;
  if (order.kind === 'goTo') goToPoint(helm, order.point);
  else if (order.kind === 'addPoint') addRoutePoint(helm, order.point);
  else if (order.kind === 'stop') orderStop(helm);
  else if (order.kind === 'coast') orderCoast(helm);
  else if (order.kind === 'toggleCourse') toggleKeepCourse(helm);
  else if (order.kind === 'radar') {
    const on = order.on && radarEffectiveness(ship) > 0;
    if (ship.sensors.radar.on && !on) {
      for (const track of ship.sensors.tracker.tracks) track.iff = undefined;
    }
    ship.sensors.radar.on = on;
  } else if (order.kind === 'fireControl') {
    ship.sensors.radar.fireControlOn = order.on && fireControlEffectiveness(ship) > 0;
    if (!ship.sensors.radar.fireControlOn) setRadarLock(ship.sensors.radar, null);
  } else if (order.kind === 'channel') ship.sensors.radar.channel = order.channel;
  else if (order.kind === 'mti') ship.sensors.radar.mti = order.on;
  else if (order.kind === 'radarRange') setRadarRange(ship.sensors.radar, order.km);
  // The transponder needs the power plant; the SOS beacon keeps it answering on its own battery.
  else if (order.kind === 'transponder') ship.transponder.on = order.on && (powerAvailable(ship.units) || ship.sosBeacon);
  else if (order.kind === 'jammer') ship.ew.jammer = order.on && ewEffectiveness(ship) > 0 && ewSuite(ship).jammer.power_kW > 0;
  else if (order.kind === 'drfm') ship.ew.drfm.requested = ewEffectiveness(ship) > 0 && ewSuite(ship).drfmGhosts > 0;
  else if (order.kind === 'chaff' && ship.ew.chaff > 0 && ewEffectiveness(ship) > 0) {
    ship.ew.chaff--;
    ship.ew.pendingDrops++;
  } else if (order.kind === 'lock') {
    const radar = ship.sensors.radar;
    const valid = radar.fireControlOn && fireControlTrack(ship, order.track, time);
    setRadarLock(radar, valid ? order.track : null);
  } else if (order.kind === 'tubeLoad') {
    // A tube's loader changes type: a torpedo of another type in that tube goes back to the
    // magazine and the tube reloads with the new type.
    const w = ship.weapons;
    const tube = w.tubes[order.tube];
    if (!tube) return;
    tube.load = order.type;
    if (tube.loaded !== null && tube.loaded !== order.type) {
      w.stores[tube.loaded]++;
      tube.loaded = null;
    }
  } else if (order.kind === 'launch') {
    const track = launchTrack(ship, order.track) ?? emitterTrack(ship, order.track);
    if (track) ship.weapons.launches.push({ track: track.number, tube: order.tube ?? null });
  } else if (order.kind === 'sos') {
    ship.sosBeacon = !ship.weapons.destroyed;
  } else if (order.kind === 'repair') {
    const unit = unitById(ship.units, order.unit);
    if (unit) orderRepair(ship, unit);
  } else if (order.kind === 'clearMemory') {
    // A contact no sensor holds is a remembered position coasting with no plot (DR, DATUM).
    const tracker = ship.sensors.tracker;
    // ...and every KIA: a wreck seen to blow, nothing to fight.
    const forget = (track: Track) => (track.pos !== null && track.status === eTrackStatus.Coasting) || track.assessment === eAssessment.Kia;
    tracker.retainTracks((track) => {
      if (!forget(track)) return true;
      if (ship.sensors.radar.lock === track.number) setRadarLock(ship.sensors.radar, null);
      if (ship.weapons.salvo?.track === track.number) ship.weapons.salvo = null;
      return false;
    });
  } else if (order.kind === 'salvo') {
    const track = order.track === null ? undefined : launchTrack(ship, order.track) ?? emitterTrack(ship, order.track);
    ship.weapons.salvo = track ? { track: track.number, nextAt: 0 } : null;
  }
}

/**
 * A track a torpedo can be fired at: a ranged track a sensor holds now. A coasting (dead-reckoned)
 * contact gives the torpedo nothing to follow. Weapons are free: whom to fire on is the
 * captain's call (the AI keeps to hostiles; the sector fines the player for civilians).
 */
export function launchTrack(ship: SpaceShip, number: number) {
  const track = rangedTrack(ship, number);
  return track?.status === eTrackStatus.Confirmed ? track : undefined;
}

/**
 * A track a torpedo can be sent at: one with a range, or a bearing-only contact we hear
 * transmitting (ESM) or see burning (IR): the torpedo flies down the bearing on its own seeker.
 */
export function emitterTrack(ship: SpaceShip, number: number) {
  const track = ship.sensors.tracker.byNumber.get(number);
  return track?.status === eTrackStatus.Confirmed && (track.pos !== null || track.sources.includes(eTrackSource.Esm) || track.sources.includes(eTrackSource.Infrared))
    ? track : undefined;
}

export function rangedTrack(ship: SpaceShip, number: number | null) {
  if (number === null) return undefined;
  const track = ship.sensors.tracker.byNumber.get(number);
  return track && track.pos !== null && (track.status === eTrackStatus.Confirmed || track.status === eTrackStatus.Coasting) ? track : undefined;
}

/** The radar works as well as both its own unit and the shared sensor electronics. */
export function radarEffectiveness(ship: SpaceShip): number {
  if (ship.weapons.destroyed) return 0;
  return ship.units.avionics.radar.effectiveness();
}

/** One sensor-suite unit (CMS, ESM, IRST, PCL): 0 on a destroyed ship. */
export function sensorEffectiveness(ship: SpaceShip, key: eSensorUnitKey): number {
  return ship.weapons.destroyed ? 0 : ship.units.avionics[key].effectiveness();
}

/** ESM condition/power times its fitted threshold gain; shared by reception and amplitude evidence. */
export function esmReceiveScale(ship: SpaceShip): number {
  return ship.weapons.destroyed ? 0 : ship.units.avionics.esm.effectiveness()
    * esmReceiverGain(ship.units.avionics.esm.spec.set.sensitivity_dBm!);
}

/**
 * The fire-control radar works as well as its own unit and the CMS that hands it the track (0 if
 * fitted with none).
 */
export function fireControlEffectiveness(ship: SpaceShip): number {
  const unit = ship.units.avionics.fireControl;
  if (ship.weapons.destroyed || unit.spec.range_km <= 0) return 0;
  return Math.min(ship.units.avionics.cms.effectiveness(), unit.effectiveness());
}

/** A ranged track the FC can hold at `time`: use its biased prediction, never display smoothing. */
export function fireControlTrack(ship: SpaceShip, number: number | null, time = ship.helm.timeTicks / TICKS_PER_SECOND) {
  const track = rangedTrack(ship, number);
  if (!track || fireControlEffectiveness(ship) <= 0) return undefined;
  const own = ship.helm.s.pos;
  const position = trackPosition(track, time)!;
  return Math.hypot(position.x - own.x, position.y - own.y) <= ship.units.avionics.fireControl.spec.range_km ? track : undefined;
}

/**
 * A track our LOCK lights: fire control on, the LOCK on it and within reach. A semi-active round
 * (FAST) is launched only at such a track and rides the LOCK's echo from the tube (sensor-model §6).
 */
export function lockedTrack(ship: SpaceShip, number: number, time = ship.helm.timeTicks / TICKS_PER_SECOND) {
  const radar = ship.sensors.radar;
  return radar.fireControlOn && radar.lock === number ? fireControlTrack(ship, number, time) : undefined;
}

/** Commanded RF mode. Whether its beam actually reaches a target is separate physical evidence. */
export function fireControlMode(ship: SpaceShip, rounds: readonly Torpedo[] = ship.weapons.rounds, time = ship.helm.timeTicks / TICKS_PER_SECOND): eFireControlMode {
  const radar = ship.sensors.radar;
  if (!radar.fireControlOn || fireControlEffectiveness(ship) <= 0) return eFireControlMode.Off;
  if (!fireControlTrack(ship, radar.lock, time)) return eFireControlMode.Standby;
  return rounds.some(round => round.ownerId === ship.id && round.trackNumber === radar.lock && requiresIllumination(round))
    ? eFireControlMode.Illuminate : eFireControlMode.Track;
}

/** Point defence ammunition aboard, s of fire: loaded in the mounts plus the reserve. */
export function pdsAmmo(ship: SpaceShip): number {
  return ship.weapons.pds.mounts.reduce((sum, mount) => sum + mount.ammo_s, 0) + ship.weapons.pds.reserve_s;
}

/** Stock point defence with `seconds` of fire (scenario stores, restock): mounts first, then the reserve. */
export function stockPds(ship: SpaceShip, seconds: number): void {
  const set = ship.blueprint.pds;
  let left = Math.max(0, seconds);
  for (const mount of ship.weapons.pds.mounts) {
    mount.ammo_s = Math.min(set.magazine_s, left);
    mount.reloadUntil = 0;
    left -= mount.ammo_s;
  }
  ship.weapons.pds.reserve_s = left;
}

/** The EW suite is a unit of its own: jammer, DRFM and decoys work as well as it does. */
export function ewEffectiveness(ship: SpaceShip): number {
  return ship.weapons.destroyed ? 0 : ship.units.avionics.ew.effectiveness();
}

/** The installed EW suite's blueprint. */
export function ewSuite(ship: SpaceShip): EwBlueprint {
  return ship.units.avionics.ew.spec.set;
}
