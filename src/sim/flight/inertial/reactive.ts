import { add, angleOf, dot, fromAngle, length, normalize, scale, sub, vec, type Vec2 } from '../../vec';
import { REST_THRESHOLDS } from '../../physics/rest';
import { atGoal, clampLength, copyGoal, estimateCoast, estimatePlaneCoast, FlightPilot, goalFrame, roundingBound, sameGoal, tolerances, ZERO, type Goal, type LegEstimate, type RouteView, type VectorView } from '../flightPilot';
import { brakingSpeed, rocketBrakingDistance } from '../rocketBrake';
import { inertialAlignsAtEntry, inertialCoastTicks } from './actuator';
import { TerminalImpulse } from '../TerminalImpulse';
import type { InertialCommand, InertialView } from './dynamics';
import { inertialBrakeEstimate, inertialRocketBrake } from './rocketBrake';
import { ePilotKind } from '../enums';

const full = 1 - roundingBound(4);
const coast: InertialCommand = { accel: ZERO, dampRotation: true };
type Observed = VectorView & Partial<InertialView>;

/** Time for a rest-to-rest yaw through an unsigned angle, with torque and rate caps. */
function yawTime(angle: number, rate: number, alpha: number): number {
  if (angle === 0) {
    return 0;
  }
  if (!(rate > 0 && alpha > 0)) {
    return Infinity;
  }
  if (angle < rate * rate / alpha) {
    return 2 * Math.sqrt(angle / alpha);
  }
  return angle / rate + rate / alpha;
}

/** Price complete dark SIE steps until the current nose can supply this fixed bearing. */
function slewTicks(view: Observed, direction: Vec2, dt: number): number {
  if (view.heading === undefined || view.angularAccel === undefined || view.turnRate === undefined) {
    return 0;
  }
  return inertialCoastTicks({
    heading: view.heading, angVel: view.angVel ?? 0,
    angularAccel: view.angularAccel, turnRate: view.turnRate,
  }, angleOf(direction), 0, dt);
}

function brakeRange(speed: number, view: Observed, backward: Vec2, dt: number): number {
  const turn = slewTicks(view, backward, dt) * dt;
  if (view.exhaustVelocity !== undefined) {
    return speed * turn + rocketBrakingDistance(speed, view.accel, view.exhaustVelocity, 0, dt);
  }
  return speed * (turn + speed / (2 * view.accel));
}

/** A fixed-axis correction waits for entry alignment; slewing must not create side thrust. */
function pointAndFire(view: InertialView, push: Vec2, dt: number): InertialCommand {
  if (length(push) === 0) {
    return coast;
  }
  if (!inertialAlignsAtEntry(view, angleOf(push), 0, 0, dt)) {
    return { accel: push, spin: 0, ticks: 1 };
  }
  return { accel: push, spin: 0 };
}

/** Track a changing bearing with the useful component along the actual entry nose.
 * Pointing and the current impulse are independent; the next bearing cannot supply this impulse. */
function track(view: InertialView, push: Vec2): InertialCommand {
  const size = length(push);
  if (size === 0) {
    return coast;
  }
  const nose = fromAngle(view.heading);
  const useful = Math.max(0, dot(nose, push));
  return { accel: scale(nose, useful), targetHeading: angleOf(push) };
}

/** Settle one coordinate with the real axial nozzle. During the coast window point retrograde.
 * Finishing one component before commanding the next keeps their bearings physically reachable. */
function settle(view: InertialView, axis: Vec2, error: number, velocity: number, hold: number, dt: number): InertialCommand {
  const a = full * view.accel;
  function bounded(push: number): Vec2 {
    return scale(axis, Math.max(-a, Math.min(a, push)));
  }
  if (Math.abs(error) <= hold) {
    return pointAndFire(view, bounded(-velocity / dt), dt);
  }
  const first = error / (dt * dt) - velocity / dt;
  const last = -velocity / dt - first;
  if (Math.max(Math.abs(first), Math.abs(last)) <= a && first * last >= 0) {
    return pointAndFire(view, scale(axis, first), dt);
  }
  let sign = Math.sign(error);
  if (!sign) {
    sign = 1;
  }
  const r = sign * error;
  const v = sign * velocity;
  const ahead = scale(axis, sign);
  const back = scale(axis, -sign);
  const brake = brakingSpeed(r, a, dt, slewTicks(view, back, dt));
  if (v > brake) {
    return pointAndFire(view, bounded(sign * (brake - v) / dt), dt);
  }
  const flip = inertialCoastTicks({ ...view, heading: 0, angVel: 0 }, Math.PI, 0, dt);
  const accelerate = brakingSpeed(r, a, dt, slewTicks(view, ahead, dt) + flip);
  if (v < accelerate) {
    return pointAndFire(view, bounded(sign * (accelerate - v) / dt), dt);
  }
  return { accel: back, spin: 0, ticks: 1 };
}

/** Current-state point/course guidance for the SIE axial plant, without a planned arrival horizon.
 * A braking curve reserves dark slews; fixed-axis terminal corrections wait for entry alignment,
 * while changing-bearing approach corrections project onto the actual nose. The retained half-
 * authority approach and sequential terminal axes trade minimum time for affordable feedback.
 * Inner waypoints are reactive anchors, not certified position/velocity endpoints. */
export class InertialReactivePilot extends FlightPilot<InertialView, InertialCommand> {
  readonly kind = ePilotKind.Reactive;
  override readonly schedulesArrival = false;
  goal: Goal | null = null;
  ticksLeft = 0;
  arrived = false;
  private elapsed = 0;
  private authority = 0;
  private inbound = ZERO;
  private slowing = false;
  private onCourse = false;
  private terminal: Vec2 | null = null;
  private brakeWait?: number;
  private brakeTicks = 0;

  override routeVelocity(incoming: Vec2, outgoing: Vec2 | undefined, accel: number, view?: Partial<RouteView>): Vec2 {
    const entry = normalize(incoming);
    if (!outgoing) {
      return scale(entry, Math.sqrt(accel * length(incoming)));
    }
    const exit = normalize(outgoing);
    const bisector = scale(add(entry, exit), 0.5);
    const cosine = length(bisector);
    const budget = Math.min(length(incoming), length(outgoing)) * cosine * cosine;
    if (cosine <= roundingBound(4) || budget === 0 || accel <= 0) {
      return ZERO;
    }
    const angle = Math.atan2(Math.abs(entry.x * exit.y - entry.y * exit.x), dot(entry, exit));
    let time = 0;
    if (view?.turnRate !== undefined && view.angularAccel !== undefined) {
      time = yawTime(angle, view.turnRate, view.angularAccel);
    }
    // v²/a + t_yaw·v = L cos²(theta/2). Freeze this speed at entry to the current leg.
    const speed = 2 * budget / (Math.hypot(time, 2 * Math.sqrt(budget / accel)) + time);
    return scale(bisector, speed / cosine);
  }

  override hasArrived(view: Observed, goal: Goal, dt: number): boolean {
    const seen = { ...view, accel: Math.max(view.accel, this.authority) };
    const { r, w, u } = goalFrame(view, goal);
    if (length(u) === 0 && !(goal.via && goal.ballisticVia)) {
      return atGoal(seen, goal, dt);
    }
    const tol = tolerances(seen, goal, dt);
    if (!goal.via) {
      const axis = normalize(u);
      return Math.abs(r.x * axis.y - r.y * axis.x) <= tol.pos && length(sub(w, u)) <= tol.vel;
    }
    const d = length(r);
    if (d <= tol.pos) {
      return true;
    }
    // A short leg can fit inside the displacement of the very first powered tick.
    // Its marker was crossed between measurements if it lies on that swept segment.
    const speed = length(w);
    if (view.accel > 0 && this.goal && sameGoal(this.goal, goal, this.elapsed * dt) &&
        dot(r, w) < 0 && d <= speed * dt && Math.abs(r.x * w.y - r.y * w.x) <= tol.pos * speed) {
      return true;
    }
    if (view.accel <= 0) {
      return this.goal !== null && sameGoal(this.goal, goal, this.elapsed * dt) && dot(r, this.inbound) <= 0;
    }
    // Naev-style queue handoff from the measured closing speed, including the drift while slewing.
    const closing = dot(r, w) / d;
    return closing > 0 && d <= brakeRange(closing, view, scale(w, -1), dt);
  }

  steer(view: InertialView, goal: Goal, dt: number): InertialCommand {
    const { r, w, u } = goalFrame(view, goal);
    const exit = length(u);
    this.authority = Math.max(this.authority, view.accel);
    const fresh = !this.goal || !sameGoal(this.goal, goal, this.elapsed * dt);
    if (fresh) {
      this.goal = copyGoal(goal);
      this.elapsed = 0;
      this.inbound = normalize(r);
      this.slowing = false;
      this.onCourse = false;
      this.terminal = null;
      this.brakeWait = undefined;
      this.brakeTicks = 0;
    }
    this.arrived = this.hasArrived(view, goal, dt);
    this.elapsed++;
    if (this.arrived) {
      this.ticksLeft = 0;
      return coast;
    }
    if (view.accel <= 0) {
      const drift = this.dryEstimate(view, goal, this.inbound, dt);
      this.ticksLeft = Math.max(0, drift.ticks - 1);
      return coast;
    }
    if (exit === 0 && (fresh || this.brakeWait !== undefined)) {
      const brake = inertialRocketBrake(view, goal, dt, this.brakeWait, this.brakeTicks);
      if (brake) {
        this.brakeWait = Math.max(0, brake.ticksBeforeBurn - 1);
        this.brakeTicks = brake.ticks - 1;
        this.ticksLeft = 0;
        if (Number.isFinite(inertialBrakeEstimate(view, goal, dt, brake).ticks)) {
          this.ticksLeft = this.brakeTicks;
        }
        return { accel: brake.accel, spin: 0, ticks: brake.ticksBeforeBurn };
      }
      this.brakeWait = undefined;
    }
    this.ticksLeft = Infinity;
    if (!goal.via && exit > 0 && (dot(w, u) >= 0 || dot(r, u) <= 0)) {
      this.onCourse = true;
    }
    let axis: Vec2;
    let offset: Vec2;
    if (this.onCourse) {
      axis = normalize(u);
      offset = sub(r, scale(axis, dot(r, axis)));
    } else {
      axis = normalize(r);
      offset = r;
    }
    const range = length(offset);
    const tol = tolerances(view, goal, dt);
    // A last reachable impulse can already meet both tolerances, even when rounding
    // puts its end just past the target. Avoid slewing 180 degrees for that residual.
    const speedDebt = length(w);
    if (exit === 0 && speedDebt > 0) {
      const push = TerminalImpulse.Inertial(view, goal, dt);
      if (push) return { accel: push };
    }
    const flip = yawTime(Math.PI, view.turnRate, view.angularAccel);
    const via = goal.via && exit > 0;
    const straight = Math.abs(axis.x * w.y - axis.y * w.x) <= tol.vel / 2;
    // An already straight course has no lateral coordinate to capture. Acquire its
    // velocity on that fixed axis instead of creating a lateral excursion during yaw.
    if (this.onCourse && range <= tol.pos && straight) {
      return pointAndFire(view, clampLength(scale(sub(u, w), 1 / dt), view.accel * full), dt);
    }
    const trimRange = flip * (length(w) + view.accel * flip);
    // Keep building forward speed through the corner. Capturing the lateral coordinate
    // alone while headway is still near zero would take the ship out and back on one line.
    const canTrim = !exit || (this.onCourse && dot(w, axis) >= exit - view.accel * flip);
    // Once both components are at rest, take the remaining error on a
    // fresh axis. A tiny projection on the old line may be unresolvable.
    const atRest = !exit && speedDebt === 0;
    if (!via && canTrim && (!this.terminal || atRest) && (range <= trimRange || straight)) {
      if (!this.onCourse && length(w) > 0) {
        this.terminal = normalize(w);
      } else {
        this.terminal = axis;
      }
    }
    if (this.terminal) {
      const line = this.terminal;
      const normal = vec(-line.y, line.x);
      const cross = dot(r, normal);
      const drift = dot(w, normal);
      if (this.onCourse && (Math.abs(cross) > tol.pos / 3 || Math.abs(drift) > tol.vel / 3)) {
        return settle(view, normal, cross, drift, tol.pos / 4, dt);
      }
      if (this.onCourse) {
        return pointAndFire(view, clampLength(scale(line, dot(sub(u, w), line) / dt), view.accel * full), dt);
      }
      // Brake the active momentum first. With the other component initially at rest
      // a lateral correction cannot carry the ship beyond the final braking point.
      const along = dot(r, line);
      const forward = dot(w, line);
      // Arrest the first axis before spending a slew and a burn on the second.
      if (Math.abs(along) > tol.pos / 3 || Math.abs(forward) > Math.min(tol.vel / 3, REST_THRESHOLDS.linearSpeed)) {
        return settle(view, line, along, forward, tol.pos / 4, dt);
      }
      return settle(view, normal, cross, drift, tol.pos / 4, dt);
    }
    const brake = view.accel / 2;
    let speed = brakingSpeed(range, brake, dt);
    if (via) {
      // A changing nose must not move the speed envelope under the ship while it slews.
      // Use the length of the earliest nominal gate (a full flip), then switch on the
      // measured, current-heading braking distance in hasArrived.
      let brakeOnly: number;
      if (view.exhaustVelocity === undefined) {
        brakeOnly = exit * exit / (2 * view.accel);
      } else {
        brakeOnly = rocketBrakingDistance(exit, view.accel, view.exhaustVelocity, 0, dt);
      }
      const gate = brakeOnly + exit * flip;
      // On a straight entry the nose can turn once and keep braking. Match the
      // required energy loss over the measured distance still available after slew.
      // Reversing thrust at every tiny speed error would initiate another long yaw.
      const lateralRange = r.x * this.inbound.y - r.y * this.inbound.x;
      const lateralSpeed = w.x * this.inbound.y - w.y * this.inbound.x;
      if (Math.abs(lateralRange) <= tol.pos && Math.abs(lateralSpeed) <= tol.vel) {
        const closing = dot(w, this.inbound);
        const remaining = Math.max(0, range - gate);
        const backward = scale(this.inbound, -1);
        if (!this.slowing) {
          const lead = closing * (flip + dt);
          const peak = Math.sqrt(exit * exit + 2 * brake * Math.max(0, remaining - lead));
          if (closing + view.accel * dt < peak) {
            return pointAndFire(view, scale(this.inbound, view.accel * full), dt);
          }
          if (closing < exit - tol.vel) {
            return pointAndFire(view, scale(this.inbound, Math.min(view.accel * full, (exit - closing) / dt)), dt);
          }
          this.slowing = true;
        }
        // Use the same passage interval from either side. A final rounding
        // above exit speed must not spend an entire tick facing aft.
        if (closing > exit + tol.vel) {
          const usable = remaining - closing * slewTicks(view, backward, dt) * dt;
          let needed = view.accel;
          if (usable > 0) {
            needed = (closing - exit) * (closing + exit) / (2 * usable);
          }
          return pointAndFire(view, scale(backward, Math.min(view.accel * full, needed, (closing - exit) / dt)), dt);
        }
        const bisector = normalize(u);
        const outgoing = sub(scale(bisector, 2 * dot(this.inbound, bisector)), this.inbound);
        return { accel: outgoing, ticks: 1, spin: 0 };
      }
      this.slowing = false;
      speed = Math.sqrt(exit * exit + 2 * brake * Math.max(0, range - gate));
      if (range <= gate && length(sub(w, scale(axis, exit))) <= tol.vel) {
        // The pass-velocity direction bisects the two legs. Reflect the incoming ray
        // about it to ready the single nozzle for the next leg while coasting to the gate.
        const bisector = normalize(u);
        const outgoing = sub(scale(bisector, 2 * dot(this.inbound, bisector)), this.inbound);
        return { accel: outgoing, ticks: 1, spin: 0 };
      }
    }
    let wanted = scale(normalize(offset), speed);
    if (this.onCourse) {
      wanted = add(wanted, u);
    }
    return track(view, clampLength(scale(sub(wanted, w), 1 / dt), view.accel * full));
  }

  private dryEstimate(view: VectorView, goal: Goal, inbound: Vec2, dt: number): LegEstimate {
    if (goal.via && (goal.ballisticVia || length(goalFrame(view, goal).u) > 0)) {
      return estimatePlaneCoast(view, goal, inbound, dt);
    }
    return estimateCoast(view, goal, dt);
  }

  estimate(view: InertialView, goal: Goal, dt: number): LegEstimate {
    if (this.hasArrived(view, goal, dt)) {
      return { ticks: 0, deltaV: 0 };
    }
    const same = this.goal !== null && sameGoal(this.goal, goal, this.elapsed * dt);
    if (view.accel <= 0) {
      let inbound = this.inbound;
      if (!same) {
        inbound = normalize(sub(goal.pos, view.pos));
      }
      return this.dryEstimate(view, goal, inbound, dt);
    }
    if (length(goalFrame(view, goal).u) === 0)
    {
        const single = TerminalImpulse.Inertial(view, goal, dt);
        if (single) return { ticks: 1, deltaV: length(single) * dt };
    }
    if ((!same || this.brakeWait !== undefined) && length(goalFrame(view, goal).u) === 0) {
      let wait: number | undefined;
      let ticks = 0;
      if (same) {
        wait = this.brakeWait;
        ticks = this.brakeTicks;
      }
      const brake = inertialRocketBrake(view, goal, dt, wait, ticks);
      if (brake) {
        return inertialBrakeEstimate(view, goal, dt, brake);
      }
    }
    return { ticks: Infinity, deltaV: Infinity };
  }

  clone(): InertialReactivePilot {
    const copy = new InertialReactivePilot();
    if (this.goal) {
      copy.goal = copyGoal(this.goal);
    }
    copy.elapsed = this.elapsed;
    copy.arrived = this.arrived;
    copy.ticksLeft = this.ticksLeft;
    copy.authority = this.authority;
    copy.inbound = { ...this.inbound };
    copy.slowing = this.slowing;
    copy.onCourse = this.onCourse;
    if (this.terminal) {
      copy.terminal = { ...this.terminal };
    }
    copy.brakeWait = this.brakeWait;
    copy.brakeTicks = this.brakeTicks;
    return copy;
  }
}
