import { add, angleOf, length, scale, sub, type Vec2 } from '../../vec';
import { attitudeCoastTicks, coastTicksToEntry, type AttitudeLimits } from '../attitude';
import { ZERO, type GoalFrame, type LegEstimate } from '../flightPilot';
import { solveImpulseMoments } from '../switchingBurns';
import { zemProfile } from '../vector/zem';
import type { VernierView } from './pilot';
import { bangBangForTicks, planDeltaV, primaryAxis, type AxisPlan, type BangBangPlan } from '../vector/bangBang';

interface VernierBurn {
  readonly ticks: number;
  readonly slewTicks: number;
  readonly accel: Vec2;
}

/** Two fixed world directions. The translation channel can deliver its full
 * acceleration along either direction while the hull slews. */
export interface VernierBurnPlan {
  readonly burns: readonly [VernierBurn, VernierBurn];
  readonly slewFraction: number;
}

/** Solve endpoint velocity and displacement for two fixed-direction arcs. The jets
 * deliver a fraction of each arc's acceleration until the main engine can line up. */
export function solveVernierArcs(frame: GoalFrame, ticks: number, firstTicks: number, dt: number, firstTurn: number, secondTurn: number,
  slewFraction: number): VernierBurnPlan {
  const secondTicks = ticks - firstTicks;
  const firstTime = firstTicks * dt;
  const secondTime = secondTicks * dt;
  const t = ticks * dt;
  const t1 = Math.min(firstTicks, firstTurn) * dt;
  const t2 = Math.min(secondTicks, secondTurn) * dt;
  // F = ∫ throttle dt. J = ∫ (T-t) throttle dt. Sum the positive moments
  // of each interval to retain resolution even with very weak verniers.
  const aligned1 = firstTime - t1;
  const aligned2 = secondTime - t2;
  const f1 = slewFraction * t1 + aligned1;
  const f2 = slewFraction * t2 + aligned2;
  const j1 = slewFraction * t1 * (t - t1 / 2) + aligned1 * (secondTime + aligned1 / 2);
  const j2 = slewFraction * t2 * (secondTime - t2 / 2) + aligned2 * aligned2 / 2;
  const impulse = solveImpulseMoments(frame, t, j1 / f1, j2 / f2);
  const a1 = scale(impulse.first, 1 / f1);
  const a2 = scale(impulse.last, 1 / f2);
  return {
    burns: [{ ticks: firstTicks, slewTicks: firstTurn, accel: a1 },
    { ticks: secondTicks, slewTicks: secondTurn, accel: a2 }], slewFraction
  };
}

/** Equal weighted burn durations give equal and opposite impulses at rest at both
 * endpoints. The first capacity grows with the switch tick while the second falls. */
function balancedSwitch(ticks: number, firstTurn: number, secondTurn: number, ratio: number): number {
  const capacity = (n: number, turn: number) => n - (1 - ratio) * Math.min(n, turn);
  const difference = (n: number) => capacity(n, firstTurn) - capacity(ticks - n, secondTurn);
  let low = 1;
  let high = ticks - 1;
  while (high - low > 1) {
    const k = low + Math.floor((high - low) / 2);
    if (difference(k) < 0) {
      low = k;
    }
    else {
      high = k;
    }
  }
  if (Math.abs(difference(low)) <= Math.abs(difference(high))) {
    return low;
  }
  return high;
}

/** Test a deadline in closed form. The directions themselves depend on the two
 * slew durations. Try the ideal bearings, then use full half-turn bounds if the
 * corrected bearings need longer. This never rolls the ship forward in time. */
export function vernierBurnPlan(view: VernierView, frame: GoalFrame, ticks: number, dt: number,
  balanceImpulse = false): VernierBurnPlan | null {
  if (ticks < 2 || !Number.isFinite(ticks) || !(view.accel > 0 && view.rcsAccel > 0 && view.angularAccel > 0 && view.turnRate > 0)) {
    return null;
  }
  const slewCap = view.rcsAccel;
  const cap = Math.max(view.accel, slewCap);
  const ratio = slewCap / cap;
  const limits: AttitudeLimits = { accel: view.angularAccel, rate: view.turnRate, positionWeight: 1 };
  let firstTurn = 0;
  let secondTurn = 0;
  // These are three different constructions, not an iteration accuracy budget:
  // ideal directions, their measured slew times, then heading-independent turn bounds.
  for (const construction of ['ideal', 'measured-turns', 'bounded-turns'] as const) {
    let split = Math.floor(ticks / 2);
    if (balanceImpulse) {
      split = balancedSwitch(ticks, firstTurn, secondTurn, ratio);
    }
    const plan = solveVernierArcs(frame, ticks, split, dt, firstTurn, secondTurn, ratio);
    const [first, second] = plan.burns;
    if (length(first.accel) > cap || length(second.accel) > cap) {
      return null;
    }
    const firstBearing = angleOf(first.accel);
    const secondBearing = angleOf(second.accel);
    // A direction already present at entry needs no slew sample. The same
    // rule applies at the split if the second burn continues the first.
    const initialSlew = coastTicksToEntry(view, firstBearing, 0, dt);
    let firstNeed = initialSlew;
    let secondNeed = 0;
    if (length(second.accel) > slewCap) {
      if (length(first.accel) > 0 && initialSlew <= first.ticks) {
        const splitView = { heading: firstBearing, angVel: 0, angularAccel: limits.accel, turnRate: limits.rate };
        secondNeed = coastTicksToEntry(splitView, secondBearing, 0, dt);
      } else {
        const halfTurn = attitudeCoastTicks(0, 0, Math.PI, 0, limits, dt) + 1;
        secondNeed = halfTurn + Math.ceil(limits.rate / (limits.accel * dt));
      }
    }
    if (length(first.accel) <= slewCap) {
      firstNeed = 0;
    }
    if (Math.min(firstNeed, first.ticks) <= firstTurn && Math.min(secondNeed, second.ticks) <= secondTurn) {
      return plan;
    }
    // The conservative turns can move a balanced switch. Recheck their actual
    // bearings above and reject the deadline if its new split still falls short.
    if (construction === 'bounded-turns') {
      return null;
    }
    firstTurn = firstNeed;
    secondTurn = secondNeed;
    if (construction === 'measured-turns' || firstTurn >= first.ticks) {
      // From any heading, arrest the incoming rate then turn through at most π.
      const halfTurn = attitudeCoastTicks(0, 0, Math.PI, 0, limits, dt) + 1;
      firstTurn = halfTurn + Math.ceil(Math.abs(view.angVel) / (limits.accel * dt));
      secondTurn = halfTurn;
      if (firstTurn >= first.ticks) {
        secondTurn += Math.ceil(limits.rate / (limits.accel * dt));
      }
    }
  }
  return null;
}

function vernierBurnAt(plan: VernierBurnPlan, elapsed: number): Vec2 {
  let burn = plan.burns[0];
  if (elapsed >= burn.ticks) {
    elapsed -= burn.ticks;
    burn = plan.burns[1];
  }
  if (elapsed < burn.slewTicks) {
    return scale(burn.accel, plan.slewFraction);
  }
  return burn.accel;
}

function vernierImpulse(plan: VernierBurnPlan, dt: number): number {
  let impulse = 0;
  for (const burn of plan.burns) {
    const slew = Math.min(burn.ticks, burn.slewTicks);
    impulse += length(burn.accel) * (burn.ticks - slew + plan.slewFraction * slew) * dt;
  }
  return impulse;
}

/** A single-engine layout or a transfer within the isotropic RCS rating uses the
 * ordinary two-axis law. Pricing and execution select the same profile. */
export function bangProfile(view: VernierView, frame: GoalFrame, ticks: number, dt: number): VernierBurnPlan | BangBangPlan {
  const slewing = vernierBurnPlan(view, frame, ticks, dt);
  if (slewing) {
    return slewing;
  }
  return bangBangForTicks(frame, primaryAxis(frame), ticks, dt);
}

export function bangImpulse(plan: VernierBurnPlan | BangBangPlan, dt: number): number {
  if ('burns' in plan) {
    return vernierImpulse(plan, dt);
  }
  return planDeltaV(plan);
}

export function estimateBangBurns(view: VernierView, frame: GoalFrame, ideal: number, guaranteed: number,
  dt: number): LegEstimate {
  const limits = { rate: view.turnRate, accel: view.angularAccel, positionWeight: 1 };
  let lower = ideal - 1;
  let ticks = Math.min(guaranteed, ideal + attitudeCoastTicks(0, 0, Math.PI, 0, limits, dt));
  let plan = vernierBurnPlan(view, frame, ticks, dt);
  // The upper bound is a feasible uniform burn or the isotropic RCS solution.
  // A flyby can have disjoint windows. Only a positively tested deadline is used.
  while (!plan && ticks < guaranteed) {
    const increase = Math.max(1, ticks - lower);
    lower = ticks;
    ticks = Math.min(guaranteed, ticks + 2 * increase);
    plan = vernierBurnPlan(view, frame, ticks, dt);
  }
  if (!plan) {
    const vectorPlan = bangBangForTicks(frame, primaryAxis(frame), ticks, dt);
    return { ticks, deltaV: planDeltaV(vectorPlan) };
  }
  while (ticks - lower > 1) {
    const middle = Math.floor((lower + ticks) / 2);
    const trial = vernierBurnPlan(view, frame, middle, dt);
    if (trial) {
      ticks = middle;
      plan = trial;
    } else {
      lower = middle;
    }
  }
  return { ticks, deltaV: vernierImpulse(plan, dt) };
}

function axisBurn(plan: AxisPlan, tick: number, dt: number): number {
  const before = Math.round(plan.t1 / dt);
  if (tick < before) {
    return plan.a1;
  }
  if (plan.switchTick && tick === before) {
    return plan.switchTick.a;
  }
  return plan.a2;
}

export function bangAcceleration(plan: VernierBurnPlan | BangBangPlan, elapsed: number, dt: number): Vec2 {
  if ('burns' in plan) {
    return vernierBurnAt(plan, elapsed);
  }
  const along = axisBurn(plan.axes[0], elapsed, dt);
  const across = axisBurn(plan.axes[1], elapsed, dt);
  return { x: plan.e1.x * along + plan.e2.x * across, y: plan.e1.y * along + plan.e2.y * across };
}

export interface BurnReference {
  readonly plan: VernierBurnPlan | BangBangPlan;
  readonly frame: GoalFrame;
  readonly ticks: number;
  readonly elapsed: number;
}

/** Track one nominal burn with a minimum-effort correction for the measured error. Advance
 * the reference with its nominal acceleration so the next tick can observe any new error. */
export function trackBurn(reference: BurnReference, measured: GoalFrame, dt: number): { accel: Vec2; next: BurnReference } {
  const { plan, frame, ticks, elapsed } = reference;
  const burn = bangAcceleration(plan, elapsed, dt);
  const error = { r: sub(measured.r, frame.r), w: sub(measured.w, frame.w), u: ZERO };
  const accel = add(burn, zemProfile(error, ticks - elapsed, dt).first);
  const nextFrame = {
    r: sub(frame.r, scale(add(frame.w, scale(burn, dt / 2)), dt)),
    w: add(frame.w, scale(burn, dt)),
    u: frame.u,
  };
  return { accel, next: { plan, ticks, frame: nextFrame, elapsed: elapsed + 1 } };
}
