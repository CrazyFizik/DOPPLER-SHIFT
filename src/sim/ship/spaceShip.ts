import type { ContactRecord } from '../sensors/picture/ContactRecord';
import { ContactQueries } from '../sensors/picture/ContactQueries';
// SpaceShip: the hull, its installed units and the controller that gives it orders. Player and AI
// ships are the same type; only the controller differs. The
// FlightState holds what the ship needs to fly: route, order, autopilot and body. A forecast copies
// only the FlightState, never the other units or any random stream.
import { KESTREL_BLUEPRINT, massBudget, type ShipBlueprint } from '../blueprints';
import { allUnits, powerAvailable, unitsFromBlueprint, type ShipUnits } from './units';
import type { Vec2 } from '../vec';
import { TICKS_PER_SECOND } from '../clock';
import { addRoutePoint, createDefaultFlight, orderCoast, orderRendezvous, orderStation, goToPoint, orderStop, toggleKeepCourse, type FlightState } from './flightState';
import { orderSpeedLimit } from '../flight/speedLimit';
import { iffReply, pennantOf, rankOf, type IffReply, type ShipIdentity } from './registry';
import type { RadarState } from '../sensors/radar';
import { RadarControls } from '../sensors/units/RadarControls';
import type { Rwr } from '../sensors/units/EsmReceiver';
import { esmReceiverGain } from '../sensors/radarEquation';
import type { EwBlueprint } from '../sensors/ewBlueprints';
import type { DrfmGhost } from '../sensors/signature';
import type { IContactPicture } from '../sensors/picture/IContactPicture';
import type { IrstMemory } from '../sensors/passive';
import { TORPEDO_TYPES, type TorpedoType } from '../weapons/torpedoBlueprints';
import { BandPlan } from '../comms/BandPlan';
import { DistressBeacon } from '../comms/DistressBeacon';
import { Transponder } from '../comms/Transponder';
import { WEAPON_TUNING } from '../weapons/tuning';
import { requiresIllumination, type Torpedo } from '../weapons/torpedo';
import { eCrewStatus, ePowerState, eRepairDifficulty, type eShipLoss, eSide } from './enums';
import type { UnitChange } from './subsystem';
import { eFireControlMode, eTrackStatus, eAssessment, type eSensorUnitKey } from '../sensors/enums';
import { LaunchChannel } from '../weapons/LaunchChannel';

/** What a controller can tell a ship. Player clicks and AI decisions are the same orders. */
export type Order =
  /** `viewRadius_km`: the inscribed radius of the plot the order came from (speedLimit.ts). */
  | { kind: 'goTo'; point: Vec2; viewRadius_km?: number }
  | { kind: 'rendezvous'; point: Vec2; velocity: Vec2 }
  | { kind: 'station'; leader: number; point: Vec2; velocity: Vec2; speed: number; interval: number; followAcceleration?: boolean }
  | { kind: 'addPoint'; point: Vec2; viewRadius_km?: number }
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
  | { kind: 'launch'; track: number; reference?: number; tube?: number }
  /** The bridge supplies its enabled keys. Without a display use readiness at acceptance. Null cancels. */
  | { kind: 'salvo'; track: number | null; reference?: number; ready?: readonly boolean[] }
  /** A tube's loader feeds this type from now on; a tube holding another type unloads and reloads. */
  | { kind: 'tubeLoad'; tube: number; type: TorpedoType }
  /** CLEAR: forget every contact no sensor holds (DR and DATUM). */
  | { kind: 'clearMemory' }
  /** Switch the SOS beacon on: a distress call with our position, repeated until we are saved or lost. */
  | { kind: 'sos' };

/** Torpedo tubes, point defence and the hull. */
export interface ShipWeapons {
  /**
   * Each tube with its own loader: the type the loader feeds (set on WPN), the type in the tube
   * (null: empty) and the game time the load is ready.
   */
  tubes: { load: TorpedoType; loaded: TorpedoType | null; readyAt: number }[];
  /** Torpedoes in the magazine, by type (not counting those in the tubes). */
  stores: Record<TorpedoType, number>;
  /** Families provisioned by the hull or scenario. Keep the entry visible when its count reaches zero. */
  families: readonly TorpedoType[];
  /** All torpedoes aboard: the magazine and the tubes. */
  readonly magazine: number;
  /** Outstanding indices can only leave this group. A later reload needs a new order. */
  salvo: { track: number; reference: number; nextAt: number; pending: readonly number[] } | null;
  /** Count of accepted launches by this ship, independent of the ammunition on board. */
  totalLaunches: number;
  /** Time of the last round away. A rejected command spends no salvo interval. */
  lastLaunch_s: number;
  /**
   * Our own rounds in flight, as the weapons officer follows them (the launch log and the LOCK
   * they ride): the encounter refreshes the list before the captain's orders.
   */
  rounds: readonly Torpedo[];
  /** Launches requested this tick (track number, tube or null for the first ready). The encounter validates them. */
  launches: { track: number; reference: number; tube: number | null }[];
  /** Point defence: each mount's loaded seconds of fire and reload end (0: not reloading), and the reserve. */
  pds: { mounts: { ammo_s: number; reloadUntil: number }[]; reserve_s: number };
  hull: number;
  readonly destroyed: boolean;
}

export type { Rwr } from '../sensors/units/EsmReceiver';

/** Electronic warfare aboard: the noise jammer, DRFM and paired chaff/flare kits. */
export interface ShipEw {
  jammer: boolean;
  /** DRFM false targets while active; the game time the DRFM is active until and reloaded at. */
  drfm: { ghosts: DrfmGhost[]; duration_s: number; until: number; ready: number; requested: boolean; activations: number };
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
  /** The open transponder: its reply carries our position, velocity and identity in the clear. */
  readonly transponder: Transponder;
  /**
   * The avionics' working state: the radar, the IRST's integration and the tracker with the ship's
   * own tracks. Migration seam: views onto the state the sensor units own.
   */
  readonly sensors: { readonly radar: RadarState; readonly irst: IrstMemory; readonly contacts: IContactPicture };
  ew: ShipEw;
  weapons: ShipWeapons;
  lastHit: UnitChange | null;
  readonly repairDifficulty: eRepairDifficulty;
  /** The ESM receiver's radar warning receiver (a migration seam onto the unit's state). */
  readonly rwr: Rwr;
  /** The SOS beacon: while on, our position goes out on the open distress channel (sector.ts, hunter.ts). */
  readonly beacon: DistressBeacon;
  /**
   * The drive's reactor went up with the ship (damage.ts, encounter.ts): at once when the drive was
   * destroyed, or at the end of the countdown after the stern failed. Nothing of the hull is left.
   */
  reactorLost: boolean;
  /** How the ship was lost, or null while it is in action. */
  loss: eShipLoss | null;
  /** Simulation time of the first hull loss, retained before encounter effects are dispatched. */
  lossAt: number | null;
  /** The full blueprint complement stays together; hull loss and crew resolution are separate. */
  crew: { status: eCrewStatus; evacuationAt: number | null; resolvedAt: number | null };
  /** Independent sealed-air reserve. External loss is measured in full-reserve equivalents. */
  air: number;
  airLossRate: number;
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

/** A standing order the helm renews by itself (PURSUE), until it ends or a new course replaces it. */
export interface HelmAssist {
  readonly Ended: boolean;
  Orders(ship: SpaceShip): Order[];
}

/** Orders that set a new course: each replaces a standing order. */
const COURSE_ORDERS: ReadonlySet<Order['kind']> = new Set(['goTo', 'rendezvous', 'addPoint', 'stop', 'coast']);

/** The player's controller: orders from the input wait here for the next tick. */
export class PlayerHelm implements Controller {
  private queue: Order[] = [];
  private _assist: HelmAssist | null = null;

  get assist(): HelmAssist | null { return this._assist; }

  /** Supersede earlier navigation commands even when they have not reached the next tick yet. */
  set assist(value: HelmAssist | null) {
    if (value) this.queue = this.queue.filter(order => !COURSE_ORDERS.has(order.kind));
    this._assist = value;
  }

  push(order: Order): void {
    if (COURSE_ORDERS.has(order.kind)) this.assist = null;
    this.queue.push(order);
  }

  orders(ship?: SpaceShip): Order[] {
    const orders = this.queue.splice(0);
    if (this.assist && ship) orders.push(...this.assist.Orders(ship));
    if (this.assist?.Ended) this.assist = null;
    return orders;
  }
}

export interface ShipRegistration {
  side: eSide;
  /** The digits of the pennant number. */
  hullNumber: number;
  /** Defaults to the blueprint's class name. */
  name?: string;
  blueprint?: ShipBlueprint;
  repairDifficulty?: eRepairDifficulty;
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
    shipType: blueprint.shipType,
    pennant: pennantOf(blueprint.shipType, registration.hullNumber),
    rank: rankOf(massBudget(blueprint).wet),
    side: registration.side,
  };
  const ew: ShipEw = { jammer: false, drfm: { ghosts: [], duration_s: 0, until: 0, ready: 0, requested: false, activations: 0 },
    chaff: blueprint.ew.decoyKits, pendingDrops: 0 };
  const units = unitsFromBlueprint(blueprint);
  const weapons: ShipWeapons = {
    tubes: Array.from({ length: blueprint.tubes }, () => ({ load: TORPEDO_TYPES[0], loaded: null, readyAt: 0 })),
    stores: Object.fromEntries(TORPEDO_TYPES.map((type) => [type, 0])) as Record<TorpedoType, number>,
    families: [],
    salvo: null,
    get magazine() {
      return TORPEDO_TYPES.reduce((sum, type) => sum + this.stores[type], 0) + this.tubes.filter((tube) => tube.loaded).length;
    },
    launches: [], rounds: [], totalLaunches: 0, lastLaunch_s: -Infinity,
    pds: {
      mounts: Array.from({ length: blueprint.pds.mounts }, () => ({ ammo_s: blueprint.pds.magazine_s, reloadUntil: 0 })),
      reserve_s: blueprint.pds.reserve_s,
    },
    get hull() { return units.hull.structure.integrityFraction * WEAPON_TUNING.hull.points; },
    set hull(percent: number) { units.hull.structure.SetIntegrityFraction(percent / WEAPON_TUNING.hull.points); },
    get destroyed() { return units.hull.structure.destroyed; },
  };
  const manual = controller instanceof PlayerHelm;
  units.avionics.radar.SetDisplay(manual);
  units.avionics.radar.SetMti(!manual);
  units.avionics.comms.Tune(BandPlan.NetOf(registration.side));
  // The sensor units own their state; these views keep the record fields the consumers read.
  const sensors = {
    radar: new RadarControls(units.avionics),
    get irst(): IrstMemory { return units.avionics.irst.Memory; },
    get contacts(): IContactPicture { return units.avionics.cms.Picture; },
  };
  const ship: SpaceShip = { id, blueprint, identity, transponder: new Transponder(), sensors, ew,
    weapons, get rwr() { return units.avionics.esm.Rwr; },
    beacon: new DistressBeacon(), reactorLost: false, loss: null, lossAt: null, air: 1, power: ePowerState.On,
    crew: { status: eCrewStatus.Aboard, evacuationAt: null, resolvedAt: null },
    units, helm, controller, lastHit: null, airLossRate: 0,
    repairDifficulty: registration.repairDifficulty ?? eRepairDifficulty.Normal };
  stockTorpedoes(ship, blueprint.loadout);
  return ship;
}

/**
 * Load one of each available family in catalogue order, then repeat. The rest stays in stores.
 */
export function stockTorpedoes(ship: SpaceShip, counts: Partial<Record<TorpedoType, number>>): void {
  const w = ship.weapons;
  for (const type of TORPEDO_TYPES) w.stores[type] = counts[type] ?? 0;
  w.families = TORPEDO_TYPES.filter(type => (ship.blueprint.loadout[type] ?? 0) > 0 || w.stores[type] > 0);
  const aboard = TORPEDO_TYPES.filter((type) => w.stores[type] > 0);
  for (const tube of w.tubes) {
    const next = aboard.shift();
    tube.load = next ?? w.families[0] ?? TORPEDO_TYPES[0];
    tube.loaded = next ?? null;
    if (next !== undefined && --w.stores[next] > 0) aboard.push(next);
    tube.readyAt = 0;
  }
}

/**
 * The reply to an interrogation by `challenger`: an open transponder (XPDR) broadcasts the identity
 * to anyone; dark, a ship answers only its own navy's secure IFF, which needs both comms
 * terminals and a link budget that closes both ways. An enemy warship running dark never answers.
 */
export function interrogate(ship: SpaceShip, challenger?: SpaceShip): IffReply | null {
  if (ship.weapons.destroyed) return null;
  if (ship.transponder.On) return { ...iffReply(ship.identity), shipClass: ship.blueprint.name };
  if (challenger !== undefined && answersSecurely(ship, challenger)) return iffReply(ship.identity);
  return null;
}

/** Whether `ship` answers `challenger`'s secure IFF: the same navy, both terminals working and within each other's reach. */
export function answersSecurely(ship: SpaceShip, challenger: SpaceShip): boolean {
  if (ship.identity.side === eSide.Neutral || challenger.identity.side !== ship.identity.side) return false;
  const distance_km = Math.hypot(ship.helm.s.pos.x - challenger.helm.s.pos.x, ship.helm.s.pos.y - challenger.helm.s.pos.y);
  const own = ship.units.avionics.comms;
  const asking = challenger.units.avionics.comms;
  return asking.Reaches(own, distance_km) && own.Reaches(asking, distance_km);
}

/** Dry mass of every installed unit plus the propellant aboard, t. */
export function shipMass(ship: SpaceShip): number {
  let mass = ship.helm.s.propellant;
  for (const unit of allUnits(ship.units)) mass += unit.installedMass();
  return mass;
}

/**
 * `speedCeiling`: the level's limit (km/s) for every route order, the extra speed that would carry
 * a ship out of the Solar System from the primary's orbit.
 */
export function applyOrder(ship: SpaceShip, order: Order, time = ship.helm.timeTicks / TICKS_PER_SECOND, speedCeiling = Infinity): void {
  const helm = ship.helm;
  if (ship.weapons.destroyed) return;
  const nav = ship.units.flight.computer.effectiveness();
  if (nav < 1 && (order.kind === 'station' || order.kind === 'rendezvous' || order.kind === 'goTo' || order.kind === 'addPoint' || order.kind === 'toggleCourse')) return;
  if (nav === 0 && order.kind === 'stop') return;
  if (order.kind === 'goTo' || order.kind === 'addPoint') {
    const limit = orderSpeedLimit(helm.flight.view(helm.s).accel, order.viewRadius_km, speedCeiling);
    if (order.kind === 'goTo') goToPoint(helm, order.point, limit);
    else addRoutePoint(helm, order.point, limit);
  }
  else if (order.kind === 'rendezvous') orderRendezvous(helm, order.point, order.velocity);
  else if (order.kind === 'station') orderStation(helm, order.leader, order.point, order.velocity, order.speed, order.interval, order.followAcceleration);
  else if (order.kind === 'stop') orderStop(helm);
  else if (order.kind === 'coast') orderCoast(helm);
  else if (order.kind === 'toggleCourse') toggleKeepCourse(helm);
  else if (order.kind === 'radar') {
    const on = order.on && radarEffectiveness(ship) > 0;
    if (ship.sensors.radar.on && !on) {
      for (const track of ship.sensors.contacts.Records) track.iff = undefined;
    }
    ship.units.avionics.radar.SetOn(on);
  } else if (order.kind === 'fireControl') {
    const fireControl = ship.units.avionics.fireControl;
    fireControl.Arm(order.on && fireControlEffectiveness(ship) > 0);
  } else if (order.kind === 'channel') ship.units.avionics.radar.SetChannel(order.channel);
  else if (order.kind === 'mti') ship.units.avionics.radar.SetMti(order.on);
  else if (order.kind === 'radarRange') ship.units.avionics.radar.SetRange(order.km);
  // The transponder needs the power plant; the SOS beacon keeps it answering on its own battery.
  else if (order.kind === 'transponder') ship.transponder.Switch(order.on && (powerAvailable(ship.units) || ship.beacon.On));
  else if (order.kind === 'jammer') ship.ew.jammer = order.on && ewEffectiveness(ship) > 0 && ewSuite(ship).jammer.power_kW > 0;
  else if (order.kind === 'drfm') ship.ew.drfm.requested = ewEffectiveness(ship) > 0 && ewSuite(ship).drfmGhosts > 0;
  else if (order.kind === 'chaff' && ship.ew.chaff > 0 && ewEffectiveness(ship) > 0) {
    ship.ew.chaff--;
    ship.ew.pendingDrops++;
  } else if (order.kind === 'lock') {
    const valid = ship.sensors.radar.fireControlOn && fireControlTrack(ship, order.track, time);
    ship.units.avionics.fireControl.Lock(valid ? order.track : null);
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
    const track = requestedContact(ship, order.track, order.reference);
    if (track) ship.weapons.launches.push({ track: track.number, reference: order.reference ?? track.reference, tube: order.tube ?? null });
  } else if (order.kind === 'sos') {
    ship.beacon.Switch(!ship.weapons.destroyed);
  } else if (order.kind === 'clearMemory') {
    // A contact no sensor holds is a remembered position coasting with no plot (DR, DATUM).
    const contacts = ship.sensors.contacts;
    // ...and every KIA: a wreck seen to blow, nothing to fight.
    const forget = (track: ContactRecord) => (track.pos !== null && track.status === eTrackStatus.Coasting) || track.assessment === eAssessment.Kia;
    contacts.ClearStale((track) => {
      if (!forget(track)) return true;
      const control = ship.units.avionics.fireControl;
      if (control.LockedTrack === track.number) control.Lock(null);
      if (ship.weapons.salvo?.track === track.number) ship.weapons.salvo = null;
      return false;
    });
  } else if (order.kind === 'salvo') {
    const track = order.track === null ? undefined : requestedContact(ship, order.track, order.reference);
    const pending = ship.weapons.tubes.flatMap((tube, i) =>
      (!order.ready || order.ready[i]) && tube.loaded !== null && tube.readyAt <= time ? [i] : []);
    ship.weapons.salvo = track && pending.length
      ? { track: track.number, reference: order.reference ?? track.reference, nextAt: 0, pending } : null;
  }
}

/**
 * A track a torpedo can be fired at: a ranged track a sensor holds now. A coasting (dead-reckoned)
 * contact gives the torpedo nothing to follow. Weapons are free: whom to fire on is the
 * captain's call (the AI keeps to hostiles; the sector fines the player for civilians).
 */
export function launchTrack(ship: SpaceShip, number: number) {
  const track = rangedTrack(ship, number);
  return track && LaunchChannel.Confirmed(track) ? track : undefined;
}

/** A borrowed number alone cannot keep an order alive after the selected group splits. */
export function requestedContact(ship: SpaceShip, number: number, reference?: number) {
  const picture = ship.sensors.contacts;
  const track = picture.RecordByNumber(number);
  if (!track || !LaunchChannel.Confirmed(track)) return undefined;
  if (reference !== undefined && ContactQueries.DisplayedReference(reference, picture.BearingOwners) !== track.reference) return undefined;
  return track;
}

export function rangedTrack(ship: SpaceShip, number: number | null) {
  if (number === null) return undefined;
  const track = ship.sensors.contacts.RecordByNumber(number);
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
  const position = ContactQueries.Position(track, time)!;
  return Math.hypot(position.x - own.x, position.y - own.y) <= ship.units.avionics.fireControl.spec.range_km ? track : undefined;
}

/**
 * A track our LOCK lights: fire control on, the LOCK on it and within reach. A semi-active round
 * (SARH) is launched only at such a track and rides the LOCK's echo from the tube.
 */
export function lockedTrack(ship: SpaceShip, number: number, time = ship.helm.timeTicks / TICKS_PER_SECOND) {
  const radar = ship.sensors.radar;
  return radar.fireControlOn && radar.lock === number && ship.units.avionics.fireControl.HasSolution
    ? fireControlTrack(ship, number, time) : undefined;
}

/** Commanded RF mode. Whether its beam actually reaches a target is separate physical evidence. */
export function fireControlMode(ship: SpaceShip, rounds: readonly Torpedo[] = ship.weapons.rounds, time = ship.helm.timeTicks / TICKS_PER_SECOND): eFireControlMode {
  const radar = ship.sensors.radar;
  if (!radar.fireControlOn || fireControlEffectiveness(ship) <= 0) return eFireControlMode.Off;
  if (!fireControlTrack(ship, radar.lock, time)) return eFireControlMode.Standby;
  return ship.units.avionics.fireControl.HasSolution && rounds.some(round => round.ownerId === ship.id
    && round.trackNumber === radar.lock && requiresIllumination(round))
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
