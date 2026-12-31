import { coastArrivalTicks, copyGoal, FlightPilot, sameGoal, ZERO, type Goal, type LegEstimate, atGoal, type VectorView, endpointRouteVelocity, goalFrame } from '../flightPilot';
import { length, scale, sub, type Vec2 } from '../../vec';
import { TerminalImpulse } from '../TerminalImpulse';
import type { InertialCommand, InertialView } from './dynamics';
import type { AttitudeLimits } from '../attitude';
import { inertialAlignsAtEntry, inertialAttitudeLimits, inertialCoastTicks } from './actuator';
import { advanceTwoBurns, onBurnPlan, planTwoBurns, totalImpulse, type BurnTurns, type TwoBurnPlan } from '../twoBurns';
import { inertialBrakeEstimate, inertialRocketBrake } from './rocketBrake';
import { ePilotKind } from '../enums';

/** An SIE impulse contributes half a tick more displacement than the shared trapezoidal formulas. */
function numericalGoal(view: InertialView, goal: Goal, dt: number): Goal {
  const frame = goalFrame(view, goal);
  return { ...goal, pos: sub(goal.pos, scale(sub(frame.u, frame.w), dt / 2)) };
}

/** Supplies torque- and rate-limited coasts to the two-burn waypoint planner. */
export class InertialBurnTurns implements BurnTurns {
  private readonly limits: AttitudeLimits;
  constructor(private readonly view: InertialView, private readonly dt: number) {
    this.limits = inertialAttitudeLimits(view);
  }

  initial(target: number, scheduled?: number): number {
    if (scheduled !== undefined &&
      inertialAlignsAtEntry(this.view, target, 0, scheduled, this.dt)) {
      return scheduled;
    }
    const first = inertialCoastTicks(this.view, target, 0, this.dt);
    if (scheduled === undefined || first > scheduled) {
      return first;
    }
    // An initial spin can leave a gap between reachable arrival times. A complete
    // rate arrest followed by a rest-to-rest half-turn always covers this angle.
    return this.longestInitial();
  }

  between(from: number, to: number): number {
    return inertialCoastTicks({ ...this.view, heading: from, angVel: 0 }, to, 0, this.dt);
  }

  halfTurn(): number {
    return this.between(0, Math.PI);
  }

  longestInitial(): number {
    const arrest = Math.ceil(Math.abs(this.view.angVel) / (this.limits.accel * this.dt));
    return arrest + this.halfTurn();
  }
}

/**
 * Plans two fixed thrust directions and reserves dark ticks to slew from the entering spin and
 * between burns. The plan must meet the requested terminal position and velocity. On M6 a rise
 * in thrust authority can advance the deadline if the new impulses fit the remaining propellant.
 * A straight braking marker uses the analytic brake; general transfers search this two-burn family.
 */
export class InertialBangBangPilot extends FlightPilot<InertialView, InertialCommand> {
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
  private brakeWait?: number;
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

  steer(view: InertialView, goal: Goal, dt: number): InertialCommand {
    this.authority = Math.max(this.authority, view.accel);
    const newGoal = !this.goal || !sameGoal(this.goal, goal, this.elapsed * dt);
    if (newGoal) {
      this.goal = copyGoal(goal);
      this.brakeWait = undefined;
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
      return { accel: ZERO, dampRotation: true };
    }
    if (view.accel <= 0) {
      this.plan = null;
      this.ticksLeft = 0;
      const coast = coastArrivalTicks(view, goal, dt);
      if (coast !== null && coast > 0) {
        this.ticksLeft = coast - 1;
      }
      return { accel: ZERO, dampRotation: true };
    }
    if (newGoal || this.brakeWait !== undefined) {
      const brake = inertialRocketBrake(view, goal, dt, this.brakeWait, this.brakeTicks);
      if (brake) {
        this.brakeWait = Math.max(0, brake.ticksBeforeBurn - 1);
        this.plan = null;
        this.brakeTicks = brake.ticks - 1;
        this.ticksLeft = 0;
        if (Number.isFinite(inertialBrakeEstimate(view, goal, dt, brake).ticks)) {
          this.ticksLeft = this.brakeTicks;
        }
        this.lastAccel = view.accel;
        return { accel: brake.accel, spin: 0, ticks: brake.ticksBeforeBurn };
      }
      this.brakeWait = undefined;
    }
    // A single final kick does not require the zero spin of a sustained burn.
    if (!this.plan || this.ticksLeft === 0)
    {
        const single = TerminalImpulse.Inertial(view, goal, dt);
        if (single)
        {
            this.plan = null;
            this.ticksLeft = 0;
            return { accel: single };
        }
    }
    const turns = new InertialBurnTurns(view, dt);
    const plannedGoal = numericalGoal(view, goal, dt);
    let plan = this.plan;
    if (plan && view.accel > this.lastAccel) {
      const earlier = advanceTwoBurns(plan, this.ticksLeft, view, plannedGoal, dt, turns);
      if (earlier && (view.availableDeltaV === undefined || totalImpulse(earlier, dt) <= view.availableDeltaV)) {
        this.plan = earlier;
        this.ticksLeft = earlier.ticks;
        plan = earlier;
      }
    }
    this.lastAccel = view.accel;
    if (!plan || this.ticksLeft === 0 || !onBurnPlan(view, plannedGoal, dt, plan, this.ticksLeft)) {
      plan = planTwoBurns(view, plannedGoal, dt, turns);
      this.plan = plan;
      if (!plan) {
        this.ticksLeft = 0;
        return { accel: ZERO, dampRotation: true };
      }
      this.ticksLeft = plan.ticks;
    }
    const tick = plan.ticks - this.ticksLeft;
    this.ticksLeft--;
    for (const burn of plan.burns) {
      if (tick < burn.end) {
        return { accel: burn.accel, spin: 0, ticks: Math.max(0, burn.first - tick) };
      }
    }
    return { accel: ZERO, dampRotation: true };
  }

  estimate(view: InertialView, goal: Goal, dt: number): LegEstimate {
    if (this.hasArrived(view, goal, dt)) {
      return { ticks: 0, deltaV: 0 };
    }
    if (view.accel <= 0) {
      const coast = coastArrivalTicks(view, goal, dt);
      if (coast === null) {
        return { ticks: 0, deltaV: Infinity };
      }
      return { ticks: coast, deltaV: 0 };
    }
    if (this.brakeWait !== undefined && this.goal && sameGoal(this.goal, goal, this.elapsed * dt)) {
      const active = inertialRocketBrake(view, goal, dt, this.brakeWait, this.brakeTicks);
      if (active) {
        return inertialBrakeEstimate(view, goal, dt, active);
      }
    }
    const brake = inertialRocketBrake(view, goal, dt);
    if (brake) {
      return inertialBrakeEstimate(view, goal, dt, brake);
    }
    const single = TerminalImpulse.Inertial(view, goal, dt);
    if (single) return { ticks: 1, deltaV: length(single) * dt };
    const plan = planTwoBurns(view, numericalGoal(view, goal, dt), dt, new InertialBurnTurns(view, dt));
    if (!plan) {
      return { ticks: 0, deltaV: Infinity };
    }
    return { ticks: plan.ticks, deltaV: totalImpulse(plan, dt) };
  }

  clone(): InertialBangBangPilot {
    const copy = new InertialBangBangPilot();
    if (this.goal) {
      copy.goal = copyGoal(this.goal);
    }
    copy.arrived = this.arrived;
    copy.ticksLeft = this.ticksLeft;
    copy.brakeTicks = this.brakeTicks;
    copy.authority = this.authority;
    copy.elapsed = this.elapsed;
    copy.lastAccel = this.lastAccel;
    copy.brakeWait = this.brakeWait;
    copy.plan = this.plan;
    return copy;
  }
}
