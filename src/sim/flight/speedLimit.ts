import { add, dot, length, normalize, scale, sub, type Vec2 } from '../vec';
import type { Goal } from './flightPilot';

// Order speed limits. A navigation order fixes one limit for its whole route:
//   the view limit   sqrt(A R): accelerate and stop again inside the view radius R at the
//                    full-thrust acceleration A the ship had when the order was given;
//   the level limit  the extra speed that would carry a ship out of the Solar System from
//                    the primary's orbit (vis-viva, evaluated at perihelion so it holds at
//                    every point of that orbit).
// The leg flies burn, coast, burn: it first matches a reference point moving at the limit
// along the leg, then hands over to the real point once the remaining distance falls to
// what the change of velocity needs.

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

/** The coast reference of one leg: a point moving at the limit along the leg. */
export interface CruiseLeg {
  /** Route point index this reference serves. */
  index: number;
  /** False once the leg handed over to its real point (or never needed a coast). */
  active: boolean;
  origin: Vec2;
  /** Reference velocity, km/s. */
  vel: Vec2;
  /** Game time when the reference stood at `origin`, 1/60 s units. */
  startTicks: number;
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
  timeTicks: number;
  ticksPerSecond: number;
  dt: number;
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
 * The goal to fly this step under `limit`. A leg that the time-optimal transfer flies below the
 * limit keeps its real point. A longer leg first follows a reference point moving at the limit,
 * placed so one full burn matches it, and returns to the real point when the remaining distance
 * comes down to the turn and the change of velocity.
 */
export function limitedGoal(ship: CruiseShip, goal: Goal, index: number, limit: number, cruise: CruiseLeg | null): { goal: Goal; cruise: CruiseLeg | null } {
  if (!Number.isFinite(limit) || !(limit > 0)) return { goal, cruise: null };
  const real = limitArrival(goal, limit);
  const frameVel = pointVelocity(real);
  const exit = sub(real.arrive ?? frameVel, frameVel);
  if (!cruise || cruise.index !== index) {
    const offset = sub(real.pos, ship.pos);
    const distance = length(offset);
    const dir = distance > 0 ? normalize(offset) : { x: 0, y: 0 };
    const relative = sub(ship.vel, frameVel);
    const cruiseVel = scale(dir, limit);
    const speed = dot(relative, dir);
    const accelerate = changeDistance(ship, relative, cruiseVel, dir);
    const settle = changeDistance(ship, cruiseVel, exit, dir);
    const needed = distance > 0 && ship.accel > 0 && accelerate + settle < distance;
    // One full burn from the present along-track speed meets a point that moves at the limit;
    // the point starts behind by what the alignment turn and the burn lose against it.
    const gap = (speed - limit) * Math.abs(speed - limit) / (2 * Math.max(ship.accel, 1e-12)) - limit * ship.alignment(cruiseVel);
    cruise = {
      index, active: needed,
      origin: add(ship.pos, scale(dir, gap)),
      vel: add(frameVel, cruiseVel),
      startTicks: ship.timeTicks,
    };
  }
  if (!cruise.active) return { goal: real, cruise };
  const dir = normalize(sub(cruise.vel, frameVel));
  const relative = sub(ship.vel, frameVel);
  const remaining = dot(sub(real.pos, ship.pos), dir);
  const settle = changeDistance(ship, relative, exit, dir);
  if (remaining - settle <= Math.max(0, dot(relative, dir)) * ship.dt) {
    cruise = { ...cruise, active: false };
    return { goal: real, cruise };
  }
  const elapsed = (ship.timeTicks - cruise.startTicks) / ship.ticksPerSecond;
  const pos = add(cruise.origin, scale(cruise.vel, elapsed));
  return { goal: { pos, vel: cruise.vel, arrive: cruise.vel }, cruise };
}
