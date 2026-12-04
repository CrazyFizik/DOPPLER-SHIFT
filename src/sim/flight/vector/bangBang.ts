import { add, dot, length, normalize, scale, sub, type Vec2 } from '../../vec';
import { rocketBrakeEstimate, tryRocketBrake } from '../rocketBrake';
import { fitsOneTick } from './oneTick';
import { THRUST_MARGIN, FlightPilot, clampLength, copyGoal, deadbeat, estimateCoast, goalFrame, roundingBound, sameGoal, velocityOnly, ZERO, endpointRouteVelocity, type Goal, type GoalFrame, type LegEstimate, type VectorCommand, type VectorView, atGoal } from '../flightPilot';
import { ePilotKind } from '../enums';

/** Convert the SIE endpoint to the unchanged trapezoidal moment coordinates. */
function numericalFrame(view: VectorView, goal: Goal, dt: number): GoalFrame {
  const frame = goalFrame(view, goal);
  return { ...frame, r: sub(frame.r, scale(sub(frame.u, frame.w), dt / 2)) };
}

// Two bounded double integrators, synchronized at the same arrival tick. Each axis accelerates
// to a switching velocity c, then brakes to its required final velocity. This is the 1-D
// minimum-time switching curve (Bushaw 1952), applied along and across the line to the goal.
// With a circular thrust limit both peaks must fit in one vector. Synchronizing these two
// fixed axes gives a conservative 2-D plan. It assumes an instantaneous change of thrust direction.

/** On one axis: a1 for t1 seconds, an optional switching tick, then a2 for t2 seconds. */
export interface AxisPlan {
  a1: number;
  t1: number;
  a2: number;
  t2: number;
  switchTick?: { a: number; dt: number };
}

export interface BangBangPlan {
  /** Along the line to the point, then across it. */
  e1: Vec2;
  e2: Vec2;
  axes: [AxisPlan, AxisPlan];
  ticks: number;
}

const COAST: AxisPlan = { a1: 0, t1: 0, a2: 0, t2: 0 };

/** Fastest 1-D plan with bounded acceleration. D is signed displacement, v and u are endpoint velocities. */
export function planAxis(D: number, v: number, u: number, accel: number): AxisPlan | null {
  if (D === 0 && v === u) {
    return COAST;
  }
  if (accel <= 0) {
    return null;
  }
  // The two signs select acceleration-first or braking-first. Solving the distance constraint
  // D = sign * (2c² − v² − u²) / (2a) gives two roots; keep the shortest with nonnegative times.
  // speed² = (v²+u²)/2 ± a·D takes 5 roundings, the square root halves their relative error and
  // adds one: about 3.5, so γ_4 of the speed scale bounds the error of a root.
  const tolerance = roundingBound(4) * (Math.abs(v) + Math.abs(u) + Math.sqrt(accel * Math.abs(D)));
  let best: AxisPlan | null = null;
  for (const sign of [1, -1]) {
    const speedSquared = (v * v + u * u) / 2 + sign * accel * D;
    if (speedSquared < 0) {
      continue;
    }
    const speed = Math.sqrt(speedSquared);
    for (const root of [speed, -speed]) {
      if (sign * (root - v) < -tolerance || sign * (root - u) < -tolerance) {
        continue;
      }
      let switchVelocity = root;
      if (sign * (root - v) < 0) {
        switchVelocity = v;
      } else if (sign * (root - u) < 0) {
        switchVelocity = u;
      }
      const plan = {
        a1: sign * accel,
        t1: sign * (switchVelocity - v) / accel,
        a2: -sign * accel,
        t2: sign * (switchVelocity - u) / accel,
      };
      if (best === null || plan.t1 + plan.t2 < best.t1 + best.t2) {
        best = plan;
      }
    }
  }
  return best;
}

/** Least peak acceleration for the specified arrival time. */
export function planAxisInTime(D: number, v: number, u: number, time: number): { plan: AxisPlan; a: number } {
  // Eliminating the switch velocity gives (aT)² − 2|b|aT − (u−v)² = 0 with b = 2D/T − v − u.
  const b = 2 * D / time - v - u;
  const deltaV = u - v;
  const impulse = Math.abs(b) + Math.hypot(b, deltaV);
  if (impulse === 0) {
    return { plan: COAST, a: 0 };
  }
  let sign = 1;
  if (b < 0) {
    sign = -1;
  }
  const a = impulse / time;
  const t1 = (time / 2) * (1 + sign * deltaV / impulse);
  return { plan: { a1: sign * a, t1, a2: -sign * a, t2: time - t1 }, a };
}

interface AxisState {
  distance: number;
  startVelocity: number;
  endVelocity: number;
}

function projectAxis(frame: GoalFrame, axis: Vec2): AxisState {
  return {
    distance: dot(frame.r, axis),
    startVelocity: dot(frame.w, axis),
    endVelocity: dot(frame.u, axis),
  };
}

/** Minimum peak acceleration with one constant command on each of at least two ticks. */
function gridAxisPlan(axis: AxisState, ticks: number, dt: number): AxisPlan {
  const { plan } = planAxisInTime(axis.distance, axis.startVelocity, axis.endVelocity, ticks * dt);
  if (plan.a1 === 0) {
    return plan;
  }
  const switchTime = Math.min(ticks, plan.t1 / dt);
  const before = Math.floor(switchTime);
  const fraction = switchTime - before;
  if (fraction === 0) {
    return plan;
  }
  const after = ticks - before - 1;
  // Averaging the continuous switch loses a1·dt²·f(1−f) of signed distance. Raise the
  // two peaks and adjust the middle tick to recover this distance at the same final velocity.
  const extra = 2 * plan.a1 * fraction * (1 - fraction) / (before * (before + 1) + after * (after + 1));
  const peak = plan.a1 + extra;
  const middle = plan.a1 * (2 * fraction - 1) + extra * (after - before);
  return { a1: peak, t1: before * dt, switchTick: { a: middle, dt }, a2: -peak, t2: after * dt };
}

/** Peak simultaneous thrust for a fixed-basis transfer of at least two ticks. Each axis
 * spends at most one switching tick below its peak. At N ≥ 3 the two peaks coincide on at
 * least one tick. At N = 2 the endpoints fix the two vectors and their peaks can be disjoint. */
export function bangBangPeak(frame: GoalFrame, axis: Vec2, ticks: number, dt: number): number {
  if (ticks === 2) {
    const first = deadbeat(frame, 2, dt);
    const second = sub(scale(sub(frame.u, frame.w), 1 / dt), first);
    return Math.max(length(first), length(second));
  }
  const plan = bangBangForTicks(frame, axis, ticks, dt);
  return Math.hypot(plan.axes[0].a1, plan.axes[1].a1);
}

/** Lower bound on continuous peak acceleration over a closed range of arrival times. */
function axisAccelBound(axis: AxisState, first: number, last: number): number {
  // b = 2D/T − v − u is monotone in T. Its smallest magnitude is zero if it crosses zero,
  // or the nearer endpoint otherwise. Dividing the minimum impulse by the largest T is safe.
  const start = 2 * axis.distance / first - axis.startVelocity - axis.endVelocity;
  const end = 2 * axis.distance / last - axis.startVelocity - axis.endVelocity;
  const minAbsB = Math.max(0, Math.min(start, end), -Math.max(start, end));
  return (minAbsB + Math.hypot(minAbsB, axis.endVelocity - axis.startVelocity)) / last;
}

function fastestTime(axis: AxisState, accel: number): number {
  const plan = planAxis(axis.distance, axis.startVelocity, axis.endVelocity, accel);
  if (plan === null) {
    return 0;
  }
  return plan.t1 + plan.t2;
}

export function primaryAxis(frame: GoalFrame): Vec2 {
  let direction = frame.r;
  if (length(direction) === 0) {
    direction = sub(frame.w, frame.u);
    if (length(direction) === 0) {
      return { x: 1, y: 0 };
    }
  }
  return normalize(direction);
}

/** Earliest whole tick on which both axis plans fit inside the circular thrust limit. */
export function planBangBang(frame: GoalFrame, accel: number, dt: number, e1 = primaryAxis(frame),
  minimumTicks: 1 | 2 = 1): BangBangPlan {
  const e2 = { x: -e1.y, y: e1.x };
  const along = projectAxis(frame, e1);
  const across = projectAxis(frame, e2);
  if (minimumTicks === 1 && fitsOneTick(frame, accel, dt)) {
    const push = scale(sub(frame.u, frame.w), 1 / dt);
    return {
      e1, e2, ticks: 1, axes: [
        { ...COAST, a1: dot(push, e1), t1: dt },
        { ...COAST, a1: dot(push, e2), t1: dt },
      ]
    };
  }
  if (bangBangPeak(frame, e1, 2, dt) <= accel) {
    return bangBangForTicks(frame, e1, 2, dt);
  }

  // Feasible times can form disjoint windows for a flyby. Visit the earlier interval first,
  // discarding an interval only when its acceleration lower bound exceeds the thrust limit.
  function firstFit(first: number, last: number): BangBangPlan | undefined {
    const alongBound = axisAccelBound(along, first * dt, last * dt);
    const acrossBound = axisAccelBound(across, first * dt, last * dt);
    if (Math.hypot(alongBound, acrossBound) > accel) {
      return undefined;
    }
    if (first === last) {
      const alongPlan = gridAxisPlan(along, first, dt);
      const acrossPlan = gridAxisPlan(across, first, dt);
      if (Math.hypot(alongPlan.a1, acrossPlan.a1) > accel) {
        return undefined;
      }
      return { e1, e2, axes: [alongPlan, acrossPlan], ticks: first };
    }
    const middle = Math.floor((first + last) / 2);
    const early = firstFit(first, middle);
    if (early !== undefined) {
      return early;
    }
    return firstFit(middle + 1, last);
  }

  const minTicks = Math.max(fastestTime(along, accel), fastestTime(across, accel)) / dt;
  // The analytical minimum time is a lower bound. Rounding can push it just past a whole tick, and
  // its error is relative to the speeds, not to the time, so no ulp count bounds it. Start from
  // the tick below instead: the fit test, not the bound, decides the first feasible tick.
  let first = Math.max(3, Math.floor(minTicks));
  let last = first;
  for (;;) {
    const plan = firstFit(first, last);
    if (plan !== undefined) {
      return plan;
    }
    first = last + 1;
    last *= 2;
  }
}

function firstAcceleration(plan: AxisPlan): number {
  if (plan.t1 > 0) {
    return plan.a1;
  }
  if (plan.switchTick !== undefined) {
    return plan.switchTick.a;
  }
  return plan.a2;
}

export function bangBangForTicks(frame: GoalFrame, axis: Vec2, ticks: number, dt: number): BangBangPlan {
  const across = { x: -axis.y, y: axis.x };
  return {
    e1: axis, e2: across, ticks,
    axes: [gridAxisPlan(projectAxis(frame, axis), ticks, dt), gridAxisPlan(projectAxis(frame, across), ticks, dt)],
  };
}

export function bangBangFirst(plan: BangBangPlan): Vec2 {
  return add(scale(plan.e1, firstAcceleration(plan.axes[0])), scale(plan.e2, firstAcceleration(plan.axes[1])));
}

interface Phase {
  end: number;
  accel: number;
}

function phases(plan: AxisPlan): Phase[] {
  const result = [{ end: plan.t1, accel: plan.a1 }];
  let end = plan.t1;
  if (plan.switchTick !== undefined) {
    end += plan.switchTick.dt;
    result.push({ end, accel: plan.switchTick.a });
  }
  result.push({ end: end + plan.t2, accel: plan.a2 });
  return result;
}

function accelerationAt(phases: Phase[], time: number): number {
  for (const phase of phases) {
    if (time < phase.end) {
      return phase.accel;
    }
  }
  return 0;
}

function ascending(a: number, b: number): number {
  return a - b;
}

/** Integrate |a| on intervals bounded by the switches of either axis. */
export function planDeltaV(plan: BangBangPlan): number {
  const along = phases(plan.axes[0]);
  const across = phases(plan.axes[1]);
  const times: number[] = [];
  for (const phase of along) {
    times.push(phase.end);
  }
  for (const phase of across) {
    times.push(phase.end);
  }
  times.sort(ascending);
  let deltaV = 0;
  let start = 0;
  for (const end of times) {
    if (end > start) {
      const middle = (start + end) / 2;
      const accel = Math.hypot(accelerationAt(along, middle), accelerationAt(across, middle));
      deltaV += accel * (end - start);
      start = end;
    }
  }
  return deltaV;
}

/** Pick a common whole-tick arrival for two 1-D acceleration/braking manoeuvres in the
 * initial along-track and cross-track axes. Both peaks must fit the circular thrust limit.
 * Keeping that basis makes estimates reproducible and permits terminal feedback, but other
 * bases can arrive earlier. M2 can shorten the deadline as available thrust per tonne grows. */
export class VectorBangBangPilot extends FlightPilot<VectorView, VectorCommand> {
  readonly kind = ePilotKind.BangBang;
  readonly schedulesArrival = true;

  routeVelocity(incoming: Vec2, outgoing: Vec2 | undefined, accel: number): Vec2 {
    return endpointRouteVelocity(incoming, outgoing, accel);
  }

  goal: Goal | null = null;
  arrived = false;
  ticksLeft = 0;
  /** The position is already within tolerance and only velocity correction remains. */
  private settled = false;
  /** Both axes stay fixed from planning through arrival. */
  private axes: [Vec2, Vec2] = [{ x: 1, y: 0 }, { x: 0, y: 1 }];
  private elapsed = 0;
  private previousAccel = 0;
  private braking = false;
  private brakeTicks = 0;

  /**
   * The largest full-thrust acceleration measured on this ship. Arrival tolerances scale with the
   * acceleration in play (A·dt, A·dt²); once the last powered tick empties the tank the available
   * acceleration reads zero, but that tick's scale still applies. The ship only gets lighter, so
   * the largest measured value is the last powered one.
   */
  private authority = 0;

  override hasArrived(view: VectorView, goal: Goal, dt: number): boolean {
    return atGoal({ ...view, accel: Math.max(view.accel, this.authority) }, goal, dt);
  }

  steer(view: VectorView, goal: Goal, dt: number): VectorCommand {
    this.authority = Math.max(this.authority, view.accel);
    const frame = numericalFrame(view, goal, dt);
    const newGoal = this.goal === null || !sameGoal(this.goal, goal, this.elapsed * dt);
    if (newGoal) {
      this.goal = copyGoal(goal);
      this.elapsed = 0;
      this.ticksLeft = 0;
      this.braking = false;
      this.brakeTicks = 0;
    }
    this.arrived = this.hasArrived(view, goal, dt);
    this.elapsed++;
    if (this.arrived) {
      this.ticksLeft = 0;
      return { accel: ZERO };
    }
    if (!(view.accel > 0)) {
      this.ticksLeft = Math.max(0, estimateCoast(view, goal, dt).ticks - 1);
      return { accel: ZERO };
    }
    if (newGoal || this.braking) {
      const brake = tryRocketBrake(view, goal, dt, undefined, this.brakeTicks);
      if (brake) {
        this.braking = true;
        this.brakeTicks = brake.ticks - 1;
        this.ticksLeft = 0;
        if (Number.isFinite(rocketBrakeEstimate(view, goal, dt, brake).ticks)) {
          this.ticksLeft = this.brakeTicks;
        }
        this.previousAccel = view.accel;
        this.settled = false;
        return { accel: brake.accel };
      }
      // The ship has left the straight brake, for instance after a disturbance.
      this.braking = false;
      this.brakeTicks = 0;
      this.ticksLeft = 0;
    }
    if (this.ticksLeft === 0) {
      const plan = planBangBang(frame, view.accel * (1 - THRUST_MARGIN), dt);
      this.axes = [plan.e1, plan.e2];
      this.ticksLeft = plan.ticks;
      this.settled = false;
    } else if (view.accel > this.previousAccel && this.ticksLeft > 2) {
      const limit = view.accel * (1 - THRUST_MARGIN);
      const earlier = this.ticksLeft - 1;
      if (bangBangPeak(frame, this.axes[0], earlier, dt) <= limit) {
        let candidate = earlier;
        if (earlier > 2 && bangBangPeak(frame, this.axes[0], earlier - 1, dt) <= limit) {
          candidate = planBangBang(frame, limit, dt, this.axes[0]).ticks;
        }
        const available = view.availableDeltaV;
        let funded = available === undefined || limit * candidate * dt <= available;
        if (!funded && available !== undefined) {
          let impulse = length(sub(frame.u, frame.w));
          if (candidate > 1) {
            impulse = planDeltaV(bangBangForTicks(frame, this.axes[0], candidate, dt));
          }
          funded = impulse <= available;
        }
        if (funded) {
          this.ticksLeft = candidate;
          this.settled = false;
        }
      }
    }
    this.previousAccel = view.accel;
    const ticks = this.ticksLeft;
    this.ticksLeft--;
    const steady = velocityOnly(view, goal, frame, ticks, dt, this.settled);
    this.settled = steady !== null;
    let accel: Vec2;
    if (steady !== null) {
      accel = steady;
    } else if (ticks > 2) {
      accel = bangBangFirst(bangBangForTicks(frame, this.axes[0], ticks, dt));
    } else if (ticks === 2) {
      accel = deadbeat(frame, 2, dt);
    } else {
      accel = deadbeat(frame, 1, dt);
    }
    return { accel: clampLength(accel, view.accel) };
  }

  estimate(view: VectorView, goal: Goal, dt: number, minimumTicks: 1 | 2 = 1): LegEstimate {
    if (this.hasArrived(view, goal, dt)) {
      return { ticks: 0, deltaV: 0 };
    }
    if (!(view.accel > 0)) {
      return estimateCoast(view, goal, dt);
    }
    let scheduledTicks = 0;
    if (this.braking && this.goal && sameGoal(this.goal, goal, this.elapsed * dt)) {
      scheduledTicks = this.brakeTicks;
    }
    const brake = tryRocketBrake(view, goal, dt, undefined, scheduledTicks);
    if (brake && brake.ticks >= minimumTicks) {
      return rocketBrakeEstimate(view, goal, dt, brake);
    }
    const frame = numericalFrame(view, goal, dt);
    const plan = planBangBang(frame, view.accel * (1 - THRUST_MARGIN), dt, primaryAxis(frame), minimumTicks);
    return { ticks: plan.ticks, deltaV: planDeltaV(plan) };
  }

  clone(): VectorBangBangPilot {
    const copy = new VectorBangBangPilot();
    if (this.goal !== null) {
      copy.goal = copyGoal(this.goal);
    }
    copy.arrived = this.arrived;
    copy.ticksLeft = this.ticksLeft;
    copy.brakeTicks = this.brakeTicks;
    copy.authority = this.authority;
    copy.settled = this.settled;
    copy.elapsed = this.elapsed;
    copy.previousAccel = this.previousAccel;
    copy.braking = this.braking;
    copy.axes = [{ ...this.axes[0] }, { ...this.axes[1] }];
    return copy;
  }
}
