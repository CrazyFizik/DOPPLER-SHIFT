import { add, angleOf, dot, fromAngle, length, normalize, scale, sub, vec, type Vec2 } from '../../vec';
import { FlightPilot, atGoal, clampLength, copyGoal, estimateCoast, estimatePlaneCoast, goalFrame, roundingBound, sameGoal, tolerances, ZERO, type Goal, type GoalFrame, type LegEstimate, type VectorView } from '../flightPilot';
import { rocketBrakeEstimate, rocketBrakingDistance } from '../rocketBrake';
import { rateLimitedCoastTicks, type AxialCommand, type RateLimitedView } from './dynamics';
import { axialRocketBrake } from './rocketBrake';
import { ePilotKind } from '../enums';

const FULL = 1 - roundingBound(4);
const PROFILE_FRACTION = 0.5;

type Hull = Pick<RateLimitedView, 'heading' | 'turnRate' | 'accel'>;
type MeasuredView = VectorView & Partial<Hull>;
interface AxisPush {
  accel: number;
  ready: number;
}

function clamp(value: number, limit: number): number {
  return Math.max(-limit, Math.min(limit, value));
}

/** Seconds the nose needs before it can push along `direction`. */
function turnTime(hull: Hull, direction: Vec2, dt: number): number {
  return rateLimitedCoastTicks(hull.turnRate, angleOf(direction) - hull.heading, dt) * dt;
}

/** SIE stopping curve: current kick-drift plus future nodal braking gives
 * v'^2/(2a) + v'*(dt/2 + T) = x. */
function curveSpeed(x: number, a: number, dt: number, turn: number): number {
  const s = x;
  const lag = dt / 2 + turn;
  if (s <= 0 || !Number.isFinite(lag)) {
    return 0;
  }
  return Math.sqrt(a * a * lag * lag + 2 * a * s) - a * lag;
}

/** The exact two-tick finish to rest on one axis, if both ticks fit the thrust AND push the same way. */
function finish(x: number, v: number, a: number, dt: number): number | null {
  const first = x / (dt * dt) - v / dt;
  const second = -v / dt - first;
  if (Math.abs(first) > a || Math.abs(second) > a || first * second < 0) {
    return null;
  }
  return first;
}

/** Close a scalar position error x and remove its velocity v, paying for the turn before braking. */
function axisPush(axis: Vec2, x: number, v: number, a: number, hull: Hull, dt: number,
  hold: number): AxisPush {
  if (a <= 0) {
    return { accel: 0, ready: 0 };
  }
  if (Math.abs(x) <= hold) {
    return { accel: clamp(-v / dt, a), ready: 0 };
  }
  const exact = finish(x, v, a, dt);
  if (exact !== null) {
    return { accel: exact, ready: 0 };
  }
  // Mirror so the point lies ahead in the closing sense; a stop that overshot turns back.
  let sign = 1;
  if (x < 0) {
    sign = -1;
  }
  const X = sign * x;
  const V = sign * v;
  const forward = scale(axis, sign);
  const backward = scale(axis, -sign);
  const flip = rateLimitedCoastTicks(hull.turnRate, Math.PI, dt) * dt;
  const brakeTurn = turnTime(hull, backward, dt);
  const braking = curveSpeed(X, a, dt, brakeTurn);
  if (V > braking) {
    return { accel: sign * clamp((braking - V) / dt, a), ready: -sign };
  }
  const forwardTurn = turnTime(hull, forward, dt);
  const accelerating = curveSpeed(X, a, dt, forwardTurn + flip);
  if (V < accelerating) {
    return { accel: sign * clamp((accelerating - V) / dt, a), ready: sign };
  }
  return { accel: 0, ready: -sign };
}

/** Naev's autonav counts drift while turning to brake. The variable-mass case uses
 * the same equal-impulse SIE stopping distance as the hull's STOP order. */
function brakeRange(speed: number, view: MeasuredView, retrograde: Vec2, dt: number): number {
  if (speed <= 0) {
    return 0;
  }
  let ticks = 0;
  if (view.heading !== undefined && view.turnRate !== undefined) {
    ticks = rateLimitedCoastTicks(view.turnRate, angleOf(retrograde) - view.heading, dt);
  }
  if (!Number.isFinite(ticks)) {
    return 0;
  }
  if (view.exhaustVelocity !== undefined) {
    return rocketBrakingDistance(speed, view.accel, view.exhaustVelocity, ticks, dt);
  }
  return speed * (ticks * dt + speed / (2 * view.accel));
}

function track(view: RateLimitedView, push: Vec2, ready = ZERO): AxialCommand {
  let target = ready;
  if (length(push) > 0) {
    target = push;
  }
  if (length(target) === 0) {
    return { accel: ZERO };
  }
  // Project the requested velocity correction onto the physically available entry
  // nozzle ray. This minimizes this tick's vector impulse residual. Pointing for
  // the next tick is independent; no desired bearing is substituted into physics.
  const nose = fromAngle(view.heading);
  const magnitude = Math.max(0, dot(push, nose));
  return { accel: scale(nose, magnitude), heading: angleOf(target) };
}

/** A fixed coordinate must not receive transverse thrust while the hull is slewing. */
function pointAndFire(view: RateLimitedView, axis: Vec2, push: AxisPush, dt: number): AxialCommand {
  let target = scale(axis, push.accel);
  if (push.accel === 0) {
    target = scale(axis, push.ready);
  }
  if (length(target) === 0) {
    return { accel: ZERO };
  }
  const ticks = rateLimitedCoastTicks(view.turnRate, angleOf(target) - view.heading, dt);
  if (ticks > 0 || push.accel === 0) {
    return { accel: target, ticks: Math.max(1, ticks) };
  }
  return { accel: target };
}

/** Settle coordinates in sequence so each correction has a fixed physical nozzle ray.
 * A stop brakes its active momentum first. A course captures its transverse coordinate
 * before matching along-line velocity. Half-tolerances reserve room for the other axis. */
function trim(view: RateLimitedView, axis: Vec2, frame: GoalFrame, course: boolean,
  hold: number, velocityHold: number, dt: number) {
  const normal = vec(-axis.y, axis.x);
  const { r, w, u } = frame;
  const full = view.accel * FULL;
  const cross = dot(r, normal);
  const drift = dot(w, normal);
  const along = dot(r, axis);
  const forward = dot(w, axis);
  if (course) {
    if (Math.abs(cross) > hold || Math.abs(drift) > velocityHold) {
      return pointAndFire(view, normal, axisPush(normal, cross, drift, full, view, dt, hold), dt);
    }
    return pointAndFire(view, axis, { accel: clamp(dot(sub(u, w), axis) / dt, full), ready: 0 }, dt);
  }
  if (Math.abs(along) > hold || Math.abs(forward) > velocityHold) {
    return pointAndFire(view, axis, axisPush(axis, along, forward, full, view, dt, hold), dt);
  }
  return pointAndFire(view, normal, axisPush(normal, cross, drift, full, view, dt, hold), dt);
}

/** Online braking-curve guidance for the rate-limited single-nozzle M3/M4 hulls.
 * STOP and formation orders acquire a point and velocity; VIA hands off while
 * closing inside its braking gate; COURSE acquires the outgoing line and speed.
 * The changing-bearing tracker projects each current correction onto the actual
 * entry nozzle ray and requests the next heading independently. Terminal fixed
 * coordinates instead wait for entry alignment and settle one axis at a time.
 * The retained half-authority speed envelope and coordinate order are inexpensive
 * control policies, not optimal-time or minimum-fuel trajectory solutions.
 * Finite ETA is limited to reachable dry coast and funded equal-impulse STOP;
 * general powered feedback has no scheduled horizon or future rollout. */
export class RateLimitedReactivePilot extends FlightPilot<RateLimitedView, AxialCommand> {
  readonly kind = ePilotKind.Reactive;
  override readonly schedulesArrival = false;
  goal: Goal | null = null;
  arrived = false;
  ticksLeft = 0;
  private inbound = ZERO;
  private trimAxis: Vec2 | null = null;
  private onCourse = false;
  private braking = false;
  private brakeTicks = 0;
  private authority = 0;
  private elapsed = 0;

  override routeVelocity(incoming: Vec2, outgoing: Vec2 | undefined, accel: number, view?: { turnRate?: number }): Vec2 {
    const entry = normalize(incoming);
    if (!outgoing) {
      return scale(entry, Math.sqrt(accel * length(incoming)));
    }
    const exit = normalize(outgoing);
    const bisector = scale(add(entry, exit), 0.5);
    const cosine = length(bisector);
    const shortLeg = Math.min(length(incoming), length(outgoing));
    if (cosine <= roundingBound(4) || shortLeg === 0 || accel <= 0) {
      return ZERO;
    }
    const angle = Math.atan2(Math.abs(entry.x * exit.y - entry.y * exit.x), dot(entry, exit));
    let rate = Infinity;
    if (view !== undefined && view.turnRate !== undefined) {
      rate = view.turnRate;
    }
    let slew = 0;
    if (angle !== 0) {
      slew = angle / rate;
    }
    // Allocate L cos²(theta/2) to acceleration/braking and travel while the nose slews:
    // v²/a + t_slew v = L cos²(theta/2). Rationalized root also works for slow slews.
    const budget = shortLeg * cosine * cosine;
    const speed = 2 * budget / (Math.hypot(slew, 2 * Math.sqrt(budget / accel)) + slew);
    return scale(bisector, speed / cosine);
  }

  override hasArrived(view: MeasuredView, goal: Goal, dt: number): boolean {
    const seen = { ...view, accel: Math.max(this.authority, view.accel) };
    const { r, w, u } = goalFrame(view, goal);
    if (length(u) === 0 && !(goal.via && goal.ballisticVia)) {
      return atGoal(seen, goal, dt);
    }
    const tol = tolerances(seen, goal, dt);
    if (goal.via) {
      const range = length(r);
      if (range <= tol.pos) {
        return true;
      }
      if (view.accel <= 0) {
        return this.goal !== null && sameGoal(this.goal, goal, this.elapsed * dt) && dot(r, this.inbound) <= 0;
      }
      const closing = dot(w, r) / range;
      return closing > 0 && range <= brakeRange(closing, view, scale(w, -1), dt);
    }
    const axis = normalize(u);
    return Math.abs(r.x * axis.y - r.y * axis.x) <= tol.pos && length(sub(w, u)) <= tol.vel;
  }

  steer(view: RateLimitedView, goal: Goal, dt: number): AxialCommand {
    this.authority = Math.max(this.authority, view.accel);
    const frame = goalFrame(view, goal);
    const { r, w, u } = frame;
    const exitSpeed = length(u);
    if (!this.goal || !sameGoal(this.goal, goal, this.elapsed * dt)) {
      this.goal = copyGoal(goal);
      this.elapsed = 0;
      this.inbound = normalize(r);
      this.trimAxis = null;
      this.onCourse = false;
      this.braking = exitSpeed === 0;
      this.brakeTicks = 0;
      this.ticksLeft = 0;
    }
    this.arrived = this.hasArrived(view, goal, dt);
    this.elapsed++;
    if (this.arrived) {
      this.ticksLeft = 0;
      return { accel: ZERO };
    }
    if (view.accel <= 0) {
      const coast = this.dryEstimate(view, goal, this.inbound, dt);
      this.ticksLeft = Math.max(0, coast.ticks - 1);
      return { accel: ZERO };
    }
    if (this.braking) {
      const brake = axialRocketBrake(view, goal, dt, this.brakeTicks);
      if (brake) {
        this.brakeTicks = brake.ticks - 1;
        this.ticksLeft = 0;
        if (Number.isFinite(rocketBrakeEstimate(view, goal, dt, brake).ticks)) {
          this.ticksLeft = this.brakeTicks;
        }
        return { accel: brake.accel, ticks: brake.ticksBeforeBurn };
      }
      this.braking = false;
    }
    this.ticksLeft = Infinity;
    const via = goal.via && exitSpeed > 0;
    if (!goal.via && exitSpeed > 0 && (dot(w, u) >= 0 || dot(r, u) <= 0)) {
      this.onCourse = true;
    }
    let axis = normalize(r);
    let offset = r;
    if (this.onCourse) {
      axis = normalize(u);
      offset = sub(r, scale(axis, dot(r, axis)));
    }
    const distance = length(offset);
    const hold = tolerances(view, goal, dt).pos / 2;
    const flip = rateLimitedCoastTicks(view.turnRate, Math.PI, dt) * dt;
    // Fine control starts within the distance a full-thrust ship crosses in one
    // turn, or immediately on a straight, already aligned STOP.
    const sideways = w.x * axis.y - w.y * axis.x;
    if (!via && (!exitSpeed || this.onCourse) && !this.trimAxis &&
        (distance <= view.accel * flip * flip || (!this.onCourse && Math.abs(sideways) <= tolerances(view, goal, dt).vel))) {
      this.trimAxis = axis;
      if (!this.onCourse && length(w) > 0) {
        this.trimAxis = normalize(w);
      }
    }
    if (this.trimAxis) {
      return trim(view, this.trimAxis, frame, this.onCourse, hold, tolerances(view, goal, dt).vel / 2, dt);
    }

    const brake = view.accel * PROFILE_FRACTION;
    let speed: number;
    if (via) {
      const gate = brakeRange(exitSpeed, view, scale(axis, -1), dt);
      speed = Math.sqrt(exitSpeed * exitSpeed + 2 * brake * Math.max(0, distance - gate));
    } else {
      speed = curveSpeed(distance, brake, dt, 0);
    }
    let wanted = scale(normalize(offset), speed);
    if (this.onCourse) {
      wanted = add(wanted, u);
    }
    const push = clampLength(scale(sub(wanted, w), 1 / dt), view.accel * FULL);
    return track(view, push);
  }

  private dryEstimate(view: VectorView, goal: Goal, inbound: Vec2, dt: number): LegEstimate {
    if (goal.via && (goal.ballisticVia || length(goalFrame(view, goal).u) > 0)) {
      return estimatePlaneCoast(view, goal, inbound, dt);
    }
    return estimateCoast(view, goal, dt);
  }

  estimate(view: RateLimitedView, goal: Goal, dt: number): LegEstimate {
    if (this.hasArrived(view, goal, dt)) {
      return { ticks: 0, deltaV: 0 };
    }
    const same = this.goal !== null && sameGoal(this.goal, goal, this.elapsed * dt);
    const { r, u } = goalFrame(view, goal);
    let inbound = normalize(r);
    if (same) {
      inbound = this.inbound;
    }
    if (view.accel <= 0) {
      return this.dryEstimate(view, goal, inbound, dt);
    }
    if (length(u) === 0 && (!same || this.braking)) {
      let scheduled = 0;
      if (same) {
        scheduled = this.brakeTicks;
      }
      const brake = axialRocketBrake(view, goal, dt, scheduled);
      if (brake) {
        return rocketBrakeEstimate(view, goal, dt, brake);
      }
    }
    return { ticks: Infinity, deltaV: Infinity };
  }

  clone(): RateLimitedReactivePilot {
    const copy = new RateLimitedReactivePilot();
    if (this.goal !== null) {
      copy.goal = copyGoal(this.goal);
    }
    copy.arrived = this.arrived;
    copy.ticksLeft = this.ticksLeft;
    copy.brakeTicks = this.brakeTicks;
    copy.inbound = { ...this.inbound };
    if (this.trimAxis !== null) {
      copy.trimAxis = { ...this.trimAxis };
    }
    copy.onCourse = this.onCourse;
    copy.braking = this.braking;
    copy.authority = this.authority;
    copy.elapsed = this.elapsed;
    return copy;
  }
}
