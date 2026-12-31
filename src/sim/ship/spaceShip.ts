import type { FireOrder } from '../weapons/control/WeaponControlSystem';
import { KESTREL_BLUEPRINT, type ShipBlueprint } from '../blueprints';
import { allUnits, type ReceiverSelection } from './units';
import type { Vec2 } from '../vec';
import { TICKS_PER_SECOND } from '../clock';
import { createDefaultFlight, type FlightState } from './flightState';
import { iffReply, type IffReply } from './registry';
import type { IDrfmGhost } from '../sensors/signals/Signature';
import type { TorpedoType } from '../weapons/catalog/TorpedoBlueprint';
import { type eRepairDifficulty, eSide } from './enums';
import { SpaceShip } from './core/SpaceShip';

export { SpaceShip };
export * from './shipChannels';

/** What a controller can tell a ship. Player clicks and AI decisions are the same orders. */
export type Order =
  /** `viewRadius_km`: the inscribed radius of the plot the order came from (speedLimit.ts). */
  | { kind: 'goTo'; point: Vec2; viewRadius_km?: number }
  | { kind: 'rendezvous'; point: Vec2; velocity: Vec2 }
  /** Course and speed: change to this velocity, km/s, and keep it. */
  | { kind: 'course'; velocity: Vec2 }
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
  | { kind: 'lock'; track: number | null; reference?: number }
  | FireOrder
  /** A tube's loader feeds this type from now on; a tube holding another type unloads and reloads. */
  | { kind: 'tubeLoad'; tube: number; type: TorpedoType }
  /** CLEAR: forget every contact no sensor holds (DR and DATUM). */
  | { kind: 'clearMemory' }
  /** Switch the SOS beacon on: a distress call with our position, repeated until we are saved or lost. */
  | { kind: 'sos' };

/** Electronic warfare aboard: the noise jammer and DRFM. */
export interface ShipEw {
  jammer: boolean;
  /** DRFM false targets while active; the game time the DRFM is active until and reloaded at. */
  drfm: { ghosts: IDrfmGhost[]; duration_s: number; until: number; ready: number; requested: boolean; activations: number };
}

/** Who gives a ship its orders. Called once per tick, at the start of the encounter step. */
export interface Controller {
  Clone?(): Controller;
  orders(ship: SpaceShip, dt: number): Order[];
}

/** A standing order the helm renews by itself (PURSUE), until it ends or a new course replaces it. */
export interface HelmAssist {
  Clone?(): HelmAssist;
  readonly Ended: boolean;
  Orders(ship: SpaceShip): Order[];
}

/** Orders that set a new course: each replaces a standing order. */
const COURSE_ORDERS: ReadonlySet<Order['kind']> = new Set(['goTo', 'rendezvous', 'addPoint', 'course', 'stop', 'coast']);

/** The player's controller: orders from the input wait here for the next tick. */
export class PlayerHelm implements Controller {
  private queue: Order[] = [];
  private _assist: HelmAssist | null = null;

  Clone(): PlayerHelm {
    if (this._assist && !this._assist.Clone) throw new Error('Provide a branch controller for an external assist');
    const copy = new PlayerHelm();
    copy.queue = structuredClone(this.queue);
    copy._assist = this._assist?.Clone?.() ?? null;
    return copy;
  }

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
  receivers?: ReceiverSelection;
}

/** Commission from one design. A prepared helm can carry an existing flight or a lab configuration. */
export function createSpaceShip(id: number, registration: ShipRegistration,
  ...setup: [controller: Controller] | [helm: FlightState, controller: Controller]): SpaceShip {
  const prepared = setup.length === 2 ? setup[0] : undefined;
  const controller = setup.length === 2 ? setup[1] : setup[0];
  const blueprint = registration.blueprint ?? prepared?.blueprint ?? KESTREL_BLUEPRINT;
  const helm = prepared ?? createDefaultFlight(blueprint);
  return new SpaceShip(id, registration, helm, controller, controller instanceof PlayerHelm);
}

/**
 * The reply to an interrogation by `challenger`: an open transponder (XPDR) broadcasts the identity
 * to anyone; dark, a ship answers only its own navy's secure IFF, which needs both comms
 * terminals and a link budget that closes both ways. An enemy warship running dark never answers.
 */
export function interrogate(ship: SpaceShip, challenger?: SpaceShip): IffReply | null {
  if (ship.Destroyed) return null;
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
 * `cruise_km`: the cruise distance that bounds the speed of every route order (speedLimit.ts).
 */
export function applyOrder(ship: SpaceShip, order: Order, time = ship.helm.timeTicks / TICKS_PER_SECOND, cruise_km = Infinity): void {
  ship.ApplyOrder(order, time, cruise_km);
}
