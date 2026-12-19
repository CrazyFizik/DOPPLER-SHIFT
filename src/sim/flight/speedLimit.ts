import { add, angleOf, dot, fromAngle, length, normalize, scale, sub, type Vec2 } from '../vec';
import { clampLength, roundingBound, tolerances, ZERO, type Goal } from './flightPilot';
import type { VectorCommand } from './flightModel';
import { zemProfile } from './vector/zem';

// Order speed limits. A navigation order fixes one limit for its whole route:
//   the view limit   sqrt(A R): accelerate and stop again inside the view radius R at the
//                    full-thrust acceleration A the ship had when the order was given;
//   the level limit  the extra speed that would carry a ship out of the Solar System from
//                    the primary's orbit (vis-viva, evaluated at perihelion so it holds at
//                    every point of that orbit).
// The pilot always receives the real point. The governor limits the requested velocity
// change. At the limit the ship coasts until it needs the pilot for the final manoeuvre.

/** Heliocentric escape speed minus orbital speed at perihelion, km/s (vis-viva). */
export function solarEscapeExcess(sunMu_km3s2: number, semiMajorAxis_km: number, eccentricity: number): number {
  const perihelion = semiMajorAxis_km * (1 - eccentricity);
  const escape = Math.sqrt(2 * sunMu_km3s2 / perihelion);
  const orbital = Math.sqrt(sunMu_km3s2 * (2 / perihelion - 1 / semiMajorAxis_km));
  return escape - orbital;
}

/** Escape speed from a body's surface, km/s. */
export function escapeSpeed(mu_km3s2: number, radius_km: number): number {
  return Math.sqrt(2 * mu_km3s2 / radius_km);
}

/** Fastest speed that still lets a ship accelerate from rest and stop within `radius_km`, km/s. */
export function viewSpeedLimit(accel_kms2: number, radius_km: number): number {
  return Math.sqrt(Math.max(0, accel_kms2) * Math.max(0, radius_km));
}

/** One order's limit: the view limit when the order came from a plot, never above the level's. */
export function orderSpeedLimit(accel_kms2: number, viewRadius_km: number | undefined, ceiling_kms: number): number {
  const view = viewRadius_km === undefined ? Infinity : viewSpeedLimit(accel_kms2, viewRadius_km);
  return Math.min(view, ceiling_kms);
}

/** One step of a speed-limited leg. A coast can also prepare the next burn. */
export interface CruiseLeg {
  index: number;
  limit: number;
  active: boolean;
  /** A late turn missed the point. Capture the outbound line without going back. */
  rejoining?: boolean;
  /** Whole ticks to the scheduled waypoint and in its exit burn. */
  turn?: { left: number; burn: number };
  command?: VectorCommand & { heading?: number; targetHeading?: number; dampRotation: boolean };
}

export interface CruiseShip {
  pos: Vec2;
  vel: Vec2;
  /** Main-drive full-thrust acceleration now, km/s². */
  accel: number;
  /** Seconds the nose needs to point along a direction before a burn. */
  alignment(direction: Vec2): number;
  /** Seconds of a half-turn from rest to rest: one flip of the main engine. */
  halfTurn: number;
  dt: number;
  scheduled: boolean;
}

function pointVelocity(goal: Goal): Vec2 {
  return goal.vel ?? { x: 0, y: 0 };
}

/** The arrival velocity relative to the point, scaled down to the limit. */
export function limitArrival(goal: Goal, limit: number): Goal {
  if (!goal.arrive || !Number.isFinite(limit) || !(limit > 0)) return goal;
  const relative = sub(goal.arrive, pointVelocity(goal));
  const speed = length(relative);
  if (speed <= limit) return goal;
  return { ...goal, arrive: add(pointVelocity(goal), scale(relative, limit / speed)) };
}

/** Distance the ship covers while it turns and changes its velocity from `from` to `to` along `dir`. */
function changeDistance(ship: CruiseShip, from: Vec2, to: Vec2, dir: Vec2): number {
  const change = sub(to, from);
  const dv = length(change);
  const along = Math.max(0, dot(from, dir));
  if (dv === 0) return 0;
  const turn = ship.alignment(change);
  if (!Number.isFinite(turn) || !(ship.accel > 0)) return Infinity;
  const exit = Math.max(0, dot(to, dir));
  // One flip in reserve, whatever the nose does now: it keeps a scheduled pilot's late flip and
  // rounded burns from turning a tight handover into an overshoot.
  return along * (turn + ship.halfTurn) + (dv / ship.accel) * (along + exit) / 2;
}

/**
 * Bound the requested next velocity, never the physical state. A ship already faster
 * than a new order may decelerate or steer but cannot ask for a further speed increase.
 * The actuator still owns pointing, saturation, mass loss and the impulse it can deliver.
 */
export function limitCommand<T extends VectorCommand & { ticks?: number; targetHeading?: number }>(
    command: T, velocity: Vec2, dt: number, control?: CruiseLeg | null, axialHeading?: number): T
{
    if (!control || (command.ticks ?? 0) > 0) return command;
    const speed = length(velocity);
    const limit = Math.max(control.limit, speed);
    if (axialHeading !== undefined)
    {
        // The nozzle delivers only the projection on the entry nose. Solve
        // |v + nose * impulse| = limit, avoiding cancellation on a prograde burn.
        const nose = fromAngle(axialHeading);
        const along = dot(velocity, nose);
        const room = (limit - speed) * (limit + speed);
        const root = Math.sqrt(along * along + room);
        const impulse = along > 0 ? room / (root + along) : root - along;
        if (dot(command.accel, nose) * dt <= impulse) return command;
        const targetHeading = command.targetHeading ?? angleOf(command.accel);
        return { ...command, targetHeading, accel: scale(nose, impulse / dt) };
    }
    const requested = add(velocity, scale(command.accel, dt));
    const allowed = clampLength(requested, limit);
    if (allowed === requested) return command;
    const impulse = sub(allowed, velocity);
    const accel = length(impulse) <= roundingBound(12) * speed ? ZERO : scale(impulse, 1 / dt);
    return { ...command, accel };
}

/** Coast and turn into a scheduled VIA. In kick-drift Euler a uniform N-tick
 * burn covers ((N-1) v + (N+1) u) dt/2 from cruise v to exit u. Subtract the
 * exit contribution to solve the remaining time at VMAX, rounding up to keep
 * the required cruise speed feasible. The final burn corrects measured error. */
function waypointTurn(ship: CruiseShip, offset: Vec2, exit: Vec2, direct: CruiseLeg,
    previous: CruiseLeg | null, tolerance: number): CruiseLeg
{
    const { dt, vel, accel, halfTurn } = ship;
    const delta = sub(exit, vel);
    const plan = previous?.index === direct.index ? previous.turn : undefined;
    // Allow for pointing into each of the two burns.
    const burn = plan?.burn ?? Math.max(2, Math.ceil((length(delta) / accel + 2 * halfTurn) / dt));
    const remaining = sub(offset, scale(exit, (burn + 1) * dt / 2));
    const ticks = plan?.left ?? Math.ceil(length(remaining) / (direct.limit * dt) + (burn + 1) / 2);
    if (ticks <= 0 || (!plan && ticks <= burn)) return direct;

    let demand: Vec2;
    let prepare: number | undefined;
    if (ticks > burn)
    {
        const cruise = scale(remaining, 1 / ((ticks - (burn + 1) / 2) * dt));
        const change = sub(cruise, vel);
        demand = length(change) <= tolerance ? ZERO : clampLength(scale(change, 1 / dt), accel);
        if (demand === ZERO || (ticks - burn) * dt <= halfTurn) prepare = angleOf(delta);
    }
    else
    {
        const frame = { r: sub(offset, scale(delta, dt / 2)), w: vel, u: exit };
        demand = zemProfile(frame, ticks, dt).first;
    }
    return { ...direct, active: true, turn: { left: ticks - 1, burn },
        command: { accel: demand, heading: prepare, targetHeading: prepare, dampRotation: true } };
}

/** Run the free transfer up to VMAX. Coast on the actual bearing, then replan
 * from the measured state as soon as the exit velocity needs the remaining leg. */
export function cruiseControl(ship: CruiseShip, goal: Goal, index: number, limit: number, previous: CruiseLeg | null): CruiseLeg
{
    const direct = { index, limit, active: false };
    const speed = length(ship.vel);
    const atLimit = speed >= limit * (1 - roundingBound(12));
    const offset = sub(goal.pos, ship.pos);
    const exit = goal.arrive ?? ZERO;
    const keep = !goal.via && length(exit) > 0;
    const rejoining = keep && dot(offset, exit) <= 0 && dot(ship.vel, exit) > 0;
    if (!rejoining && !atLimit && !(previous?.active && previous.index === index)) return direct;
    const direction = normalize(offset);
    const tolerance = tolerances(ship, goal, ship.dt);
    if (goal.via && ship.scheduled && length(exit) > 0 && ship.accel > 0 && Number.isFinite(ship.halfTurn))
    {
        return waypointTurn(ship, offset, exit, direct, previous, tolerance.vel);
    }
    if (!rejoining && dot(direction, ship.vel) <= 0 && speed <= limit) return direct;
    if (!keep && length(offset) <= changeDistance(ship, ship.vel, exit, direction) + speed * ship.dt) return direct;

    let desired = scale(direction, limit);
    if (rejoining)
    {
        // A late turn may leave less room than the transverse braking distance.
        // Bound the intercept speed and capture the outbound line on a wide miss.
        const axis = normalize(exit);
        const side = { x: -axis.y, y: axis.x };
        const error = dot(offset, side);
        // Split the available acceleration between steering and braking.
        const brake = ship.accel / 2;
        const reserve = brake * ship.dt;
        const lateral = Math.sqrt(reserve * reserve + 2 * brake * Math.abs(error)) - reserve;
        const forward = Math.min(limit, dot(ship.vel, axis));
        desired = clampLength(add(scale(axis, forward), scale(side, Math.sign(error) * lateral)), limit);
    }
    const correction = sub(desired, ship.vel);
    const accel = !rejoining && length(correction) <= tolerance.vel ? ZERO
        : clampLength(scale(correction, 1 / ship.dt), ship.accel);
    const prepare = accel === ZERO && !keep ? angleOf(sub(exit, ship.vel)) : undefined;
    return { index, limit, active: true, rejoining, command: { accel, heading: prepare, targetHeading: prepare, dampRotation: true } };
}
