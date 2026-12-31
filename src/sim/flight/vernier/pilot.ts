import { add, angleOf, dot, length, scale, sub } from '../../vec';
import { atGoal, coastArrivalTicks, copyGoal, deadbeat, estimateCoast, goalFrame, onTrack, sameGoal, tolerances, THRUST_MARGIN, type Goal, type GoalFrame, type LegEstimate, type VectorView } from '../flightPilot';
import { attitudeCoastTicks } from '../attitude';
import { bangBangPeak, planBangBang, planDeltaV, primaryAxis } from '../vector/bangBang';
import { estimatedDeltaV, zemArrivalTicks, zemProfile } from '../vector/zem';
import { fitsOneTick } from '../vector/oneTick';
import { rocketBrakeEstimate, tryRocketBrake } from '../rocketBrake';
import { fixedAxisTicks } from './fixedAxis';
import { directionalAcceleration, type VernierCommand } from './dynamics';
import { bangImpulse, bangProfile, estimateBangBurns } from './twoBurns';
import { ePilotKind } from '../enums';

export interface VernierView extends VectorView {
  heading: number;
  angVel: number;
  turnRate: number;
  /** Effective maximum from the dedicated rotation channel, in rad/s². */
  angularAccel: number;
  /** Effective maximum from the dedicated translation channel, in km/s². */
  rcsAccel: number;
  /** Seconds of propellant at maximum simultaneous main and RCS flow. */
  fullFlowSeconds?: number;
  /** Apply one candidate command and test both boundaries against the moved waypoint. */
  reachesInOneTick?: (accel: VernierCommand['accel'], goal: Goal, dt: number) => boolean;
  /** Whether the actuator's existing fuel reserve leaves this pointing command unchanged. */
  permitsPointing?: (command: VernierCommand, dt: number) => boolean;
}

/** Coordinate change for the kick-drift plant. With xBar=x-h*v/2,
 * semi-implicit Euler becomes the trapezoidal double integrator used by the
 * closed-form moment helpers. This is exact for the default held acceleration,
 * including arbitrary dark ticks; it is not a margin or a terminal snap. */
export function vernierControlFrame(view: VectorView, goal: Goal, dt: number): GoalFrame {
  const frame = goalFrame(view, goal);
  return { ...frame, r: sub(frame.r, scale(sub(frame.u, frame.w), dt / 2)) };
}

type ReferenceLaw = ePilotKind.Zem | ePilotKind.BangBang;

/** Price an isotropic reference from the supplied measurements, without another pilot.
 * Vernier owns the coast/STOP policy and chooses which rating forms this surrogate.
 * Only the profile feasibility and moment calculations are shared mathematical helpers. */
function estimateReference(law: ReferenceLaw, view: VectorView, goal: Goal, dt: number,
  minimumTicks: 1 | 2 = 1): LegEstimate {
  if (atGoal({ ...view, accel: Math.max(view.accel, 0) }, goal, dt)) {
    return { ticks: 0, deltaV: 0 };
  }
  let noDrive = view.accel <= 0;
  if (law === ePilotKind.BangBang) {
    noDrive = !(view.accel > 0);
  }
  if (noDrive) {
    return estimateCoast(view, goal, dt);
  }
  const brake = tryRocketBrake(view, goal, dt);
  if (brake && brake.ticks >= minimumTicks) {
    return rocketBrakeEstimate(view, goal, dt, brake);
  }
  const frame = vernierControlFrame(view, goal, dt);
  if (law === ePilotKind.Zem) {
    const ticks = zemArrivalTicks(frame, minimumTicks, dt, view.accel);
    if (!Number.isFinite(ticks)) {
      return { ticks, deltaV: Infinity };
    }
    return { ticks, deltaV: estimatedDeltaV(frame, ticks, dt) };
  }
  const plan = planBangBang(frame, view.accel * (1 - THRUST_MARGIN), dt, primaryAxis(frame), minimumTicks);
  return { ticks: plan.ticks, deltaV: planDeltaV(plan) };
}

/** Estimate whole ticks and translational Δv. The reference budgets slew time and
 * assumes the current thrust ratings. Propellant spent on rotation is measured by the hull. */
export function estimateLeg(view: VernierView, goal: Goal, dt: number, law: ReferenceLaw): LegEstimate {
  const coast = coastArrivalTicks(view, goal, dt);
  if (coast !== null) {
    return { ticks: coast, deltaV: 0 };
  }
  // This tick's allocator uses the entry heading. The forward cap includes both
  // drives, whereas the sideways cap can be only the translation jets.
  const frame = vernierControlFrame(view, goal, dt);
  const impulse = sub(frame.u, frame.w);
  const firstLimit = directionalAcceleration(impulse, view.heading, view.accel, view.rcsAccel);
  // The actual mixed-flow burn has a different position centroid on M8. Once
  // supplied by the plant, this check owns the one-tick boundary; the constant-
  // acceleration surrogate below may only search from the second tick onward.
  let minimumTicks: 1 | 2 = 1;
  if (view.reachesInOneTick !== undefined) {
    const tolerance = tolerances(view, goal, dt);
    const deltaV = length(impulse);
    const possibleImpulse = deltaV <= (view.accel + view.rcsAccel) * dt + tolerance.vel;
    const possiblePosition = length(sub(frame.r, scale(frame.w, dt))) <= deltaV * dt + tolerance.pos;
    if (possibleImpulse && possiblePosition && view.reachesInOneTick(deadbeat(frame, 1, dt), goal, dt)) {
      return { ticks: 1, deltaV };
    }
    minimumTicks = 2;
  } else if (fitsOneTick(frame, firstLimit, dt)) {
    return { ticks: 1, deltaV: length(impulse) };
  }
  // A spinning hull without verniers cannot steer its nose. Neither
  // guidance law plans timed impulses from a freely rotating main engine.
  if (view.rcsAccel === 0 && view.angVel !== 0) {
    return { ticks: Infinity, deltaV: Infinity };
  }
  const drive = { pos: view.pos, vel: view.vel, accel: Math.max(view.accel, view.rcsAccel) };
  if (drive.accel === 0) {
    return { ticks: Infinity, deltaV: Infinity };
  }
  const ideal = estimateReference(law, drive, goal, dt, minimumTicks);
  if (view.rcsAccel === 0 && view.accel > 0 && view.angVel === 0 && ideal.ticks > 0) {
    const ticks = fixedAxisTicks(frame, view, ideal.ticks, dt, law);
    if (!Number.isFinite(ticks)) {
      return { ticks: Infinity, deltaV: Infinity };
    }
    return { ticks, deltaV: length(sub(frame.u, frame.w)) };
  }
  if (!(view.rcsAccel > 0 && view.accel > 0)) {
    return ideal;
  }

  // The translation channel can supply its rated acceleration in any direction
  // throughout a turn. This estimate does not require main-engine thrust.
  const guaranteed = estimateReference(law, { ...drive, accel: view.rcsAccel }, goal, dt, minimumTicks);
  if (ideal.ticks === 1 || view.turnRate <= 0 || view.angularAccel <= 0) {
    return guaranteed;
  }
  // A forward flyby can have a narrow window before any reversal becomes
  // necessary. For a stop the uniform brake is only an upper bound. Include
  // the cost of slewing and see whether a two-burn transfer beats it.
  const sum = add(frame.w, frame.u);
  if (dot(sum, sum) > 0 && view.angVel === 0) {
    const tick = Math.round(2 * dot(frame.r, sum) / (dot(sum, sum) * dt));
    if (tick >= 2 && tick < guaranteed.ticks) {
      const time = tick * dt;
      const miss = length(sub(frame.r, scale(sum, time / 2)));
      const mean = scale(sub(frame.u, frame.w), 1 / time);
      const limit = directionalAcceleration(mean, view.heading, view.accel, view.rcsAccel);
      // The uniform push must land on the point within the plan rule, like every other plan.
      if (onTrack(miss, 0, tolerances(view, goal, dt))) {
        if (length(mean) <= limit) {
          if (law === ePilotKind.BangBang) {
            if (frame.u.x === 0 && frame.u.y === 0 && ideal.ticks < tick) {
              return estimateBangBurns(view, frame, ideal.ticks, tick, dt);
            }
            return { ticks: tick, deltaV: bangImpulse(bangProfile(view, frame, tick, dt), dt) };
          }
          return { ticks: tick, deltaV: length(sub(frame.u, frame.w)) };
        }
        // Arbitrarily padding a uniform flyby can reverse the first burn.
        // Try a rising ZEM profile with the same bearing throughout the slew.
        if (law === ePilotKind.Zem) {
          const ramp = rampFromRest(view, frame, dt, limit, tick);
          if (ramp && ramp.ticks < guaranteed.ticks) {
            return ramp;
          }
          return guaranteed;
        }
      }
    }
  }

  if (law === ePilotKind.BangBang) {
    return estimateBangBurns(view, frame, ideal.ticks, guaranteed.ticks, dt);
  }
  const limits = { rate: view.turnRate, accel: view.angularAccel, positionWeight: 1 };
  // Changing the deadline changes both burn directions. Price the turns for the
  // selected profile. Each retry increases the deadline by whole ticks.
  let ticks = Math.min(ideal.ticks, guaranteed.ticks);
  while (ticks < guaranteed.ticks) {
    const profile = zemProfile(frame, ticks, dt);
    const firstBearing = angleOf(profile.first);
    const firstTurn = attitudeCoastTicks(view.heading, view.angVel, firstBearing, 0, limits, dt);
    const brakingTurn = attitudeCoastTicks(firstBearing, 0, angleOf(profile.last), 0, limits, dt);
    const required = ideal.ticks + firstTurn + brakingTurn;
    if (required <= ticks) {
      break;
    }
    ticks = Math.min(required, guaranteed.ticks);
  }
  return { ticks, deltaV: estimatedDeltaV(frame, ticks, dt) };
}

/** From relative rest, a collinear exit velocity can be reached with one rising affine burn. */
function rampFromRest(view: VernierView, frame: GoalFrame, dt: number, initialLimit: number, uniformTicks: number): LegEstimate | null {
  // The caller already checked r = u*T/2 within position roundoff for this case.
  if (frame.w.x !== 0 || frame.w.y !== 0) {
    return null;
  }
  const speed = length(frame.u);
  // The first ZEM sample vanishes at N = (3*uniformTicks + 1)/2.
  // Take the last integer strictly below N so its direction survives rounding.
  const ticks = uniformTicks + Math.floor(uniformTicks / 2);
  if (ticks < 2 || !Number.isSafeInteger(ticks)) {
    return null;
  }
  const profile = zemProfile(frame, ticks, dt);
  const first = length(profile.first);
  const last = length(profile.last);
  if (dot(profile.first, frame.u) < 0 || dot(profile.last, frame.u) <= 0 || first > last) {
    return null;
  }
  if (last > view.accel + view.rcsAccel) {
    return null;
  }

  const limits = { rate: view.turnRate, accel: view.angularAccel, positionWeight: 1 };
  let aligned = attitudeCoastTicks(view.heading, 0, angleOf(frame.u), 0, limits, dt) + 1;
  if (first === 0) {
    aligned++;
  } // The first tick commands no turn.
  // The capsule radius along the burn can only grow as the nose turns towards it.
  // Bound every pre-alignment request by the radius at the initial heading.
  const progress = Math.min(aligned, ticks - 1) / (ticks - 1);
  if (first + (last - first) * progress > initialLimit) {
    return null;
  }
  return { ticks, deltaV: speed };
}

function profilePeak(law: ReferenceLaw, frame: GoalFrame, ticks: number, dt: number): number {
  if (law === ePilotKind.Zem) {
    const ends = zemProfile(frame, ticks, dt);
    return Math.max(length(ends.first), length(ends.last));
  }
  return bangBangPeak(frame, primaryAxis(frame), ticks, dt);
}

/** Track the translational deadline for one leg, including ballistic arrival, changes in
 * thrust as the tank drains and a fresh estimate after a missed deadline. */
export class ArrivalTime {
  goal: Goal | null = null;
  ticks = 0;
  elapsed = 0;
  retimes = 0;
  private previousAccel = 0;
  private authority = 0;
  private gainedTicks = 0;
  arrived = false;
  coasting = false;

  hasArrived(view: VectorView & { rcsAccel?: number }, goal: Goal, dt: number): boolean {
    const accel = Math.max(this.authority, view.accel, view.rcsAccel ?? 0);
    return atGoal({ ...view, accel }, goal, dt);
  }

  estimate(view: VernierView, goal: Goal, dt: number, law: ReferenceLaw): LegEstimate {
    if (this.hasArrived(view, goal, dt)) {
      return { ticks: 0, deltaV: 0 };
    }
    return estimateLeg(view, goal, dt, law);
  }

  public Invalidate(): void
  {
      this.goal = null;
  }

  update(view: VernierView, goal: Goal, dt: number, law: ReferenceLaw): void {
    const newGoal = !this.goal || !sameGoal(this.goal, goal, this.elapsed * dt);
    const drive = Math.max(view.accel, view.rcsAccel);
    const cutoff = this.previousAccel > 0 && drive === 0;
    // Preserve the powered arrival tolerance when the last impulse empties the tank.
    this.authority = Math.max(this.authority, drive);
    this.arrived = this.hasArrived(view, goal, dt);
    if (newGoal || cutoff) {
      this.goal = copyGoal(goal);
      this.elapsed = 0;
      this.retimes = 0;
      this.gainedTicks = 0;
      this.ticks = 0;
    }
    if (this.arrived) {
      this.ticks = 0;
    } else if (this.ticks <= 0 || !Number.isFinite(this.ticks)) {
      let estimate: LegEstimate;
      // A refusal is not a missed deadline. In particular a passive spin
      // changes the one-tick opportunity even with no translation jets.
      if (this.ticks <= 0 && !newGoal && !cutoff && view.rcsAccel > 0) {
        // Reprice the first miss with the main drive and its actual slew time.
        // If that recovery also misses, rely on the all-direction jet disk.
        this.retimes++;
        estimate = estimateReference(law, { pos: view.pos, vel: view.vel, accel: view.rcsAccel }, goal, dt);
        if (this.retimes === 1)
        {
            const fresh = estimateLeg(view, goal, dt, law);
            if (fresh.ticks < estimate.ticks) estimate = fresh;
        }
      } else {
        estimate = estimateLeg(view, goal, dt, law);
      }
      this.ticks = estimate.ticks;
      this.coasting = estimate.deltaV === 0;
    }
    if (!newGoal && Number.isFinite(this.ticks) && this.ticks > 2 && this.previousAccel > 0 && drive > this.previousAccel) {
      // Test the next earlier whole tick at the updated mass. These bounds cover
      // the complete vector profile even if the nose has yet to turn.
      // For a rest-to-rest double integrator, time is proportional to 1/sqrt(A).
      // For a general flyby this is only a cheap trigger for testing a deadline,
      // not a reachable-time formula. The full profile must still fit the RCS
      // disk below, so no claimed saving bypasses that independent check.
      this.gainedTicks += this.ticks * (1 - Math.sqrt(this.previousAccel / drive));
      if (this.gainedTicks >= 1 && profilePeak(law, vernierControlFrame(view, goal, dt), this.ticks - 1, dt) <= view.rcsAccel) {
        this.ticks--;
        this.gainedTicks--;
      }
    }
    this.previousAccel = drive;
    this.elapsed++;
    if (this.coasting && this.ticks > 0) {
      this.ticks--;
    }
  }

  clone(): ArrivalTime {
    const copy = Object.assign(new ArrivalTime(), this);
    if (this.goal) {
      copy.goal = copyGoal(this.goal);
    }
    return copy;
  }
}
