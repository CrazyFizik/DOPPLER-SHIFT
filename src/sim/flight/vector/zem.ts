import { add, dot, length, scale, sub, type Vec2 } from '../../vec';
import { rocketBrakeEstimate, tryRocketBrake } from '../rocketBrake';
import { fitsOneTick } from './oneTick';
import { clampLength, copyGoal, deadbeat, estimateCoast, FlightPilot, goalFrame, sameGoal, roundingBound, THRUST_MARGIN, velocityOnly, ZERO, endpointRouteVelocity, type Goal, type GoalFrame, type LegEstimate, type VectorCommand, type VectorView, atGoal } from '../flightPilot';
import { ePilotKind } from '../enums';

/** Convert the SIE endpoint to the unchanged trapezoidal moment coordinates. */
function numericalFrame(view: VectorView, goal: Goal, dt: number): GoalFrame {
  const frame = goalFrame(view, goal);
  return { ...frame, r: sub(frame.r, scale(sub(frame.u, frame.w), dt / 2)) };
}

// A constant acceleration on each tick, affine in the tick index, is the minimum-effort
// solution for a fixed arrival tick N. For T = N*dt, integrating its velocity and position gives
// a_mean = (u-w)/T and a_first,last = a_mean ± 6*(r - (w+u)*T/2)/(T*(T+dt)).
// The norm is convex along the profile, so only those two endpoints need a thrust check.
export function zemProfile(frame: GoalFrame, ticks: number, dt: number) {
  const time = ticks * dt;
  const mean = scale(sub(frame.u, frame.w), 1 / time);
  const miss = sub(frame.r, scale(add(frame.w, frame.u), time / 2));
  const swing = scale(miss, 6 / (time * (time + dt)));
  return { first: add(mean, swing), last: sub(mean, swing) };
}

function fitsProfile(frame: GoalFrame, ticks: number, dt: number, limit: number): boolean {
  const acceleration = zemProfile(frame, ticks, dt);
  return length(acceleration.first) <= limit && length(acceleration.last) <= limit;
}

// Each endpoint has the form (b*T+c)/(T*(T+dt)). It fits if
// H(T) = radius(T)² - |b*T+c|² >= 0. H can change sign more than once.
// The ideal radius is A*T*(T+dt). Roundoff in b*T+c is bounded by γ_8 of (|b|*T+|c|), which
// matters at exact full thrust when two large terms nearly cancel: b = (u-w) ± 3(u+w) carries 3
// roundings, T = tick*dt one, the product and the sum one each, the length one, and c's own
// 3 roundings (c = (u-w)*dt ± 6r) are of the same operand scale: at most 8 along any chain.
// The resulting radius is quadratic with positive coefficients. Consequently
// H''/2 = radius'² + 2*A*radius - |b|² increases for T > 0.
// Hence H' is monotone on either side of a curvature sign change. Bracket its roots between
// adjacent integer ticks to split H into monotone ranges without sampling past a window.
class EndpointLimit {
  private readonly b: Vec2;
  private readonly c: Vec2;
  private readonly limit: number;
  private readonly dt: number;
  private readonly linear: number;
  private readonly constant: number;

  constructor(b: Vec2, c: Vec2, limit: number, dt: number) {
    this.b = b;
    this.c = c;
    this.limit = limit;
    this.dt = dt;
    const rounding = roundingBound(8);
    this.linear = limit * dt + rounding * length(b);
    this.constant = rounding * length(c);
  }

  private radius(time: number): number {
    return (this.limit * time + this.linear) * time + this.constant;
  }

  fits(tick: number): boolean {
    const time = tick * this.dt;
    const numerator = add(scale(this.b, time), this.c);
    return length(numerator) <= this.radius(time);
  }

  private slope(tick: number): number {
    const time = tick * this.dt;
    const numerator = add(scale(this.b, time), this.c);
    return this.radius(time) * (2 * this.limit * time + this.linear) - dot(this.b, numerator);
  }

  private curvature(tick: number): number {
    const time = tick * this.dt;
    const slope = 2 * this.limit * time + this.linear;
    return slope * slope + 2 * this.limit * this.radius(time) - dot(this.b, this.b);
  }

  private addTurningPoint(low: number, high: number, cuts: Set<number>): void {
    const rising = this.slope(low) >= 0;
    if ((this.slope(high) >= 0) === rising) {
      return;
    }
    while (high - low > 1) {
      const mid = low + Math.floor((high - low) / 2);
      if ((this.slope(mid) >= 0) === rising) {
        low = mid;
      } else {
        high = mid;
      }
    }
    cuts.add(low);
    cuts.add(high);
  }

  addMonotoneBounds(first: number, last: number, cuts: Set<number>): void {
    if (this.curvature(first) >= 0 || this.curvature(last) <= 0) {
      this.addTurningPoint(first, last, cuts);
      return;
    }
    let before = first;
    let after = last;
    while (after - before > 1) {
      const mid = before + Math.floor((after - before) / 2);
      if (this.curvature(mid) < 0) {
        before = mid;
      } else {
        after = mid;
      }
    }
    cuts.add(before);
    cuts.add(after);
    this.addTurningPoint(first, before, cuts);
    this.addTurningPoint(after, last, cuts);
  }

  firstFit(low: number, high: number): number {
    if (this.fits(low)) {
      return low;
    }
    if (!this.fits(high)) {
      return Infinity;
    }
    while (high - low > 1) {
      const mid = low + Math.floor((high - low) / 2);
      if (this.fits(mid)) {
        high = mid;
      } else {
        low = mid;
      }
    }
    return high;
  }
}

function ascending(left: number, right: number): number {
  return left - right;
}

function arrivalTicks(frame: GoalFrame, from: number, dt: number, acceleration: number): number {
  const limit = acceleration * (1 - THRUST_MARGIN);
  const change = sub(frame.u, frame.w);
  const sum = add(frame.u, frame.w);
  if (from <= 1 && fitsOneTick(frame, limit, dt)) {
    return 1;
  }
  const first = Math.max(2, from);
  if (!Number.isSafeInteger(first)) {
    return Infinity;
  }
  // Both endpoints are bounded by (|u-w|+3|w+u|)/T + 6|r|/T².
  // The following upper bound supplies a fitting tick even for a very long leg.
  const timeBound = (length(change) + 3 * length(sum)) / limit + Math.sqrt(6 * length(frame.r) / limit);
  const last = Math.min(Number.MAX_SAFE_INTEGER, Math.max(first, Math.ceil(timeBound / dt) + 1));
  const tripleSum = scale(sum, 3);
  const changePerTick = scale(change, dt);
  const sixDisplacements = scale(frame.r, 6);
  const start = new EndpointLimit(sub(change, tripleSum), add(changePerTick, sixDisplacements), limit, dt);
  const end = new EndpointLimit(add(change, tripleSum), sub(changePerTick, sixDisplacements), limit, dt);
  const cuts = new Set([first, last]);
  start.addMonotoneBounds(first, last, cuts);
  end.addMonotoneBounds(first, last, cuts);
  const bounds = Array.from(cuts).sort(ascending);
  let low = first;
  for (const high of bounds) {
    const candidate = Math.max(start.firstFit(low, high), end.firstFit(low, high));
    if (candidate <= high && start.fits(candidate) && end.fits(candidate)) {
      return candidate;
    }
    low = high;
  }
  return Infinity;
}

// Pure profile feasibility search; callers own their arrival policy and controller state.
export { arrivalTicks as zemArrivalTicks };

// Numerical work budget for the diagnostic impulse estimate, independent of guidance.
// 64 bounds its cost; it is not a physical constant or a relative-error guarantee.
const DELTA_V_BLOCK_LIMIT = 64;

// Each block's trapezoid bounds the sum of the discrete impulse magnitudes by convexity.
// The estimate is exact on straight, non-reversing burns.
export function estimatedDeltaV(frame: GoalFrame, ticks: number, dt: number): number {
  if (ticks === 1) {
    return length(sub(frame.u, frame.w));
  }
  const plan = zemProfile(frame, ticks, dt);
  const step = scale(sub(plan.last, plan.first), 1 / (ticks - 1));
  const block = Math.ceil(ticks / DELTA_V_BLOCK_LIMIT);
  let deltaV = 0;
  for (let first = 0; first < ticks; first += block) {
    const count = Math.min(block, ticks - first);
    const a = add(plan.first, scale(step, first));
    const b = add(plan.first, scale(step, first + count - 1));
    deltaV += count * dt * (length(a) + length(b)) / 2;
  }
  return deltaV;
}

/** For a constant-velocity waypoint and a freely aimed drive, minimise Σ|a_k|² at a fixed
 * arrival tick. Search the affine command's two endpoint magnitudes for the first feasible
 * tick. Recompute feedback from measured position and velocity; M2 may shorten its deadline
 * when the lighter hull can afford it. The objective measures squared effort, not tank draw. */
export class VectorZemPilot extends FlightPilot<VectorView, VectorCommand> {
  readonly kind = ePilotKind.Zem;
  readonly schedulesArrival = true;

  routeVelocity(incoming: Vec2, outgoing: Vec2 | undefined, accel: number): Vec2 {
    return endpointRouteVelocity(incoming, outgoing, accel);
  }

  goal: Goal | null = null;
  arrived = false;
  ticksLeft = 0;
  retimes = 0;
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
    let newGoal = true;
    if (this.goal !== null) {
      newGoal = !sameGoal(this.goal, goal, this.elapsed * dt);
    }
    if (newGoal) {
      this.goal = copyGoal(goal);
      this.ticksLeft = 0;
      this.elapsed = 0;
      this.retimes = 0;
      this.braking = false;
      this.brakeTicks = 0;
    }
    this.arrived = this.hasArrived(view, goal, dt);
    this.elapsed++;
    if (this.arrived) {
      this.ticksLeft = 0;
      return { accel: ZERO };
    }
    if (view.accel <= 0) {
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
        return { accel: brake.accel };
      }
      this.braking = false;
      this.brakeTicks = 0;
      this.ticksLeft = 0;
    }
    const frame = numericalFrame(view, goal, dt);
    if (this.ticksLeft === 0) {
      this.ticksLeft = arrivalTicks(frame, 1, dt, view.accel);
    } else if (view.accel > this.previousAccel && this.ticksLeft > 2) {
      // Try the neighbouring whole-tick deadline with the authority measured this tick.
      // On a normal burn changing mass usually buys less than one simulation tick.
      const earlier = this.ticksLeft - 1;
      const limit = view.accel * (1 - THRUST_MARGIN);
      if (fitsProfile(frame, earlier, dt, limit)) {
        let candidate = earlier;
        if (earlier > 2 && fitsProfile(frame, earlier - 1, dt, limit)) {
          candidate = arrivalTicks(frame, 1, dt, view.accel);
        }
        const available = view.availableDeltaV;
        if (available === undefined || limit * candidate * dt <= available ||
          estimatedDeltaV(frame, candidate, dt) <= available) {
          this.ticksLeft = candidate;
        }
      }
    }
    this.previousAccel = view.accel;
    if (!Number.isFinite(this.ticksLeft)) {
      this.ticksLeft = 0;
      return { accel: ZERO };
    }
    let acceleration = this.command(view, goal, frame, dt);
    // Subtracting nearby velocities on the final tick loses a few bits. A rounded
    // command at the thrust limit only needs saturation, not a new arrival time. The first push
    // mean + swing takes 2 roundings for the mean ((u-w)/T), 3 for the miss and 4 for its scaling
    // by 6/(T(T+dt)), one for the sum and one for the length: γ_10 of its operand scale, the
    // thrust limit plus (|w|+|u|)/dt.
    const rounding = roundingBound(10) * (view.accel + (length(frame.w) + length(frame.u)) / dt);
    if (length(acceleration) > view.accel + rounding) {
      this.ticksLeft = arrivalTicks(frame, this.ticksLeft + 1, dt, view.accel);
      this.retimes++;
      if (!Number.isFinite(this.ticksLeft)) {
        this.ticksLeft = 0;
        return { accel: ZERO };
      }
      acceleration = this.command(view, goal, frame, dt);
    }
    this.ticksLeft--;
    return { accel: clampLength(acceleration, view.accel) };
  }

  private command(view: VectorView, goal: Goal, frame: GoalFrame, dt: number): Vec2 {
    const steady = velocityOnly(view, goal, frame, this.ticksLeft, dt, false);
    if (steady !== null && length(steady) <= view.accel) {
      return steady;
    }
    if (this.ticksLeft === 1) {
      return deadbeat(frame, 1, dt);
    }
    return zemProfile(frame, this.ticksLeft, dt).first;
  }

  estimate(view: VectorView, goal: Goal, dt: number, minimumTicks: 1 | 2 = 1): LegEstimate {
    if (this.hasArrived(view, goal, dt)) {
      return { ticks: 0, deltaV: 0 };
    }
    if (view.accel <= 0) {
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
    const ticks = arrivalTicks(frame, minimumTicks, dt, view.accel);
    if (!Number.isFinite(ticks)) {
      return { ticks, deltaV: Infinity };
    }
    return { ticks, deltaV: estimatedDeltaV(frame, ticks, dt) };
  }

  clone(): VectorZemPilot {
    const copy = new VectorZemPilot();
    if (this.goal !== null) {
      copy.goal = copyGoal(this.goal);
    }
    copy.arrived = this.arrived;
    copy.ticksLeft = this.ticksLeft;
    copy.brakeTicks = this.brakeTicks;
    copy.retimes = this.retimes;
    copy.authority = this.authority;
    copy.elapsed = this.elapsed;
    copy.previousAccel = this.previousAccel;
    copy.braking = this.braking;
    return copy;
  }
}
