import { add, angleOf, dot, length, normalize, scale, sub, wrapAngle, type Vec2 } from '../../vec';
import { FlightPilot, atGoal, clampLength, copyGoal, estimateCoast, estimatePlaneCoast, goalFrame, roundingBound, sameGoal, tolerances, ZERO, type Goal, type GoalFrame, type LegEstimate, type VectorView } from '../flightPilot';
import { fitsOneTick } from '../vector/oneTick';
import { turnTime } from '../attitude';
import { directionalAcceleration, type VernierCommand } from './dynamics';
import type { VernierView } from './pilot';
import { ePilotKind } from '../enums';

type Turn = {
  turnRate?: number;
  angularAccel?: number;
  rcsAccel?: number;
};
type Observation = VectorView & Partial<VernierView>;
const FULL = 1 - roundingBound(6);
const PROFILE_FRACTION = 0.5;

/** Continuous timing estimate: cancel the present spin, then turn through the remaining
 * angle. This guidance approximation is not a discrete SIE or fuel certificate. The
 * world-space vernier jets can already brake during both parts. */
function brakeTurn(view: Observation, retrograde: Vec2): number {
  if (view.heading === undefined) {
    return 0;
  }
  const spin = view.angVel ?? 0;
  const alpha = view.angularAccel ?? 0;
  const rate = view.turnRate ?? 0;
  if (!(alpha > 0 && rate > 0)) {
    return Infinity;
  }
  const arrest = Math.abs(spin) / alpha;
  const remaining = wrapAngle(angleOf(retrograde) - view.heading - spin * arrest / 2);
  return arrest + turnTime(Math.abs(remaining), rate, alpha);
}

/** Naev-style stopping range. The jets remove speed during the slew, then the aligned
 * nozzle supplies the rest. Reading force/mass and torque/inertia every tick tracks M8. */
function brakeRange(speed: number, view: Observation, direction: Vec2): number {
  if (speed <= 0) {
    return 0;
  }
  const jets = view.rcsAccel ?? 0;
  const peak = Math.max(view.accel, jets);
  const slew = brakeTurn(view, direction);
  if (!Number.isFinite(slew)) {
    const fixed = directionalAcceleration(direction, view.heading ?? 0, view.accel, jets);
    if (fixed > 0) {
      return speed * speed / (2 * fixed);
    }
    return 0;
  }
  let jetStopTime = Infinity;
  if (jets > 0) {
    jetStopTime = speed / jets;
  }
  const t = Math.min(slew, jetStopTime);
  const after = Math.max(0, speed - jets * t);
  return t * (speed - jets * t / 2) + after * after / (2 * peak);
}

/** Either clear the drift on jets during the slew or flip and use the main drive. */
function clearanceTime(view: VernierView, transverse: number): number
{
    if (!(transverse > 0 && view.rcsAccel > 0 && view.accel > view.rcsAccel)) return 0;
    const flip = turnTime(Math.PI, view.turnRate, view.angularAccel);
    return Math.min(transverse / view.rcsAccel, flip + transverse / (PROFILE_FRACTION * view.accel));
}

/** Invert the two-stage stopping distance with a one-tick reserve and half the
 * measured accelerations. The remaining authority turns and matches the velocity vector. */
function approachSpeed(distance: number, view: VernierView, dt: number, brakeDirection: Vec2, transverse: number): number {
  const jets = view.rcsAccel * PROFILE_FRACTION;
  const peak = Math.max(view.accel, view.rcsAccel) * PROFILE_FRACTION;
  const slew = Math.max(brakeTurn(view, brakeDirection), clearanceTime(view, transverse));
  let jetRange = Infinity;
  if (Number.isFinite(slew)) {
    jetRange = jets * slew * (slew / 2 + dt);
  }
  if (distance <= jetRange) {
    let accel = jets;
    if (!Number.isFinite(slew)) {
      accel = directionalAcceleration(brakeDirection, view.heading, view.accel, view.rcsAccel) * PROFILE_FRACTION;
    }
    if (accel <= 0) {
      return 0;
    }
    return 2 * distance / (Math.sqrt(dt * dt + 2 * distance / accel) + dt);
  }
  const slope = (peak - jets) * slew + peak * dt;
  const constant = 2 * peak * distance + jets * (peak - jets) * slew * slew;
  return constant / (Math.sqrt(slope * slope + constant) + slope);
}

/** When clearing transverse motion sets the approach speed, a full kick
 * can move the next requested bearing across the present thrust axis.
 * For target speed V at range D, preserving the correction ray requires
 * D'/V' = D/V - dt. Predict the two ends of the available impulse at
 * frozen authority. One secant interpolation costs two scalar profiles.
 * Outside a bracket keep the original bounded command. */
function stableCorrection(view: VernierView, frame: GoalFrame, dt: number, accel: Vec2,
    speed: number, distance: number, reverse: Vec2, transverse: number): Vec2 | null
{
    const remaining = distance - speed * dt;
    if (!(speed > 0 && remaining > 0)) return null;
    const clear = clearanceTime(view, transverse);
    if (clear <= brakeTurn(view, reverse) || speed <= view.rcsAccel * PROFILE_FRACTION * clear) return null;

    function residual(velocity: Vec2): number
    {
        const offset = sub(frame.r, scale(velocity, dt));
        const range = length(offset);
        const axis = normalize(offset);
        const cross = Math.abs(axis.x * velocity.y - axis.y * velocity.x);
        const next = approachSpeed(range, view, dt, scale(axis, -1), cross);
        return remaining * next - speed * range;
    }

    const coast = residual(frame.w);
    const burn = residual(add(frame.w, scale(accel, dt)));
    if (coast * burn < 0) return scale(accel, coast / (coast - burn));
    return null;
}

function oneTick(view: VernierView, goal: Goal, frame: GoalFrame, dt: number): Vec2 | null {
  if (goal.via) {
    return null;
  }
  const impulse = sub(frame.u, frame.w);
  const tol = tolerances(view, goal, dt);
  const change = length(impulse);
  if (change > (view.availableDeltaV ?? Infinity) + tol.vel || change > (view.accel + view.rcsAccel) * dt + tol.vel
    || length(sub(frame.r, scale(frame.w, dt))) > change * dt + tol.pos) {
    return null;
  }
  const acceleration = scale(impulse, 1 / dt);
  let fits: boolean;
  if (view.reachesInOneTick) {
    fits = view.reachesInOneTick(acceleration, goal, dt);
  } else {
    // Kick-drift Euler places the complete impulse at the start of the step.
    // Express that physical endpoint in the trapezoidal helper's coordinates:
    // rBar = r - h*(u-w)/2. The full plant witness above also checks fuel cutoff.
    const reference = { ...frame, r: sub(frame.r, scale(impulse, dt / 2)) };
    fits = fitsOneTick(reference, directionalAcceleration(impulse, view.heading, view.accel, view.rcsAccel), dt);
  }
  if (fits) {
    return acceleration;
  }
  return null;
}

/** M7/M8 reactive route feedback, recalculated from the measured state each tick.
 * A stopping-range curve supplies a closing-speed target; bounded velocity matching
 * requests a world acceleration and the independent actuator allocates main/RCS force.
 * VIA anchors release at their braking-range handoff, STOP meets position and velocity,
 * and COURSE acquires the final line and exit velocity. The shared propellant tank also
 * pays for attitude. Only a physical one-tick finish or dry coast receives a finite ETA.
 * The half-authority approach profile is an explicit control-allocation policy, not
 * a time-optimality theorem; there is no trajectory search or future-flight replay. */
export class VernierReactivePilot extends FlightPilot<VernierView, VernierCommand> {
  readonly kind = ePilotKind.Reactive;
  override readonly schedulesArrival = false;
  goal: Goal | null = null;
  arrived = false;
  ticksLeft = 0;
  private elapsed = 0;
  private inbound = ZERO;
  private onCourse = false;
  private authority = 0;

  override routeVelocity(incoming: Vec2, outgoing: Vec2 | undefined, accel: number, hull?: Turn): Vec2 {
    const entry = normalize(incoming);
    if (!outgoing) {
      return scale(entry, Math.sqrt(accel * length(incoming)));
    }
    const exit = normalize(outgoing);
    const half = scale(add(entry, exit), 0.5);
    const cosine = length(half);
    const budget = Math.min(length(incoming), length(outgoing)) * cosine * cosine;
    if (cosine <= roundingBound(4) || budget === 0 || accel <= 0) {
      return ZERO;
    }
    const angle = Math.atan2(Math.abs(entry.x * exit.y - entry.y * exit.x), dot(entry, exit));
    let slew = 0;
    if (hull?.turnRate !== undefined) {
      slew = turnTime(angle, hull.turnRate, hull.angularAccel ?? Infinity);
    }
    const jets = Math.min(accel, hull?.rcsAccel ?? 0);
    // Part of the speed change is already available from the jets while the nose turns.
    // With a locked nose, only the omnidirectional jets can be counted on at a corner.
    let dragTime: number;
    if (jets >= accel) {
      dragTime = 0;
    } else {
      dragTime = slew * (1 - jets / accel);
    }
    let speed: number;
    if (Number.isFinite(dragTime)) {
      speed = 2 * budget / (Math.hypot(dragTime, 2 * Math.sqrt(budget / accel)) + dragTime);
    } else {
      speed = Math.sqrt(jets * budget);
    }
    return scale(half, speed / cosine);
  }

  override hasArrived(view: Observation, goal: Goal, dt: number): boolean {
    const { r, w, u } = goalFrame(view, goal);
    const measured = { ...view, accel: Math.max(this.authority, view.accel, view.rcsAccel ?? 0) };
    if (length(u) === 0 && !(goal.via && goal.ballisticVia)) {
      return atGoal(measured, goal, dt);
    }
    const tol = tolerances(measured, goal, dt);
    if (!goal.via) {
      const axis = normalize(u);
      return Math.abs(r.x * axis.y - r.y * axis.x) <= tol.pos && length(sub(w, u)) <= tol.vel;
    }
    const range = length(r);
    if (range <= tol.pos) {
      return true;
    }
    if (Math.max(view.accel, view.rcsAccel ?? 0) <= 0) {
      return this.goal !== null && sameGoal(this.goal, goal, this.elapsed * dt) && dot(r, this.inbound) <= 0;
    }
    const closing = dot(w, r) / range;
    return closing > 0 && range <= brakeRange(closing, view, scale(w, -1));
  }

  private dryEstimate(view: VectorView, goal: Goal, incoming: Vec2, dt: number): LegEstimate {
    if (goal.via && (goal.ballisticVia || length(goalFrame(view, goal).u) > 0)) {
      return estimatePlaneCoast(view, goal, incoming, dt);
    }
    return estimateCoast(view, goal, dt);
  }

  estimate(view: VernierView, goal: Goal, dt: number): LegEstimate {
    if (this.hasArrived(view, goal, dt)) {
      return { ticks: 0, deltaV: 0 };
    }
    const frame = goalFrame(view, goal);
    if (Math.max(view.accel, view.rcsAccel) <= 0) {
      const active = this.goal && sameGoal(this.goal, goal, this.elapsed * dt);
      let inbound: Vec2;
      if (active) {
        inbound = this.inbound;
      } else {
        inbound = normalize(frame.r);
      }
      return this.dryEstimate(view, goal, inbound, dt);
    }
    if (oneTick(view, goal, frame, dt)) {
      return { ticks: 1, deltaV: length(sub(frame.u, frame.w)) };
    }
    return { ticks: Infinity, deltaV: Infinity };
  }

  steer(view: VernierView, goal: Goal, dt: number): VernierCommand {
    const frame = goalFrame(view, goal);
    const { r, w, u } = frame;
    const peak = Math.max(view.accel, view.rcsAccel);
    this.authority = Math.max(this.authority, peak);
    if (!this.goal || !sameGoal(this.goal, goal, this.elapsed * dt)) {
      this.goal = copyGoal(goal);
      this.inbound = normalize(r);
      this.elapsed = 0;
      this.onCourse = false;
    }
    this.arrived = this.hasArrived(view, goal, dt);
    this.elapsed++;
    this.ticksLeft = 0;
    if (this.arrived) {
      return { accel: ZERO, dampRotation: true };
    }
    if (peak <= 0) {
      const coast = this.dryEstimate(view, goal, this.inbound, dt);
      this.ticksLeft = Math.max(0, coast.ticks - 1);
      return { accel: ZERO, dampRotation: true };
    }
    const exact = oneTick(view, goal, frame, dt);
    if (exact) {
      return { accel: exact, dampRotation: true };
    }
    this.ticksLeft = Infinity;
    if (!goal.via && length(sub(u, w)) > (view.availableDeltaV ?? Infinity) + tolerances(view, goal, dt).vel) {
      return { accel: ZERO, dampRotation: true };
    }
    if (!goal.via && length(u) > 0 && (dot(w, u) >= 0 || dot(r, u) <= 0)) {
      this.onCourse = true;
    }
    let offset = r;
    if (this.onCourse) {
      const axis = normalize(u);
      offset = sub(r, scale(axis, dot(r, axis)));
    }
    const distance = length(offset);
    const direction = normalize(offset);
    const stop = !goal.via && length(u) === 0;
    const transverse = Math.abs(direction.y * w.x - direction.x * w.y);
    let speed = 0;
    const reverse = scale(direction, -1);
    if (distance > tolerances(view, goal, dt).pos / 2) {
      speed = approachSpeed(distance, view, dt, reverse, stop ? transverse : 0);
    }
    // Approach on the same slew-aware curve as a stop. Hold the passage speed
    // once reached so the ship can close to the full-authority handover gate.
    if (goal.via) speed = Math.max(speed, length(u));
    let wanted = scale(direction, speed);
    if (this.onCourse) {
      wanted = add(wanted, u);
    }
    const correction = scale(sub(wanted, w), 1 / dt);
    const reach = directionalAcceleration(correction, view.heading, view.accel, view.rcsAccel);
    // Request at most the main rating when aligned; lateral correction still uses
    // the full feasible RCS/axial blend. This avoids buying routine forward thrust with jet fuel.
    let accel = clampLength(correction, Math.min(peak, reach) * FULL);
    const forward = dot(w, direction);
    const trim = view.rcsAccel * dt;
    const canPoint = view.angularAccel > 0 && view.accel > view.rcsAccel && trim > 0;
    if (stop && canPoint && forward > 0 && transverse > trim && length(correction) > length(accel))
    {
        const steady = stableCorrection(view, frame, dt, accel, speed, distance, reverse, transverse);
        if (steady)
        {
            // The present bearing already admits the reduced impulse.
            // If a single kick can arrest spin, hold that bearing while
            // trimming. Otherwise continue the turn under its rate limit.
            accel = steady;
            if (Math.abs(view.angVel) <= view.angularAccel * dt)
            {
                return { accel, targetHeading: view.heading, spin: 0, dampRotation: true };
            }
        }
    }
    // The closing-speed profile falls as the range shrinks. Within one
    // main impulse of it, with the drift inside one jet impulse, prepare
    // the braking burn even if this tick's trim points forward. Chasing
    // that trim changes the slew allowance and can reverse it every tick.
    // At the passage speed either sign of trim fits the jets. Keep the
    // braking axis through those corrections. The release range still uses
    // actual heading and spin. A large correction retains its own bearing.
    const viaTrim = goal.via && canPoint && forward >= length(u) - trim && length(accel) <= view.rcsAccel;
    // A forward kick may be large yet unreachable before we cross the
    // marker. Even at the rate cap a turn through phi costs phi/rate.
    // Keep the brake available and let the jets trim the closing speed.
    const lateTurn = stop && canPoint && forward > 0 && transverse <= trim && dot(direction, correction) > 0
        && forward * Math.abs(wrapAngle(angleOf(correction) - view.heading)) >= distance * view.turnRate;
    const stopTrim = stop && view.accel > view.rcsAccel && (length(correction) <= view.accel || lateTurn);
    if (forward > 0 && transverse <= trim && (stopTrim || viaTrim))
    {
        return { accel, targetHeading: angleOf(reverse), spin: 0, dampRotation: true };
    }
    return { accel, dampRotation: true };
  }

  clone(): VernierReactivePilot {
    const copy = new VernierReactivePilot();
    if (this.goal !== null) {
      copy.goal = copyGoal(this.goal);
    }
    copy.arrived = this.arrived;
    copy.ticksLeft = this.ticksLeft;
    copy.elapsed = this.elapsed;
    copy.inbound = { ...this.inbound };
    copy.onCourse = this.onCourse;
    copy.authority = this.authority;
    return copy;
  }
}
