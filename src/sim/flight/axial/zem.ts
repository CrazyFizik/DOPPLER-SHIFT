import { rocketBrakeEstimate } from '../rocketBrake';
import { add, angleOf, dot, length, scale, sub, type Vec2 } from '../../vec';
import { clampLength, copyGoal, estimateCoast, FLOAT32_EPSILON, FlightPilot, goalFrame, onTrack, sameGoal, tolerances, velocityOnly, ZERO, endpointRouteVelocity, type Goal, type GoalFrame, type LegEstimate, atGoal, type VectorView } from '../flightPilot';
import { rateLimitedCoastTicks, type AxialCommand, type RateLimitedView } from './dynamics';
import { accelerationAt, advanceBurnPlan, coastTransfer, restToRestProfile, waypointProfile, type BurnArc, type BurnPlan } from './profile';
import { axialRocketBrake } from './rocketBrake';
import { ePilotKind } from '../enums';
export type { RateLimitedView } from './dynamics';

/** Convert the SIE endpoint to the unchanged trapezoidal moment coordinates. */
function numericalFrame(view: VectorView, goal: Goal, dt: number): GoalFrame {
  const frame = goalFrame(view, goal);
  return { ...frame, r: sub(frame.r, scale(sub(frame.u, frame.w), dt / 2)) };
}

/** For T in [lo, hi], |b*T+c| >= |b*lo+c| - |b|*(hi-lo). Discard an entire interval
 * only if its failure is resolved at the sim's float32 comparison precision. Scale this
 * guard by the operands before cancellation, including the upper reach. An inconclusive
 * interval gets subdivided; the final thrust and turn checks still use double precision. */
function outsideBound(b: Vec2, c: Vec2, lo: number, hi: number, radius: number, operandScale: number): boolean {
  const lower = Math.hypot(b.x * lo + c.x, b.y * lo + c.y) - length(b) * (hi - lo);
  return lower - radius > FLOAT32_EPSILON * (operandScale + radius);
}

/** Necessary bounds for a whole interval of arrival ticks. The first follows from
 * r-(w+u)T/2 = integral((T/2-t)*a(t) dt), whose norm is at most A*T²/4.
 *
 * The second applies specifically to the affine profiles with at most G ticks in each slew.
 * Extend such an affine acceleration to all N ticks. Its largest norm is at most
 * A*(1+2G/(N-1-G)) since the two ends of the powered span are at most 2A apart.
 * Projecting the actual commands (zero in gaps) onto an affine law over ALL ticks gives the
 * unique no-gap moment solution. The endpoint projection weights satisfy |h_j| < 4/N
 * (constant-mean weight 1/N plus the centred linear regression weight). Removing at most
 * 2G samples thus bounds either no-gap endpoint by A*(1+2G/(N-1-G))*(1+8G/N).
 * These inequalities can discard intervals; neither assumes feasibility persists at later times. */
class ArrivalBounds {
  private readonly meanVelocity: Vec2;
  private readonly speeds: number;
  private readonly distance: number;
  private readonly firstB: Vec2;
  private readonly lastB: Vec2;
  private readonly firstC: Vec2;
  private readonly lastC: Vec2;

  constructor(private readonly frame: GoalFrame, private readonly limit: number, private readonly dt: number,
    private readonly slew: number) {
    const change = sub(frame.u, frame.w);
    const sum = add(frame.u, frame.w);
    this.speeds = length(frame.w) + length(frame.u);
    this.distance = length(frame.r);
    this.meanVelocity = scale(sum, -0.5);
    this.firstB = sub(change, scale(sum, 3));
    this.lastB = add(change, scale(sum, 3));
    this.firstC = add(scale(change, dt), scale(frame.r, 6));
    this.lastC = sub(scale(change, dt), scale(frame.r, 6));
  }

  permits(first: number, last: number): boolean {
    const lo = first * this.dt;
    const hi = last * this.dt;
    const centredScale = this.speeds * hi / 2 + this.distance;
    if (outsideBound(this.meanVelocity, this.frame.r, lo, hi, this.limit * hi * hi / 4, centredScale)) {
      return false;
    }
    if (first <= this.slew + 1) {
      return true;
    }
    const extended = 1 + 2 * this.slew / (first - 1 - this.slew);
    const projected = 1 + 8 * this.slew / first;
    const radius = this.limit * hi * (hi + this.dt) * extended * projected;
    // b=(u-w) +/- 3*(w+u), c=(u-w)*dt +/- 6*r.
    const endpointScale = (4 * hi + this.dt) * this.speeds + 6 * this.distance;
    if (outsideBound(this.firstB, this.firstC, lo, hi, radius, endpointScale)) {
      return false;
    }
    return !outsideBound(this.lastB, this.lastC, lo, hi, radius, endpointScale);
  }
}

/** Try the unique one-tick impulse, then search feasible affine burns and dark turn intervals.
 * coastTransfer supplies a verified upper bound even when earlier flyby windows are disjoint. */
function firstProfile(view: RateLimitedView, goal: Goal, frame: GoalFrame, dt: number, from: number): BurnPlan | null {
  const limit = view.accel;
  if (!(limit > 0)) {
    return null;
  }
  if (from <= 1) {
    const change = sub(frame.u, frame.w);
    const acceleration = clampLength(scale(change, 1 / dt), limit);
    const turn = rateLimitedCoastTicks(view.turnRate, angleOf(acceleration) - view.heading, dt);
    if (turn === 0 || length(acceleration) === 0) {
      const delivered = scale(acceleration, dt);
      const velocityMiss = sub(change, delivered);
      const displacement = scale(add(frame.w, scale(delivered, 0.5)), dt);
      const positionMiss = sub(frame.r, displacement);
      const tolerance = tolerances(view, goal, dt);
      if (onTrack(length(positionMiss), length(velocityMiss), tolerance)) {
        return { ticks: 1, arcs: [{ first: 0, end: 1, initial: acceleration, increment: ZERO }] };
      }
    }
  }

  if (!(view.turnRate > 0)) {
    return null;
  }
  if (length(frame.w) === 0 && length(frame.u) === 0) {
    return restToRestProfile(frame, dt, view.heading, view.turnRate, limit, from);
  }
  const upper = coastTransfer(frame, dt, view.turnRate, limit, from);
  if (!upper) {
    return null;
  }
  const slew = rateLimitedCoastTicks(view.turnRate, Math.PI, dt);
  const bounds = new ArrivalBounds(frame, limit, dt, slew);
  // Integrating |a| <= A implies N >= |u-w|/(A*dt). Leave the boundary tick to the solver.
  const first = Math.max(2, from, Math.floor(length(sub(frame.u, frame.w)) / (limit * dt)));
  function search(low: number, high: number): BurnPlan | null {
    if (low > high || !bounds.permits(low, high)) {
      return null;
    }
    if (low === high) {
      return waypointProfile(frame, low, dt, view.heading, view.turnRate, limit);
    }
    const middle = low + Math.floor((high - low) / 2);
    const early = search(low, middle);
    if (early) {
      return early;
    }
    return search(middle + 1, high);
  }
  // Search earlier ordinary turn placements before accepting the verified longer coasts.
  const direct = search(first, upper.ticks);
  if (direct) {
    return direct;
  }
  return upper;
}

function commandAt(plan: BurnPlan, tick: number): AxialCommand {
  for (const arc of plan.arcs) {
    if (tick < arc.end) {
      const burn = Math.max(tick, arc.first);
      const accel = accelerationAt(arc, burn);
      // SIE delivers this tick along the entry nose. Slew to the next sample concurrently.
      const next = accelerationAt(arc, Math.min(arc.end - 1, burn + 1));
      let heading = angleOf(next);
      if (tick < arc.first) heading = angleOf(accel);
      return { accel, heading, ticks: burn - tick };
    }
  }
  return { accel: ZERO };
}

/** Verify the terminal velocity and position moments of the unflown part against current
 * measurements. As in velocityOnly, reserve half the arrival tolerance for the remaining
 * nominal miss and half for rounding the final state to float32. The variance of m
 * consecutive tick indices is (m²-1)/12. */
function onPlan(view: RateLimitedView, goal: Goal, frame: GoalFrame, plan: BurnPlan, tick: number, dt: number): boolean {
  const remaining = (plan.ticks - tick) * dt;
  let dx = frame.r.x - frame.w.x * remaining;
  let dy = frame.r.y - frame.w.y * remaining;
  let vx = frame.u.x - frame.w.x;
  let vy = frame.u.y - frame.w.y;
  for (const arc of plan.arcs) {
    const first = Math.max(tick, arc.first);
    const count = arc.end - first;
    if (count <= 0) {
      continue;
    }
    const centre = (first + arc.end - 1) / 2;
    const mean = accelerationAt(arc, centre);
    const burnTime = count * dt;
    const arm = (plan.ticks - centre - 0.5) * dt;
    const variance = (count * count - 1) / 12 * dt;
    vx -= mean.x * burnTime;
    vy -= mean.y * burnTime;
    dx -= (mean.x * arm - arc.increment.x * variance) * burnTime;
    dy -= (mean.y * arm - arc.increment.y * variance) * burnTime;
  }
  const tolerance = tolerances(view, goal, dt);
  return onTrack(Math.hypot(dx, dy), Math.hypot(vx, vy), tolerance);
}

/** Integral of the linearly interpolated magnitude over the tick-centred cells. Convexity
 * gives an upper bound on the sum of the discrete impulse magnitudes. A straight burn with
 * unchanged sign is exact. In components along and across the slope integrate sqrt(x²+h²). */
function arcDeltaV(arc: BurnArc, dt: number): number {
  const count = arc.end - arc.first;
  const slope = length(arc.increment);
  const time = count * dt;
  if (count === 1 || slope === 0) {
    return time * length(arc.initial);
  }
  const axis = scale(arc.increment, 1 / slope);
  const h = Math.abs(arc.initial.x * axis.y - arc.initial.y * axis.x);
  const x = dot(arc.initial, axis) - slope / 2;
  const width = slope * count;
  const y = x + width;
  const left = Math.hypot(x, h);
  const right = Math.hypot(y, h);
  const chord = left + right;
  let mean = (right + x * ((x + y) / chord)) / 2;
  if (h > 0) {
    const ratio = width / chord;
    let delta;
    if (ratio < 1) {
      delta = 2 * Math.atanh(ratio);
    } else {
      delta = Math.asinh(y / h) - Math.asinh(x / h);
    }
    mean += h * (h * delta / width) / 2;
  }
  return time * mean;
}

function estimatedImpulse(plan: BurnPlan, dt: number): number {
  let impulse = 0;
  for (const arc of plan.arcs) {
    impulse += arcDeltaV(arc, dt);
  }
  return impulse;
}

/** Reach the waypoint at its specified velocity with an affine acceleration profile over the
 * powered ticks. The two endpoint moments set the minimum squared effort for a chosen burn mask.
 * Slews interrupt thrust and must fit the nose's rate cap. Search is over this profile family;
 * M4 can recompute a shorter profile as its tank drains. */
export class RateLimitedZemPilot extends FlightPilot<RateLimitedView, AxialCommand> {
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
  private plan: BurnPlan | null = null;
  private settled = false;
  private lastAccel = 0;
  private checkRocketBrake = false;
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

  steer(view: RateLimitedView, goal: Goal, dt: number): AxialCommand {
    this.authority = Math.max(this.authority, view.accel);
    if (!this.goal || !sameGoal(this.goal, goal, this.elapsed * dt)) {
      this.goal = copyGoal(goal);
      this.checkRocketBrake = true;
      this.brakeTicks = 0;
      this.elapsed = 0;
      this.ticksLeft = 0;
      this.retimes = 0;
      this.plan = null;
      this.settled = false;
    }
    this.arrived = this.hasArrived(view, goal, dt);
    this.elapsed++;
    if (this.arrived) {
      this.ticksLeft = 0;
      this.plan = null;
      return { accel: ZERO };
    }
    if (view.accel <= 0) {
      this.ticksLeft = Math.max(0, estimateCoast(view, goal, dt).ticks - 1);
      this.plan = null;
      return { accel: ZERO };
    }
    if (this.checkRocketBrake) {
      const brake = axialRocketBrake(view, goal, dt, this.brakeTicks);
      if (brake) {
        this.plan = null;
        this.brakeTicks = brake.ticks - 1;
        this.ticksLeft = 0;
        if (Number.isFinite(rocketBrakeEstimate(view, goal, dt, brake).ticks)) {
          this.ticksLeft = this.brakeTicks;
        }
        this.lastAccel = view.accel;
        return { accel: brake.accel, ticks: brake.ticksBeforeBurn };
      }
      this.checkRocketBrake = false;
    }

    const frame = numericalFrame(view, goal, dt);
    let plan = this.plan;
    const gainedAuthority = view.accel > this.lastAccel;
    this.lastAccel = view.accel;
    if (plan && this.ticksLeft > 0) {
      if (gainedAuthority) {
        const earlier = advanceBurnPlan(plan, this.ticksLeft, view, frame, dt);
        if (earlier && (view.availableDeltaV === undefined || earlier.ticks * dt * view.accel <= view.availableDeltaV
          || estimatedImpulse(earlier, dt) <= view.availableDeltaV)) {
          this.plan = earlier;
          this.settled = false;
          this.ticksLeft = earlier.ticks - 1;
          return commandAt(earlier, 0);
        }
      }
      const steady = velocityOnly(view, goal, frame, this.ticksLeft, dt, this.settled);
      if (steady && length(steady) <= view.accel) {
        const turn = rateLimitedCoastTicks(view.turnRate, angleOf(steady) - view.heading, dt);
        if (turn === 0 || length(steady) === 0) {
          this.settled = true;
          this.ticksLeft--;
          return { accel: steady };
        }
      }
      const tick = plan.ticks - this.ticksLeft;
      if (onPlan(view, goal, frame, plan, tick, dt)) {
        this.ticksLeft--;
        return commandAt(plan, tick);
      }
      // Keep the promised arrival if new measurements still fit the remaining schedule.
      plan = waypointProfile(frame, this.ticksLeft, dt, view.heading, view.turnRate, view.accel);
    }
    if (!plan || this.ticksLeft === 0) {
      if (this.plan) {
        this.retimes++;
      }
      plan = firstProfile(view, goal, frame, dt, Math.max(1, this.ticksLeft));
    }
    this.plan = plan;
    this.settled = false;
    if (!plan) {
      this.ticksLeft = 0;
      return { accel: ZERO };
    }
    this.ticksLeft = plan.ticks - 1;
    return commandAt(plan, 0);
  }

  estimate(view: RateLimitedView, goal: Goal, dt: number): LegEstimate {
    if (this.hasArrived(view, goal, dt)) {
      return { ticks: 0, deltaV: 0 };
    }
    if (view.accel <= 0) {
      return estimateCoast(view, goal, dt);
    }
    let scheduledTicks = 0;
    if (this.checkRocketBrake && this.goal && sameGoal(this.goal, goal, this.elapsed * dt)) {
      scheduledTicks = this.brakeTicks;
    }
    const brake = axialRocketBrake(view, goal, dt, scheduledTicks);
    if (brake) {
      return rocketBrakeEstimate(view, goal, dt, brake);
    }
    const plan = firstProfile(view, goal, numericalFrame(view, goal, dt), dt, 1);
    if (!plan) {
      return { ticks: 0, deltaV: Infinity };
    }
    return { ticks: plan.ticks, deltaV: estimatedImpulse(plan, dt) };
  }

  clone(): RateLimitedZemPilot {
    const copy = new RateLimitedZemPilot();
    if (this.goal) {
      copy.goal = copyGoal(this.goal);
    }
    copy.arrived = this.arrived;
    copy.ticksLeft = this.ticksLeft;
    copy.brakeTicks = this.brakeTicks;
    copy.retimes = this.retimes;
    copy.authority = this.authority;
    copy.elapsed = this.elapsed;
    copy.settled = this.settled;
    copy.lastAccel = this.lastAccel;
    copy.checkRocketBrake = this.checkRocketBrake;
    // Published plans and their arcs are immutable throughout a flight.
    copy.plan = this.plan;
    return copy;
  }
}
