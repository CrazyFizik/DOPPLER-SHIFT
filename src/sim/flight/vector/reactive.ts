import { add, dot, length, normalize, scale, sub, type Vec2 } from '../../vec';
import { FlightPilot, atGoal, clampLength, copyGoal, estimateCoast, estimatePlaneCoast, goalFrame, roundingBound, sameGoal, tolerances, ZERO, type Goal, type GoalFrame, type LegEstimate, type VectorCommand, type VectorView } from '../flightPilot';
import { rocketBrakeEstimate, tryRocketBrake } from '../rocketBrake';
import { ePilotKind } from '../enums';

// Reserve half the acceleration for correcting the measured velocity vector while following
// the speed envelope. A gate uses the full available brake, as in Naev's autonav.
const PROFILE_FRACTION = 0.5;
const FULL = 1 - roundingBound(4);

function stoppingDistance(speed: number, view: VectorView, dt: number): number {
  // Under SIE, full braking kicks leave speeds v-Ah, v-2Ah, ...; the final fractional
  // kick leaves zero speed and adds no displacement. This is exact for fixed authority.
  // M2 uses its measured entry authority conservatively: subsequent mass loss only helps.
  const impulse = view.accel * dt;
  const ticks = Math.max(1, Math.ceil(speed / impulse));
  return dt * (ticks - 1) * (speed - impulse * ticks / 2);
}

// Solve d = v²/(2b) + v·dt. Near the target the one-tick reserve smoothly
// reduces the closing speed to a fraction the next tick can actually remove. This is a
// conservative speed envelope, not a position quadrature: pursue commands the next velocity
// directly through (desired-w)/dt, matching the SIE velocity kick without a frame correction.
function targetClosingSpeed(distance: number, b: number, dt: number): number {
  return 2 * b * distance / (Math.sqrt((b * dt) ** 2 + 2 * b * distance) + b * dt);
}

function pursue(frame: GoalFrame, view: VectorView, goal: Goal, dt: number, onCourse: boolean, hold: number): Vec2 {
  const { r, w, u } = frame;
  let axis = ZERO;
  let offset = r;
  if (onCourse) {
    axis = normalize(u);
    offset = sub(r, scale(axis, dot(r, axis)));
  }
  const distance = length(offset);
  const brake = PROFILE_FRACTION * view.accel;
  let desiredSpeed = 0;
  if (goal.via && length(u) > 0) {
    const entrySpeed = length(u);
    const distanceToGate = Math.max(0, distance - stoppingDistance(entrySpeed, view, dt));
    desiredSpeed = Math.sqrt(entrySpeed * entrySpeed + 2 * brake * distanceToGate);
  } else if (distance > hold) {
    desiredSpeed = targetClosingSpeed(distance, brake, dt);
  }
  let desired = scale(normalize(offset), desiredSpeed);
  if (onCourse) {
    desired = add(desired, u);
  }
  const correction = scale(sub(desired, w), 1 / dt);
  const full = view.accel * FULL;
  if (!onCourse) {
    return clampLength(correction, full);
  }

  // Pioneer also allocates thrust to kill lateral drift. Give the normal axis at most
  // a 45-degree share so the ship still gains speed while it captures the outgoing line.
  const forward = dot(correction, axis);
  const lateral = clampLength(sub(correction, scale(axis, forward)), full / Math.SQRT2);
  const budget = Math.sqrt(Math.max(0, full * full - dot(lateral, lateral)));
  return add(lateral, scale(axis, Math.max(-budget, Math.min(budget, forward))));
}

/** Online measured-velocity guidance for the free-vector M1/M2 actuators.
 * STOP and formation orders acquire a point and velocity; VIA hands off on the
 * closing braking gate; COURSE acquires the outgoing line and velocity upstream.
 * A local braking-speed envelope supplies the next velocity correction without
 * searching a future trajectory. The retained half-authority speed envelope and
 * bounded lateral share favor correction capacity, not globally fastest arrival.
 * Finite ETA is reported only for a reachable dry coast or a funded equal-impulse
 * STOP. Other powered routes remain unscheduled; ordinary waypoint estimates in
 * the scheduled pilots have a different contract from this STOP certificate. */
export class VectorReactivePilot extends FlightPilot<VectorView, VectorCommand> {
  readonly kind = ePilotKind.Reactive;
  override readonly schedulesArrival = false;
  goal: Goal | null = null;
  arrived = false;
  ticksLeft = 0;
  private elapsed = 0;
  private inbound: Vec2 = ZERO;
  private onCourse = false;
  private braking = false;
  private brakeTicks = 0;
  // Preserve numerical arrival tolerances across the last funded tick.
  private authority = 0;

  override routeVelocity(incoming: Vec2, outgoing: Vec2 | undefined, accel: number): Vec2 {
    const entry = normalize(incoming);
    if (!outgoing) {
      return scale(entry, Math.sqrt(accel * length(incoming)));
    }
    const bisector = scale(add(entry, normalize(outgoing)), 0.5);
    // A full reversal stops at A.
    if (length(bisector) <= roundingBound(4)) {
      return ZERO;
    }
    return scale(bisector, Math.sqrt(accel * Math.min(length(incoming), length(outgoing))));
  }

  override hasArrived(view: VectorView, goal: Goal, dt: number): boolean {
    const seen = { ...view, accel: Math.max(this.authority, view.accel) };
    const { r, w, u } = goalFrame(view, goal);
    if (length(u) === 0 && !(goal.via && goal.ballisticVia)) {
      return atGoal(seen, goal, dt);
    }
    const tol = tolerances(seen, goal, dt);
    if (goal.via) {
      const distance = length(r);
      if (distance <= tol.pos) {
        return true;
      }
      if (view.accel <= 0) {
        // Without thrust the only reachable handoff is a ballistic plane crossing.
        return this.goal !== null && sameGoal(this.goal, goal, this.elapsed * dt) && dot(r, this.inbound) <= 0;
      }
      const closing = dot(w, r) / distance;
      return closing > 0 && distance <= stoppingDistance(closing, view, dt);
    }
    const axis = normalize(u);
    return Math.abs(r.x * axis.y - r.y * axis.x) <= tol.pos && length(sub(w, u)) <= tol.vel;
  }

  steer(view: VectorView, goal: Goal, dt: number): VectorCommand {
    const frame = goalFrame(view, goal);
    this.authority = Math.max(this.authority, view.accel);
    if (!this.goal || !sameGoal(this.goal, goal, this.elapsed * dt)) {
      this.goal = copyGoal(goal);
      this.inbound = normalize(frame.r);
      this.elapsed = 0;
      this.onCourse = false;
      this.braking = length(frame.u) === 0;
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
      const brake = tryRocketBrake(view, goal, dt, undefined, this.brakeTicks);
      if (brake) {
        this.brakeTicks = brake.ticks - 1;
        this.ticksLeft = 0;
        if (Number.isFinite(rocketBrakeEstimate(view, goal, dt, brake).ticks)) {
          this.ticksLeft = this.brakeTicks;
        }
        return { accel: brake.accel };
      }
      this.braking = false;
      this.brakeTicks = 0;
    }
    this.ticksLeft = Infinity;
    if (!goal.via && length(frame.u) > 0 && (dot(frame.w, frame.u) >= 0 || dot(frame.r, frame.u) <= 0)) {
      this.onCourse = true;
    }
    const hold = tolerances(view, goal, dt).pos / 2;
    return { accel: pursue(frame, view, goal, dt, this.onCourse, hold) };
  }

  private dryEstimate(view: VectorView, goal: Goal, inbound: Vec2, dt: number): LegEstimate {
    if (goal.via && (goal.ballisticVia || length(goalFrame(view, goal).u) > 0)) {
      return estimatePlaneCoast(view, goal, inbound, dt);
    }
    return estimateCoast(view, goal, dt);
  }

  estimate(view: VectorView, goal: Goal, dt: number): LegEstimate {
    if (this.hasArrived(view, goal, dt)) {
      return { ticks: 0, deltaV: 0 };
    }
    const same = this.goal !== null && sameGoal(this.goal, goal, this.elapsed * dt);
    const frame = goalFrame(view, goal);
    let inbound = normalize(frame.r);
    if (same) {
      inbound = this.inbound;
    }
    if (view.accel <= 0) {
      return this.dryEstimate(view, goal, inbound, dt);
    }
    if (length(frame.u) === 0 && (!same || this.braking)) {
      let scheduled = 0;
      if (same) {
        scheduled = this.brakeTicks;
      }
      const brake = tryRocketBrake(view, goal, dt, undefined, scheduled);
      if (brake) {
        return rocketBrakeEstimate(view, goal, dt, brake);
      }
    }
    return { ticks: Infinity, deltaV: Infinity };
  }

  clone(): VectorReactivePilot {
    const copy = new VectorReactivePilot();
    if (this.goal !== null) {
      copy.goal = copyGoal(this.goal);
    }
    copy.arrived = this.arrived;
    copy.ticksLeft = this.ticksLeft;
    copy.brakeTicks = this.brakeTicks;
    copy.elapsed = this.elapsed;
    copy.inbound = { ...this.inbound };
    copy.onCourse = this.onCourse;
    copy.braking = this.braking;
    copy.authority = this.authority;
    return copy;
  }
}
