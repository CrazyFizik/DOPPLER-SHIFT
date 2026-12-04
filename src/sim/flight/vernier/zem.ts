import { length, sub, type Vec2 } from '../../vec';
import { atGoal, coastArrivalTicks, copyGoal, deadbeat, endpointRouteVelocity, FlightPilot, roundingBound, sameGoal, tolerances, velocityOnly, ZERO, type Goal, type LegEstimate, type VectorView } from '../flightPilot';
import { fitsOneTick } from '../vector/oneTick';
import { estimatedDeltaV, zemArrivalTicks, zemProfile } from '../vector/zem';
import { directionalAcceleration, type VernierCommand } from './dynamics';
import { fixedAxisTicks } from './fixedAxis';
import { vernierControlFrame, type VernierView } from './pilot';
import {
  axialZemCommand, axialZemDeltaV, axialZemOnPlan, planAxialZem, type AxialZemProfile,
} from './zemAxial';
import { ePilotKind } from '../enums';

interface Plan extends LegEstimate {
  kind: 'rcs' | 'axial' | 'fixed' | 'impulse' | 'coast';
  profile?: AxialZemProfile;
  /** Entry authority is retained by the reference; decreasing mass does not change physics. */
  angularAccel: number;
  mainAccel: number;
  rcsAccel: number;
}

/** Price two executable ZEM references, never a translational profile with extra
 * turn time pasted onto its ETA. RCS bounds the entire affine profile by its
 * isotropic disk. Axial removes the actual slew intervals from the burn moments.
 * Both are fixed-deadline minimum-squared-acceleration laws for their selected
 * burn schedule. Choosing the earlier verified candidate is not a proof of the
 * globally fastest main/RCS trajectory or of sufficient propellant for every leg. */
function selectPlan(view: VernierView, goal: Goal, dt: number): Plan {
  const base = { angularAccel: view.angularAccel, mainAccel: view.accel, rcsAccel: view.rcsAccel };
  const coast = coastArrivalTicks(view, goal, dt);
  if (coast !== null) {
    return { ...base, kind: 'coast', ticks: coast, deltaV: 0 };
  }
  const frame = vernierControlFrame(view, goal, dt);
  const impulse = sub(frame.u, frame.w);
  const limit = directionalAcceleration(impulse, view.heading, view.accel, view.rcsAccel);
  let minimum: 1 | 2 = 1;
  if (view.reachesInOneTick !== undefined) {
    const tolerance = tolerances(view, goal, dt);
    const possible = length(impulse) <= (view.accel + view.rcsAccel) * dt + tolerance.vel;
    if (possible && view.reachesInOneTick(deadbeat(frame, 1, dt), goal, dt)) {
      return { ...base, kind: 'impulse', ticks: 1, deltaV: length(impulse) };
    }
    minimum = 2;
  } else if (fitsOneTick(frame, limit, dt)) {
    return { ...base, kind: 'impulse', ticks: 1, deltaV: length(impulse) };
  }
  let ticks = Infinity;
  let kind: Plan['kind'] = 'rcs';
  if (view.rcsAccel > 0) {
    ticks = zemArrivalTicks(frame, minimum, dt, view.rcsAccel);
  } else if (view.accel > 0 && view.angVel === 0) {
    const first = zemArrivalTicks(frame, minimum, dt, view.accel);
    ticks = fixedAxisTicks(frame, view, first, dt, ePilotKind.Zem);
    kind = 'fixed';
  }
  const axial = planAxialZem(view, frame, dt, ticks);
  if (axial) {
    const first = { ...axialZemCommand(axial, 0), angularAccelLimit: view.angularAccel };
    // This checks the installed angular fuel-reserve policy, not an empirical
    // whole-leg fuel margin. If it forbids this start, use the RCS alternative.
    if (!view.permitsPointing || view.permitsPointing(first, dt)) {
      return { ...base, kind: 'axial', ticks: axial.n, deltaV: axialZemDeltaV(axial, dt), profile: axial };
    }
  }
  let deltaV = Infinity;
  if (Number.isFinite(ticks)) {
    deltaV = estimatedDeltaV(frame, ticks, dt);
  }
  return { ...base, kind, ticks, deltaV };
}

/** M7/M8 endpoint guidance with a retained plan and matching ETA.
 *
 * On each new leg compare an orientation-independent RCS profile with a main-drive
 * profile containing explicit coast/turn phases, as on M5/M6. The latter prepares
 * the next burn bearing independently of current translation; RCS allocation may
 * correct the small pointing residual without altering the reference moments.
 * M8 throttles against its entry angular authority to preserve the selected slew.
 * Ordinary RCS guidance recomputes affine feedback at the retained deadline and
 * may shorten it only when increasing RCS authority supports the complete new
 * profile. A changed goal or a disturbed axial reference selects a new plan.
 *
 * Horizon searches use analytic moments and phase extrema, not future simulation
 * ticks. This conservative two-plan restriction trades some simultaneous-thrust
 * opportunities for predictable execution. Squared effort is not fuel, and ETA
 * excludes final spin damping and does not certify the shared-tank fuel budget. */
export class VernierZemPilot extends FlightPilot<VernierView, VernierCommand> {
  readonly kind = ePilotKind.Zem;
  readonly schedulesArrival = true;
  goal: Goal | null = null;
  arrived = false;
  ticksLeft = 0;
  retimes = 0;
  private elapsed = 0;
  private index = 0;
  private authority = 0;
  private previousRcs = 0;
  private plan: Plan | null = null;

  routeVelocity(incoming: Vec2, outgoing: Vec2 | undefined, accel: number): Vec2 {
    return endpointRouteVelocity(incoming, outgoing, accel);
  }

  override hasArrived(view: VectorView & { rcsAccel?: number }, goal: Goal, dt: number): boolean {
    const accel = Math.max(this.authority, view.accel, view.rcsAccel ?? 0);
    return atGoal({ ...view, accel }, goal, dt);
  }

  private validPlan(view: VernierView, goal: Goal, dt: number): boolean {
    const plan = this.plan;
    if (!plan || !this.goal || !sameGoal(this.goal, goal, this.elapsed * dt) || this.ticksLeft <= 0) {
      return false;
    }
    if (view.accel < plan.mainAccel || view.rcsAccel < plan.rcsAccel || view.angularAccel < plan.angularAccel) {
      return false;
    }
    if (plan.profile) {
      const command = { ...axialZemCommand(plan.profile, this.index), angularAccelLimit: plan.angularAccel };
      if (view.permitsPointing && !view.permitsPointing(command, dt)) {
        return false;
      }
      const planned = { ...view, angularAccel: plan.angularAccel };
      return axialZemOnPlan(planned, goal, vernierControlFrame(view, goal, dt), plan.profile, this.index, dt);
    }
    if (plan.kind === 'coast') {
      return coastArrivalTicks(view, goal, dt) === this.ticksLeft;
    }
    if (!Number.isFinite(this.ticksLeft)) {
      // No trajectory was certified. A changed velocity or bearing can make
      // the same goal reachable even when the engine ratings are unchanged.
      return false;
    }
    const frame = vernierControlFrame(view, goal, dt);
    const n = this.ticksLeft;
    const steady = velocityOnly({ ...view, accel: this.authority }, goal, frame, n, dt, false);
    if (plan.kind === 'fixed') {
      if (view.angVel !== 0) {
        return false;
      }
      // The terminal velocity-only mode deliberately ignores a position error
      // already within half tolerance. Validate that executed command, rather
      // than an affine profile which the controller no longer requests.
      if (steady) {
        const limit = directionalAcceleration(steady, view.heading, view.accel, 0);
        return length(steady) <= limit;
      }
      return fixedAxisTicks(frame, view, this.ticksLeft, dt, ePilotKind.Zem) === this.ticksLeft;
    }
    if (plan.kind === 'impulse') {
      const impulse = deadbeat(frame, 1, dt);
      if (view.reachesInOneTick) {
        return view.reachesInOneTick(impulse, goal, dt);
      }
      return fitsOneTick(frame, directionalAcceleration(impulse, view.heading, view.accel, view.rcsAccel), dt);
    }
    // A disturbance must not leave an old RCS deadline certified. The norm is
    // convex over the affine profile, so its two ends bound every future push.
    const ends = zemProfile(frame, n, dt);
    let peak = Math.max(length(ends.first), length(ends.last));
    if (steady) {
      peak = length(steady);
    }
    const time = n * dt;
    // The endpoint expression contains at most eight chained roundings. Keep
    // operand scale here because a small final push can subtract large terms.
    const scale = (length(frame.w) + length(frame.u)) / time + 6 * length(frame.r) / (time * time);
    return peak <= view.rcsAccel + roundingBound(8) * (view.rcsAccel + scale);
  }

  steer(view: VernierView, goal: Goal, dt: number): VernierCommand {
    const newGoal = !this.goal || !sameGoal(this.goal, goal, this.elapsed * dt);
    this.authority = Math.max(this.authority, view.accel, view.rcsAccel);
    this.arrived = this.hasArrived(view, goal, dt);
    if (newGoal) {
      this.goal = copyGoal(goal);
      this.elapsed = 0;
      this.retimes = 0;
      this.plan = null;
    }
    if (this.arrived) {
      this.ticksLeft = 0;
      this.elapsed++;
      return { accel: ZERO };
    }
    let plan = this.plan;
    if (!plan || !this.validPlan(view, goal, dt)) {
      if (this.plan && !newGoal) {
        this.retimes++;
      }
      plan = selectPlan(view, goal, dt);
      this.plan = plan;
      this.ticksLeft = plan.ticks;
      this.index = 0;
      this.previousRcs = view.rcsAccel;
    }
    const frame = vernierControlFrame(view, goal, dt);
    let command: VernierCommand = { accel: ZERO };
    if (Number.isFinite(this.ticksLeft) && this.ticksLeft > 0) {
      if (plan.profile) {
        command = { ...axialZemCommand(plan.profile, this.index), angularAccelLimit: plan.angularAccel };
      } else if (plan.kind !== 'coast') {
        // Increasing mass-specific RCS authority can buy an earlier endpoint.
        // Norm convexity makes the two affine endpoints sufficient for all ticks.
        if (plan.kind === 'rcs' && view.rcsAccel > this.previousRcs && this.previousRcs > 0 && this.ticksLeft > 2) {
          const earlier = zemProfile(frame, this.ticksLeft - 1, dt);
          if (Math.max(length(earlier.first), length(earlier.last)) <= view.rcsAccel) {
            this.ticksLeft--;
          }
        }
        const n = this.ticksLeft;
        let first: Vec2;
        if (n === 1 || n === 2) {
          first = deadbeat(frame, n, dt);
        } else {
          first = zemProfile(frame, n, dt).first;
        }
        const steady = velocityOnly({ ...view, accel: this.authority }, goal, frame, n, dt, false);
        if (steady) {
          first = steady;
        }
        command = { accel: first };
      }
      this.ticksLeft--;
      this.index++;
    }
    this.previousRcs = view.rcsAccel;
    this.elapsed++;
    return command;
  }

  estimate(view: VernierView, goal: Goal, dt: number): LegEstimate {
    if (this.hasArrived(view, goal, dt)) {
      return { ticks: 0, deltaV: 0 };
    }
    if (this.plan && this.validPlan(view, goal, dt)) {
      const plan = this.plan;
      let deltaV = plan.deltaV;
      if (plan.profile) {
        deltaV = axialZemDeltaV(plan.profile, dt, this.index);
      } else if (Number.isFinite(this.ticksLeft) && plan.kind !== 'coast') {
        deltaV = estimatedDeltaV(vernierControlFrame(view, goal, dt), this.ticksLeft, dt);
      }
      return { ticks: this.ticksLeft, deltaV };
    }
    const plan = selectPlan(view, goal, dt);
    return { ticks: plan.ticks, deltaV: plan.deltaV };
  }

  clone(): VernierZemPilot {
    // Plans and their coefficient vectors are immutable after selection.
    const copy = Object.assign(new VernierZemPilot(), this);
    if (this.goal) {
      copy.goal = copyGoal(this.goal);
    }
    return copy;
  }
}
