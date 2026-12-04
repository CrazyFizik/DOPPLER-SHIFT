import { rocketBrakeEstimate } from '../rocketBrake';
import { angleOf, sub, scale, type Vec2 } from '../../vec';
import { copyGoal, goalFrame, FlightPilot, sameGoal, ZERO, endpointRouteVelocity, type Goal, type LegEstimate, atGoal, type VectorView } from '../flightPilot';
import { rateLimitedCoastTicks, type AxialCommand, type RateLimitedView } from './dynamics';
import { advanceTwoBurns, onBurnPlan, planTwoBurns, totalImpulse, type BurnTurns, type TwoBurnPlan } from '../twoBurns';
import { axialRocketBrake } from './rocketBrake';
import { ePilotKind } from '../enums';

/** Shift only the moment solver's endpoint; arrival tests retain the real waypoint. */
function numericalGoal(view: VectorView, goal: Goal, dt: number): Goal {
  const frame = goalFrame(view, goal);
  return { ...goal, pos: sub(goal.pos, scale(sub(frame.u, frame.w), dt / 2)) };
}

/** Complete dark ticks before entry-aligned ignition. */
class RateLimitedBurnTurns implements BurnTurns {
  constructor(private readonly view: RateLimitedView, private readonly dt: number) { }

  initial(target: number): number {
    return this.between(this.view.heading, target);
  }

  between(from: number, to: number): number {
    return rateLimitedCoastTicks(this.view.turnRate, to - from, this.dt);
  }

  halfTurn(): number {
    return this.between(0, Math.PI);
  }

  longestInitial(): number {
    return this.halfTurn();
  }
}

/** Seek a short transfer with two fixed-direction burns and unpowered turns. Their impulses
 * must sum to u − w, and their time-weighted impulses must cover r − wT. Equal burn lengths
 * restrict the initial search, so a feasible ETA need not be the earliest possible. Keep
 * the plan while its remaining moments match the waypoint; M4 may refit as its mass falls. */
export class RateLimitedBangBangPilot extends FlightPilot<RateLimitedView, AxialCommand> {
  readonly kind = ePilotKind.BangBang;
  readonly schedulesArrival = true;

  routeVelocity(incoming: Vec2, outgoing: Vec2 | undefined, accel: number): Vec2 {
    return endpointRouteVelocity(incoming, outgoing, accel);
  }

  goal: Goal | null = null;
  arrived = false;
  ticksLeft = 0;
  private elapsed = 0;
  private plan: TwoBurnPlan | null = null;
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
      // Recognized STOPs require a tank certificate under either mass law.
      this.checkRocketBrake = true;
      this.brakeTicks = 0;
      this.elapsed = 0;
      this.plan = null;
      this.ticksLeft = 0;
    }
    this.arrived = this.hasArrived(view, goal, dt);
    this.elapsed++;
    if (this.arrived) {
      this.plan = null;
      this.ticksLeft = 0;
      return { accel: ZERO };
    }
    if (this.checkRocketBrake) {
      const brake = axialRocketBrake(view, goal, dt, this.brakeTicks);
      if (brake) {
        const funded = Number.isFinite(rocketBrakeEstimate(view, goal, dt, brake).ticks);
        // Fixed-mass BangBang already books this STOP as one held burn. Checking its
        // tank must not replace that command with residual/N feedback every tick.
        if (view.exhaustVelocity !== undefined || !funded) {
          this.plan = null;
          this.brakeTicks = brake.ticks - 1;
          this.ticksLeft = 0;
          if (funded) {
            this.ticksLeft = this.brakeTicks;
          }
          this.lastAccel = view.accel;
          return { accel: brake.accel, ticks: brake.ticksBeforeBurn };
        }
      }
      this.checkRocketBrake = false;
    }
    const turns = new RateLimitedBurnTurns(view, dt);
    let plan = this.plan;
    if (plan && view.accel > this.lastAccel) {
      let earlier = advanceTwoBurns(plan, this.ticksLeft, view, numericalGoal(view, goal, dt), dt, turns);
      if (!earlier) {
        // A changed burn bearing needs a physical entry-alignment tick. Pay for that
        // coast inside the shorter schedule instead of borrowing the next heading.
        const now = plan.ticks - this.ticksLeft;
        const first = plan.burns[0];
        if (first.first <= now && first.end > now + 1) {
          const delayed = { ...plan, burns: [{ ...first, first: now + 1 }, ...plan.burns.slice(1)] };
          const candidate = advanceTwoBurns(delayed, this.ticksLeft, view, numericalGoal(view, goal, dt), dt, turns);
          if (candidate && turns.initial(angleOf(candidate.burns[0].accel)) > 0) earlier = candidate;
        }
      }
      if (earlier && (view.availableDeltaV === undefined || totalImpulse(earlier, dt) <= view.availableDeltaV)) {
        this.plan = earlier;
        this.ticksLeft = earlier.ticks;
        plan = earlier;
      }
    }
    this.lastAccel = view.accel;
    if (!plan || this.ticksLeft === 0 || !onBurnPlan(view, numericalGoal(view, goal, dt), dt, plan, this.ticksLeft)) {
      plan = planTwoBurns(view, numericalGoal(view, goal, dt), dt, turns);
      this.plan = plan;
      if (!plan) {
        this.ticksLeft = 0;
        return { accel: ZERO };
      }
      this.ticksLeft = plan.ticks;
    }
    const tick = plan.ticks - this.ticksLeft;
    this.ticksLeft--;
    for (const burn of plan.burns) {
      if (tick < burn.end) {
        return { accel: burn.accel, ticks: Math.max(0, burn.first - tick) };
      }
    }
    return { accel: ZERO };
  }

  estimate(view: RateLimitedView, goal: Goal, dt: number): LegEstimate {
    if (this.hasArrived(view, goal, dt)) {
      return { ticks: 0, deltaV: 0 };
    }
    if (view.accel > 0) {
      let scheduledTicks = 0;
      if (this.checkRocketBrake && this.goal && sameGoal(this.goal, goal, this.elapsed * dt)) {
        scheduledTicks = this.brakeTicks;
      }
      const brake = axialRocketBrake(view, goal, dt, scheduledTicks);
      if (brake) {
        return rocketBrakeEstimate(view, goal, dt, brake);
      }
    }
    const plan = planTwoBurns(view, numericalGoal(view, goal, dt), dt, new RateLimitedBurnTurns(view, dt));
    if (!plan) {
      return { ticks: 0, deltaV: Infinity };
    }
    return { ticks: plan.ticks, deltaV: totalImpulse(plan, dt) };
  }

  clone(): RateLimitedBangBangPilot {
    const copy = new RateLimitedBangBangPilot();
    if (this.goal) {
      copy.goal = copyGoal(this.goal);
    }
    copy.arrived = this.arrived;
    copy.ticksLeft = this.ticksLeft;
    copy.brakeTicks = this.brakeTicks;
    copy.authority = this.authority;
    copy.elapsed = this.elapsed;
    copy.lastAccel = this.lastAccel;
    copy.checkRocketBrake = this.checkRocketBrake;
    copy.plan = this.plan;
    return copy;
  }
}
