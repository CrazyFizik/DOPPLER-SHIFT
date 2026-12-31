import { add, dot, length, normalize, scale, sub, vec, type Vec2 } from '../vec';
import { REST_THRESHOLDS } from '../physics/rest';
import type { eIntegrationMethod } from '../physics/enums';
import type { ePilotKind } from './enums';

export type { VectorCommand } from './flightModel';

/** Remaining whole steps of a generated STOP. Each copy advances independently. */
export interface BrakeSchedule
{
    readonly wait: number;
    readonly burns: number;
}

/**
 * Navigation target moving with constant velocity `vel`, with desired velocity `arrive`.
 * Scheduled pilots meet both endpoint conditions. Reactive Pilot treats inner
 * points as route anchors and a nonzero final relative velocity as course-line acquisition;
 * its final stop or moving formation slot still requires the point. This covers
 *   stop at a point        vel = 0, arrive = 0;
 *   pass a route point     vel = 0, arrive = the velocity wanted through it;
 *   follow a leader        vel = arrive = the leader's velocity (point = leader + offset);
 *   intercept              vel = target velocity, arrive = vel + the wanted relative velocity.
 * `pos` is where the point is now: a caller passes the moved point on every tick.
 */
export interface Goal {
  pos: Vec2;
  /** Velocity of the point (default: fixed). */
  vel?: Vec2;
  /** Ship velocity wanted on the point (default: the point's own velocity). */
  arrive?: Vec2;
  /**
   * Inner waypoint. Endpoint planners target its position and exit velocity. The
   * reactive pilots compare closing distance with braking distance and use `arrive` as a speed hint.
   */
  via?: boolean;
  /** A dry plotted pass may cross the inbound plane even though it has no powered speed hint. */
  ballisticVia?: boolean;
  /** Timing of an explicit STOP. A plotted point has no booked burn. */
  brake?: BrakeSchedule;
}

export function copyGoal(goal: Goal): Goal {
  const copy: Goal = { pos: { ...goal.pos } };
  if (goal.vel) {
    copy.vel = { ...goal.vel };
  }
  if (goal.arrive) {
    copy.arrive = { ...goal.arrive };
  }
  if (goal.via) {
    copy.via = true;
  }
  if (goal.ballisticVia) copy.ballisticVia = true;
  if (goal.brake) copy.brake = goal.brake;
  return copy;
}

export interface VectorView {
  /** Numerical plant method; scheduled guidance is calibrated for semi-implicit Euler. */
  integrationMethod?: eIntegrationMethod;
  pos: Vec2;
  vel: Vec2;
  /** Available full-thrust acceleration, km/s². */
  accel: number;
  /** km/s, for a main drive whose acceleration changes according to the rocket equation. */
  exhaustVelocity?: number;
  /** Remaining propulsive velocity change, km/s. Variable-mass models expose the
   * continuous rocket bound; finite SIE impulse sequences require their own funding check. */
  availableDeltaV?: number;
}

export interface LegEstimate {
  /** Estimated whole ticks to the law's completion event. Infinity means no certified
   * finite arrival, including an unscheduled reactive manoeuvre. Older dry-coast paths use zero together with infinite deltaV,
   * so callers must inspect both fields before displaying a completed estimate. */
  ticks: number;
  /** Expected velocity change, km/s. Infinity can mean unknown/uncertified or
   * infeasible; it is not proof of infeasibility without the pilot's context. */
  deltaV: number;
}

/** Hull data available when assigning a plotted leg. Explicit velocity orders bypass this policy. */
export type RouteView = VectorView & { turnRate?: number; angularAccel?: number; rcsAccel?: number };

/** The scheduled pilots' boundary velocity, fixed on entry to each plotted leg. */
export function endpointRouteVelocity(incoming: Vec2, outgoing: Vec2 | undefined, accel: number): Vec2 {
  const distance = length(incoming);
  if (!outgoing) return scale(normalize(incoming), Math.sqrt(accel * distance));
  const speed = Math.sqrt(accel * Math.min(distance, length(outgoing)));
  return scale(add(normalize(incoming), normalize(outgoing)), speed / 2);
}

/** Guidance for one hull family. steer consumes a tick, estimate prices a leg and clone
 * branches ongoing guidance for the plotter. hasArrived is the installed law's completion
 * predicate. Use atGoal independently when comparing terminal position and velocity. */
export abstract class FlightPilot<View, Command> {
  abstract readonly kind: ePilotKind;
  /** A scheduled pilot chooses a finite arrival horizon or reports no plan. A reactive
   * pilot can keep controlling with no horizon; Infinity then means an unknown ETA.
   * Current unscheduled pilots also use relaxed anchor/course completion. A future
   * unscheduled endpoint controller would need these two policies distinguished. */
  abstract readonly schedulesArrival: boolean;
  abstract routeVelocity(incoming: Vec2, outgoing: Vec2 | undefined, accel: number, view?: RouteView): Vec2;
  /** Observe a tick boundary without stepping the pilot or consuming a command. */
  abstract hasArrived(ship: VectorView, goal: Goal, dt: number): boolean;

  /** The goal being flown, as it was given. */
  abstract readonly goal: Goal | null;
  /** The law's task is complete, checked on the last tick boundary. This can be a
   * waypoint endpoint, a reactive anchor handoff or acquisition of the final course. */
  abstract readonly arrived: boolean;
  /** Ticks until planned translational arrival. Zero also represents no funded
   * countdown, including best-effort braking. Infinity denotes no finite plan or,
   * for an unscheduled pilot, an unknown countdown.
   * Only hasArrived/arrived establishes completion under the law's task contract. */
  abstract readonly ticksLeft: number;
  /** Actuator command for this tick. A new goal starts a new leg. */
  abstract steer(view: View, goal: Goal, dt: number): Command;
  /** Read-only duration and translational impulse estimate for route budgets.
   * A fresh pilot prices a new leg. Stateful pilots may price the remaining
   * active leg when the supplied goal matches. This excludes final spin damping. */
  abstract estimate(view: View, goal: Goal, dt: number): LegEstimate;
  /** An independent copy that flies on exactly like the original (forecasts). */
  abstract clone(): FlightPilot<View, Command>;
}

/**
 * Thrust margin of the ladder pilots: the share of full thrust a guidance plan leaves unused for
 * closed-loop corrections (the actuator authority margin real landers and launchers keep, set from
 * the expected disturbances and model errors). ZERO by design: the sim has no noise, and a margin
 * would hide planning and roundoff errors that must show up in development. Raise it only with a
 * derivation from a disturbance model.
 */
export const THRUST_MARGIN = 0;

export const ZERO: Vec2 = vec(0, 0);

// ---- Tolerances. ----
// The sim and the pilots compute in double precision. Arrival uses a float32-scale
// precision policy. It scales with absolute coordinates and velocities, so changing
// the world origin or inertial frame changes the accepted physical error.
// Rounding one value to float32 moves it by at most half a
// float32 step, and a step at magnitude x is at most 2⁻²³·x. Two roundings of the same value can
// therefore differ by one step per component, √2 steps over the two components of a vector:
//   tolerance = √2 · 2⁻²³ · S,
// with S the largest magnitude in the comparison: the coordinates compared and what one tick of
// flight adds to them (|v|·dt, |u|·dt, A·dt² for position; |v|, |u|, A·dt for velocity).

/** Spacing of float32 numbers at 1: 2⁻²³. */
export const FLOAT32_EPSILON = 2 ** -23;
const ROUNDING = Math.SQRT2 * FLOAT32_EPSILON;

function largest(...vectors: Vec2[]): number {
  let maximum = 0;
  for (const v of vectors) {
    maximum = Math.max(maximum, Math.abs(v.x), Math.abs(v.y));
  }
  return maximum;
}

function pointVelocity(goal: Goal): Vec2 {
  if (goal.vel !== undefined) {
    return goal.vel;
  }
  return ZERO;
}

function arrivalVelocity(goal: Goal): Vec2 {
  if (goal.arrive !== undefined) {
    return goal.arrive;
  }
  return pointVelocity(goal);
}

/** Position and velocity tolerances for a ship (position, velocity, full-thrust acceleration) on a goal. */
export function tolerances(s: VectorView, goal: Goal, dt: number): { pos: number; vel: number } {
  const u = arrivalVelocity(goal);
  const speed = Math.max(largest(s.vel, u), s.accel * dt);
  return { pos: ROUNDING * Math.max(largest(s.pos, goal.pos), speed * dt), vel: ROUNDING * speed };
}

/** Precision needed when the other coordinate has also settled. The live
 * tolerance can shrink during a long brake or a transverse correction. */
export function endpointTolerances(goal: Goal, accel: number, dt: number) {
  return tolerances({ pos: goal.pos, vel: arrivalVelocity(goal), accel }, goal, dt);
}

/**
 * Conservative variant of Higham's γ_k = ku/(1 − ku) (Accuracy and Stability of Numerical
 * Algorithms, §3.1). Number.EPSILON is the spacing at one, twice the binary64 unit roundoff.
 * Callers supply an operation count and scale the result by the magnitudes of the operands.
 */
export function roundingBound(operations: number): number {
  const k = operations * Number.EPSILON;
  return k / (1 - k);
}

/** Budget half the endpoint tolerance for nominal plan error and half for the final rounding. */
export function onTrack(missPos: number, missVel: number, tol: { pos: number; vel: number }): boolean {
  return missPos <= tol.pos / 2 && missVel <= tol.vel / 2;
}

function near(a: Vec2, b: Vec2, tolerance: number): boolean {
  return length(sub(a, b)) <= tolerance;
}

/** On the goal point with the wanted velocity. */
export function atGoal(s: VectorView, goal: Goal, dt: number): boolean {
  const tol = tolerances(s, goal, dt);
  if (!near(s.pos, goal.pos, tol.pos)) {
    return false;
  }
  const target = arrivalVelocity(goal);
  // A funded stop must hold between ticks. A residual within the speed
  // tolerance would otherwise drift out of the position tolerance after
  // DONE. Keep the ordinary endpoint test at cutoff and on moving passes.
  if (!goal.via && length(target) === 0 && length(pointVelocity(goal)) === 0 &&
      s.accel > 0 && (s.availableDeltaV ?? Infinity) > tol.vel) {
    return length(s.vel) <= Math.min(tol.vel, REST_THRESHOLDS.linearSpeed);
  }
  return near(s.vel, target, tol.vel);
}

/**
 * Can a ship drifting at its current velocity meet this waypoint on a tick
 * boundary? With no main-drive authority this is its entire reachable path.
 */
export function coastArrivalTicks(ship: VectorView, goal: Goal, dt: number): number | null {
  if (atGoal(ship, goal, dt)) {
    return 0;
  }
  if (length(sub(ship.vel, arrivalVelocity(goal))) > tolerances(ship, goal, dt).vel) {
    return null;
  }
  const frame = goalFrame(ship, goal);
  const speedSquared = dot(frame.w, frame.w);
  if (speedSquared === 0) {
    return null;
  }
  const closest = dot(frame.r, frame.w) / (speedSquared * dt);
  if (!(closest > 0) || !Number.isSafeInteger(Math.ceil(closest))) {
    return null;
  }
  const targetVelocity = pointVelocity(goal);
  function arrives(tick: number): boolean {
    const time = tick * dt;
    const pos = add(ship.pos, scale(ship.vel, time));
    const target = { ...goal, pos: add(goal.pos, scale(targetVelocity, time)) };
    return atGoal({ ...ship, pos }, target, dt);
  }
  for (const tick of [Math.floor(closest), Math.ceil(closest)]) {
    if (!arrives(tick)) {
      continue;
    }
    if (tick === 1 || !arrives(tick - 1)) {
      return tick;
    }
    // Several ticks can fall inside the arrival tolerance at large coordinates.
    // Locate entry into that window, as the flight will report it during replay.
    let low = 0;
    let high = tick - 1;
    while (high - low > 1) {
      const middle = low + Math.floor((high - low) / 2);
      if (arrives(middle)) {
        high = middle;
      } else {
        low = middle;
      }
    }
    return high;
  }
  return null;
}

export function estimateCoast(ship: VectorView, goal: Goal, dt: number): LegEstimate {
  const ticks = coastArrivalTicks(ship, goal, dt);
  if (ticks === null) {
    return { ticks: 0, deltaV: Infinity };
  }
  return { ticks, deltaV: 0 };
}

/** Ballistic crossing of a reactive route anchor's normal plane. The direction is
 * frozen when this leg is acquired; arrive is a speed hint, not a boundary condition.
 * This is one scalar intersection, with no future-control simulation. */
export function estimatePlaneCoast(ship: VectorView, goal: Goal, direction: Vec2, dt: number): LegEstimate {
  const frame = goalFrame(ship, goal);
  const remaining = dot(frame.r, direction);
  if (remaining <= 0) {
    return { ticks: 0, deltaV: 0 };
  }
  const progressPerTick = dot(frame.w, direction) * dt;
  if (!(progressPerTick > 0)) {
    return { ticks: 0, deltaV: Infinity };
  }
  const ticks = Math.ceil(remaining / progressPerTick);
  if (!Number.isSafeInteger(ticks)) {
    return { ticks: Infinity, deltaV: Infinity };
  }
  return { ticks, deltaV: 0 };
}

/** Compare endpoints. A running brake clock changes every tick and a query
 * by marker can omit it. Issuing a fresh order resets the pilot separately. */
export function sameGoal(a: Goal, b: Goal, elapsed: number): boolean {
  if (Boolean(a.via) !== Boolean(b.via) || Boolean(a.ballisticVia) !== Boolean(b.ballisticVia)) return false;
  const qa = pointVelocity(a);
  const qb = pointVelocity(b);
  const ua = arrivalVelocity(a);
  const ub = arrivalVelocity(b);
  const moved = add(a.pos, scale(qa, elapsed));
  const speed = largest(qa, qb, ua, ub);
  if (!near(moved, b.pos, ROUNDING * Math.max(largest(a.pos, b.pos), speed * elapsed))) {
    return false;
  }
  if (!near(qa, qb, ROUNDING * speed)) {
    return false;
  }
  return near(ua, ub, ROUNDING * speed);
}

// ---- The goal frame shared by the pilots. ----

/** In the frame moving with the goal point: offset to it r, ship velocity w, arrival velocity u. */
export interface GoalFrame {
  r: Vec2;
  w: Vec2;
  u: Vec2;
}

export function goalFrame(view: Pick<VectorView, 'pos' | 'vel'>, goal: Goal): GoalFrame {
  const q = pointVelocity(goal);
  return { r: sub(goal.pos, view.pos), w: sub(view.vel, q), u: sub(arrivalVelocity(goal), q) };
}

/**
 * Final approach with the position already met. If a steady push ZEV/t (the least-effort way to
 * owe nothing in velocity at time t) would still land within half the position tolerance, the
 * position needs no more control. Half: the tolerance is two float32 roundings, and the other one
 * is what storing the final state in float32 could add. A steady push keeps that miss constant, so
 * once met the pilot stays in this mode (`settled`) until arrival: switching back would add
 * 6·miss/t² to the command near arrival, more than the drive has.
 * Returns the push, or null while the position still needs steering. Near arrival the position gains (6/t²,
 * 1/dt²) turn the double roundoff of large coordinates into a thrust direction that jumps faster
 * than a nose can turn; once position is within tolerance it no longer drives the command.
 */
export function velocityOnly(view: VectorView, goal: Goal, { r, w, u }: GoalFrame, ticks: number, dt: number, settled: boolean): Vec2 | null {
  const t = ticks * dt;
  const zev = sub(u, w);
  const miss = sub(sub(r, scale(w, t)), scale(zev, t / 2));
  if (settled || onTrack(length(miss), 0, tolerances(view, goal, dt))) {
    return scale(zev, 1 / t);
  }
  return null;
}

/**
 * The last two ticks, solved exactly for a constant acceleration on each tick:
 *   two ticks: 1.5·a1 + 0.5·a2 = (r - 2w·dt)/dt^2  and  a1 + a2 = (u - w)/dt;
 *   one tick:  a = (u - w)/dt. This fixes velocity only. The caller must check
 *              that r is the displacement physically delivered by that tick.
 */
export function deadbeat({ r, w, u }: GoalFrame, ticks: 1 | 2, dt: number): Vec2 {
  const velocity = scale(sub(u, w), 1 / dt);
  if (ticks === 1) {
    return velocity;
  }
  return sub(scale(sub(r, scale(w, 2 * dt)), 1 / (dt * dt)), scale(velocity, 0.5));
}

export function clampLength(v: Vec2, max: number): Vec2 {
  const len = length(v);
  if (len > max) {
    return scale(v, max / len);
  }
  return v;
}

/**
 * A lower bound on the velocity change of any leg. At every moment the distances in velocity
 * space to the start w and to the arrival u sum to at most the Δv spent. By convexity the mean
 * velocity obeys the same bound, and the mean lies on the ray to the point. Minimise the sum of
 * distances to that ray by reflecting the two endpoints to opposite sides.
 */
export function minimumDeltaV({ r, w, u }: GoalFrame): number {
  const distance = length(r);
  if (distance === 0) {
    return length(w) + length(u);
  }
  const axis = scale(r, 1 / distance), across = vec(-axis.y, axis.x);
  const x = dot(w, axis), y = dot(u, axis);
  const a = Math.abs(dot(w, across)), b = Math.abs(dot(u, across));
  let intercept = Math.min(x, y);
  if (a + b > 0) {
    intercept = (b * x + a * y) / (a + b);
  }
  const along = Math.max(0, intercept);
  return Math.hypot(along - x, a) + Math.hypot(along - y, b);
}
