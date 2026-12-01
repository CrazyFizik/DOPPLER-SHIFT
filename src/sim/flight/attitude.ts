import { wrapAngle } from '../vec';
import { FLOAT32_EPSILON } from './flightPilot';

// Attitude control helpers for the inertial and vernier hulls (M5–M8).
// A bounded angular acceleration u changes the rate from ω to ω′ = ω + u·dt. With exit-rate
// weight c = positionWeight, the numerical heading change is [(1−c)ω + cω′]·dt. The helper
// default c=1/2 is the trapezoidal rule; current production controllers pass c=1 for SIE.
// A pilot supplies a target direction ψ* and, optionally, its tracking spin Ω.
//
//   1. Test endpoint alignment. For e = ψ* − ψ, the required rate is
//        ω′ = [e/dt − (1−c)ω]/c,   u = (e − ω·dt)/(c·dt²).
//      It must satisfy |u| ≤ α and |ω′| ≤ Ω_max. When a tracking spin is supplied, also require
//      |ω′ − Ω| ≤ c·α·dt: the next target moves by Ω·dt, so its next alignment acceleration
//      is (Ω − ω′)/(c·dt). Without a requested spin this tracking condition is omitted.
//
//   2. Otherwise slew over a whole number N of steps to the target and terminal rate. The
//      feasible node rates are bounded above by min(ω+i·β, Ω_max, Ω+(N−i)·β), β=α·dt, and
//      below by its mirrored envelope. Blends remain feasible. Their trapezoidal angle sums
//      gain the endpoint correction (c−1/2)·dt·(ω_N−ω_0), giving the exact reachable interval
//      for the selected discrete rule. Reachability includes equivalent angles e+2πk.
//      Apply the first step of the blend for the requested feasible horizon, or the shortest
//      reachable horizon; its remaining rates form a feasible tail from the next state.
//
// These helpers certify endpoint alignment, not permission to ignite. The legacy ticks
// convention counts N−1 steps before that endpoint step. Callers own the force sample and
// ignition policy: SIE thrust uses the entry bearing, so completing a slew at this tick's
// endpoint prepares a later burn. M5/M6 adapt that horizon in their actuator helpers;
// M7/M8 allocate main/RCS forces separately. Physical kernels perform the actual propagation.
// The hull sets authority limits. Angle and rate comparisons allow numerical roundoff.

export interface AttitudeLimits {
  /** Angular acceleration, rad/s². */
  accel: number;
  /** Turn rate cap, rad/s. */
  rate: number;
  /** Weight of the exit rate in the angular position update; defaults to the trapezoidal 1/2. */
  positionWeight?: number;
}

function positionWeight(limits: AttitudeLimits): number {
  return limits.positionWeight ?? 0.5;
}

function angularDisplacement(initial: number, final: number, dt: number, limits: AttitudeLimits): number {
  const weight = positionWeight(limits);
  if (weight === 0.5) {
    return (initial + final) / 2 * dt;
  }
  return ((1 - weight) * initial + weight * final) * dt;
}

/** One tick of attitude: the new rate, the heading change, and whether the nose is on target. */
export interface AttitudeStep {
  angVel: number;
  turn: number;
  aligned: boolean;
}

/** Upper bound on the duration of a rest-to-rest half turn, including tick boundaries. */
function longestSlew(limits: AttitudeLimits, dt: number): number {
  return (Math.PI / limits.rate + limits.rate / limits.accel) / dt + 2;
}

/** A computed slew can accumulate one wrapped-heading rounding per tick. Bound its use for
 * declaring alignment by the game's float32 resolution of one tick of angular control. */
function tickRate(limits: AttitudeLimits, dt: number): number {
  return Math.min(limits.rate, limits.accel * dt);
}

function headingRoundoff(limits: AttitudeLimits, dt: number): number {
  const accumulated = longestSlew(limits, dt) * Math.PI * Number.EPSILON;
  const tickResolution = FLOAT32_EPSILON * tickRate(limits, dt) * dt / 2;
  return Math.min(accumulated, tickResolution);
}

/** Whether the measured entry bearing already equals a requested force bearing within angular arithmetic roundoff. */
export function attitudeOnBearing(heading: number, target: number, limits: AttitudeLimits, dt: number): boolean {
  let slack = Math.PI * Number.EPSILON;
  if (limits.accel > 0 && limits.rate > 0) {
    slack = headingRoundoff(limits, dt);
  }
  return Math.abs(wrapAngle(target - heading)) <= slack;
}

function rateRoundoff(limits: AttitudeLimits, dt: number): number {
  const accumulated = longestSlew(limits, dt) * limits.rate * Number.EPSILON;
  const tickResolution = FLOAT32_EPSILON * tickRate(limits, dt);
  return Math.min(accumulated, tickResolution);
}

/** Σᵢ₌₀..N min(a + i·β, cap, b + (N − i)·β): integer sums of three lines in closed form. */
function envelopeSum(initialRate: number, targetRate: number, ticks: number, rateStep: number, cap: number): number {
  function lineSum(intercept: number, slope: number, first: number, last: number): number {
    if (last < first) {
      return 0;
    }
    const count = last - first + 1;
    return count * intercept + (slope * (first + last) * count) / 2;
  }
  const reachesCap = (cap - initialRate) / rateStep;
  const leavesCap = ticks - (cap - targetRate) / rateStep;
  const rampsMeet = (targetRate - initialRate + ticks * rateStep) / (2 * rateStep);
  let riseEnd = rampsMeet;
  let fallStart = rampsMeet;
  if (reachesCap < leavesCap) {
    riseEnd = reachesCap;
    fallStart = leavesCap;
  }
  const lastRiseTick = Math.min(ticks, Math.max(-1, Math.floor(riseEnd)));
  const firstFallTick = Math.max(lastRiseTick + 1, Math.min(ticks + 1, Math.ceil(fallStart)));
  const risingSum = lineSum(initialRate, rateStep, 0, lastRiseTick);
  const cappedSum = cap * Math.max(0, firstFallTick - lastRiseTick - 1);
  const fallingSum = lineSum(targetRate + ticks * rateStep, -rateStep, firstFallTick, ticks);
  return risingSum + cappedSum + fallingSum;
}

/** Smallest and largest heading change over n ticks from rate a to rate b. */
export function reach(initialRate: number, targetRate: number, tickCount: number, limits: AttitudeLimits, dt: number): [number, number] {
  const rateStep = limits.accel * dt;
  const ends = (initialRate + targetRate) / 2;
  const up = envelopeSum(initialRate, targetRate, tickCount, rateStep, limits.rate) - ends;
  const low = -envelopeSum(-initialRate, -targetRate, tickCount, rateStep, limits.rate) - ends;
  const shift = (positionWeight(limits) - 0.5) * dt * (targetRate - initialRate);
  return [low * dt + shift, up * dt + shift];
}

/** Ticks for which a slew from rate a to rate b exists at all (the end rates are within reach). */
function minTicks(initialRate: number, targetRate: number, limits: AttitudeLimits, dt: number): number {
  return Math.max(1, Math.ceil((Math.abs(targetRate - initialRate) - rateRoundoff(limits, dt)) / (limits.accel * dt)));
}

/** The first n′ > n where `ok` holds, for an `ok` that fails at n and, past n, fails only on one run of ticks. */
function firstFrom(tickCount: number, ok: (m: number) => boolean): number {
  let lo = tickCount;
  let step = 1;
  let hi = Math.min(tickCount + step, Number.MAX_SAFE_INTEGER);
  while (!ok(hi)) {
    if (hi === Number.MAX_SAFE_INTEGER) {
      return Infinity;
    }
    lo = hi;
    step *= 2;
    hi = Math.min(tickCount + step, Number.MAX_SAFE_INTEGER);
  }
  while (hi - lo > 1) {
    const mid = lo + Math.floor((hi - lo) / 2);
    if (ok(mid)) {
      hi = mid;
    } else {
      lo = mid;
    }
  }
  return hi;
}

/**
 * The fewest ticks of a slew by e from rate a to rate b (rates within the cap). Feasibility is not
 * monotone in N: the largest reachable angle grows with N at the envelope's peak rate, which can be
 * negative at first (a nose that must end turning backwards loses angle with every extra tick before
 * it gains), so up(N) is convex and low(N) concave in N. Each bound therefore fails on one run of N
 * at most; the search steps past whichever run it is in until both bounds hold.
 */
export function slewTicks(angleError: number, initialRate: number, targetRate: number, limits: AttitudeLimits, dt: number): number {
  const slack = headingRoundoff(limits, dt);
  const below = (m: number) => angleError <= reach(initialRate, targetRate, m, limits, dt)[1] + slack;
  const above = (m: number) => angleError >= reach(initialRate, targetRate, m, limits, dt)[0] - slack;
  let tickCount = minTicks(initialRate, targetRate, limits, dt);
  while (Number.isSafeInteger(tickCount)) {
    if (!below(tickCount)) {
      tickCount = firstFrom(tickCount, below);
    } else if (!above(tickCount)) {
      tickCount = firstFrom(tickCount, above);
    } else {
      return tickCount;
    }
  }
  return Infinity;
}

const revolution = 2 * Math.PI;

/** Pick the equivalent turn closest to zero in the reachable interval. e is the wrapped error. */
function angleInRange(angleError: number, low: number, up: number, slack: number): number | null {
  if (angleError < low - slack) {
    angleError += revolution * Math.ceil((low - slack - angleError) / revolution);
  } else if (angleError > up + slack) {
    angleError += revolution * Math.floor((up + slack - angleError) / revolution);
  }
  if (angleError < low - slack || angleError > up + slack) {
    return null;
  }
  return angleError;
}

/** Choose an actual turn for a specified arrival tick. */
function angleInTicks(angleError: number, initialRate: number, targetRate: number, tickCount: number, limits: AttitudeLimits, dt: number): number | null {
  if (tickCount < minTicks(initialRate, targetRate, limits, dt)) {
    return null;
  }
  const [low, up] = reach(initialRate, targetRate, tickCount, limits, dt);
  return angleInRange(angleError, low, up, headingRoundoff(limits, dt));
}

/** The rate cap bounds all turns that could beat the direct arc, including multi-revolution slews. */
function fastestHeadingSlew(angleError: number, initialRate: number, targetRate: number, limits: AttitudeLimits, dt: number): { ticks: number; angle: number } {
  let ticks = slewTicks(angleError, initialRate, targetRate, limits, dt);
  let angle = angleError;
  if (!Number.isFinite(ticks)) {
    return { ticks, angle };
  }
  const maxStep = limits.rate * dt;
  const slack = headingRoundoff(limits, dt);
  const travel = (ticks - 1) * maxStep + slack;
  if (travel < revolution - Math.abs(angleError) || (initialRate === 0 && targetRate === 0)) {
    return { ticks, angle };
  }
  const first = Math.ceil((-travel - angleError) / revolution);
  const last = Math.floor((travel - angleError) / revolution);
  for (let k = first; k <= last; k++) {
    const candidate = angleError + k * revolution;
    if (k === 0 || Math.abs(candidate) > (ticks - 1) * maxStep + slack) {
      continue;
    }
    const duration = slewTicks(candidate, initialRate, targetRate, limits, dt);
    if (duration < ticks) {
      ticks = duration;
      angle = candidate;
    }
  }
  return { ticks, angle };
}

/** Can the nose land on the target this tick and keep tracking it? Returns the new rate or null. */
function alignNow(angleError: number, angularVelocity: number, spin: number | undefined, limits: AttitudeLimits, dt: number): AttitudeStep | null {
  const slack = headingRoundoff(limits, dt);
  const weight = positionWeight(limits);
  if (limits.rate * dt + slack >= revolution - Math.abs(angleError)) {
    // The endpoint rate w' fixes the travelled angle to (w+w')dt/2. This also works on a
    // coarse tick where the nose can cross the angle seam more than once.
    const rateStep = limits.accel * dt;
    let low = Math.max(-limits.rate, angularVelocity - rateStep);
    let up = Math.min(limits.rate, angularVelocity + rateStep);
    if (spin !== undefined) {
      low = Math.max(low, spin - weight * rateStep);
      up = Math.min(up, spin + weight * rateStep);
    }
    const angle = angleInRange(angleError, angularDisplacement(angularVelocity, low, dt, limits),
      angularDisplacement(angularVelocity, up, dt, limits), slack);
    if (angle === null) {
      return null;
    }
    angleError = angle;
  }
  const angularAcceleration = (angleError - angularVelocity * dt) / (weight * dt * dt);
  let next = (angleError / dt - (1 - weight) * angularVelocity) / weight;
  if (weight === 0.5) {
    next = (2 * angleError) / dt - angularVelocity;
  }
  const accelerationSlack = slack / (weight * dt * dt);
  const rateSlack = slack / (weight * dt);
  if (Math.abs(angularAcceleration) > limits.accel + accelerationSlack) {
    return null;
  }
  if (Math.abs(next) > limits.rate + rateSlack) {
    return null;
  }
  if (spin !== undefined && Math.abs(next - spin) > weight * limits.accel * dt + rateSlack) {
    return null;
  }
  return { angVel: Math.max(-limits.rate, Math.min(limits.rate, next)), turn: angleError, aligned: true };
}

function clampRate(rate: number, limits: AttitudeLimits): number {
  return Math.max(-limits.rate, Math.min(limits.rate, rate));
}

function terminalRate(spin: number | undefined, limits: AttitudeLimits): number {
  if (spin === undefined) {
    return 0;
  }
  return clampRate(spin, limits);
}

/** Unsteerable heading after n ticks. Zero torque preserves spin; a zero rate setting with
 * torque damps the rate by β per tick. The final partial braking tick uses the same trapezoid
 * as the physical step. These cases have no finite active slew for a roundoff estimate. */
function passiveStep(angleError: number, angularVelocity: number, spin: number | undefined, tickCount: number, limits: AttitudeLimits, dt: number): AttitudeStep {
  const rateStep = limits.accel * dt;
  let turn = angularVelocity * dt * tickCount;
  let next = angularVelocity;
  if (rateStep > 0) {
    const full = Math.min(tickCount, Math.floor(Math.abs(angularVelocity) / rateStep));
    next = Math.sign(angularVelocity) * Math.max(0, Math.abs(angularVelocity) - full * rateStep);
    turn = (angularVelocity + next) / 2 * (full * dt);
    if (tickCount > full) {
      turn += next * dt / 2;
      next = 0;
    }
  }
  turn += (positionWeight(limits) - 0.5) * dt * (next - angularVelocity);
  return { angVel: next, turn, aligned: Math.abs(wrapAngle(angleError - turn)) <= Math.PI * Number.EPSILON
    && (spin === undefined || Math.abs(next - spin) <= positionWeight(limits) * rateStep) };
}

/** Certify immediate alignment or the first passive passage through the bearing. A braking
 * nose can also hold its final heading. With free spin a later revolution can coincide with a
 * tick even when the first pass misses; unscheduled searches do not enumerate revolutions. */
function passiveCoastTicks(angleError: number, angularVelocity: number, spin: number | undefined, limits: AttitudeLimits, dt: number): number {
  const at = (tickCount: number): AttitudeStep => passiveStep(angleError, angularVelocity, spin, tickCount, limits, dt);
  if (at(1).aligned) {
    return 0;
  }
  if (angularVelocity === 0 || (limits.accel === 0 && spin !== undefined && spin !== angularVelocity)) {
    return Infinity;
  }
  let distance = Math.sign(angularVelocity) * angleError;
  if (distance <= 0) {
    distance += revolution;
  }
  let end = Math.ceil(distance / (Math.abs(angularVelocity) * dt));
  if (limits.accel > 0) {
    end = Math.ceil(Math.abs(angularVelocity) / (limits.accel * dt));
  }
  if (!Number.isSafeInteger(end)) {
    return Infinity;
  }
  let low = 1;
  let high = Math.max(1, end);
  while (high - low > 1) {
    const middle = low + Math.floor((high - low) / 2);
    if (Math.abs(at(middle).turn) < distance) {
      low = middle;
    } else {
      high = middle;
    }
  }
  for (const tickCount of [low, high, end]) {
    if (at(tickCount).aligned) {
      return tickCount - 1;
    }
  }
  return Infinity;
}

/**
 * Ticks the drive stays dark before it can fire along `target` (spinning at `spin`), from heading
 * and rate now: 0 when it can align this tick.
 */
export function attitudeCoastTicks(heading: number, angVel: number, target: number, spin: number | undefined, limits: AttitudeLimits, dt: number): number {
  const angleError = wrapAngle(target - heading);
  if (limits.accel === 0 || limits.rate === 0) {
    return passiveCoastTicks(angleError, angVel, spin, limits, dt);
  }
  if (alignNow(angleError, angVel, spin, limits, dt) !== null) {
    return 0;
  }
  return fastestHeadingSlew(angleError, angVel, terminalRate(spin, limits), limits, dt).ticks - 1;
}

/**
 * Can the drive fire along `target` (spinning at `spin`) exactly `ticks` ticks from now, dark until
 * then? With ticks = 0: can it fire this tick.
 */
export function attitudeAlignsIn(heading: number, angVel: number, target: number, spin: number | undefined, ticks: number, limits: AttitudeLimits, dt: number): boolean {
  const angleError = wrapAngle(target - heading);
  if (limits.accel === 0 || limits.rate === 0) {
    return Number.isSafeInteger(ticks + 1) && ticks >= 0 && passiveStep(angleError, angVel, spin, ticks + 1, limits, dt).aligned;
  }
  if (ticks === 0) {
    return alignNow(angleError, angVel, spin, limits, dt) !== null;
  }
  return angleInTicks(angleError, angVel, terminalRate(spin, limits), ticks + 1, limits, dt) !== null;
}

/**
 * Can a nose on a direction that turns by at most `turn` per tick, that per-tick turn changing by at
 * most `step` from one tick to the next, stay on it every tick? Tracking lands the nose exactly each
 * tick, so its rate rings about the direction's spin: from a slew that ends on the spin, the ring is
 * at most `step`/dt, and the next tick can still land only within α·dt/2 of the spin (alignNow). So
 * step ≤ α·dt²/2, and the spin itself within the cap.
 */
export function attitudeTracks(turn: number, step: number, limits: AttitudeLimits, dt: number): boolean {
  if (limits.accel === 0 || limits.rate === 0) {
    return step === 0 && turn <= limits.rate * dt;
  }
  const slack = headingRoundoff(limits, dt);
  return turn <= limits.rate * dt + slack && step <= positionWeight(limits) * limits.accel * dt * dt + slack;
}

/**
 * Can a nose that lands on one direction turning at `spinIn` land `angle` further on, turning at
 * `spinOut`, after `ticks` dark ticks (a turn planned inside a burn)?
 */
export function attitudeTurnsIn(angle: number, spinIn: number, spinOut: number | undefined, ticks: number, limits: AttitudeLimits, dt: number): boolean {
  if (limits.accel === 0 || limits.rate === 0) {
    return attitudeAlignsIn(0, spinIn, angle, spinOut, ticks, limits, dt);
  }
  return angleInTicks(wrapAngle(angle), clampRate(spinIn, limits), terminalRate(spinOut, limits), ticks + 1, limits, dt) !== null;
}

/**
 * One tick toward `target` (or, without a target, a rate-damping hold). `ticks` is how many dark
 * ticks the pilot plans before the burn: the nose lines up on exactly that tick when it can.
 */
export function attitudeStep(heading: number, angVel: number, target: number | null, spin: number | undefined, limits: AttitudeLimits, dt: number, ticks = 0): AttitudeStep {
  if (target === null) {
    const next = angVel - Math.sign(angVel) * Math.min(Math.abs(angVel), limits.accel * dt);
    return { angVel: next, turn: angularDisplacement(angVel, next, dt, limits), aligned: false };
  }
  const angleError = wrapAngle(target - heading);
  // With no active slew, follow free spin. A zero commanded rate cap with live torque
  // requests damping. Neither case has a finite longest slew to use for roundoff.
  if (limits.accel === 0 || limits.rate === 0) {
    const step = passiveStep(angleError, angVel, spin, 1, limits, dt);
    return { ...step, aligned: ticks === 0 && step.aligned };
  }
  if (ticks === 0) {
    const aligned = alignNow(angleError, angVel, spin, limits, dt);
    if (aligned !== null) {
      return aligned;
    }
  }
  const targetRate = terminalRate(spin, limits);
  let tickCount = ticks + 1;
  let angle = null;
  if (ticks > 0) {
    angle = angleInTicks(angleError, angVel, targetRate, tickCount, limits, dt);
  }
  if (angle === null) {
    const fastest = fastestHeadingSlew(angleError, angVel, targetRate, limits, dt);
    if (!Number.isFinite(fastest.ticks)) {
      return { angVel, turn: angVel * dt, aligned: false };
    }
    angle = fastest.angle;
    tickCount = fastest.ticks;
  }
  const rateStep = limits.accel * dt;
  const [low, up] = reach(angVel, targetRate, tickCount, limits, dt);
  let share = 1;
  if (up > low) {
    share = Math.max(0, Math.min(1, (angle - low) / (up - low)));
  }
  const upper = Math.min(angVel + rateStep, limits.rate, targetRate + (tickCount - 1) * rateStep);
  const lower = Math.max(angVel - rateStep, -limits.rate, targetRate - (tickCount - 1) * rateStep);
  const next = lower + share * (upper - lower);
  return { angVel: next, turn: angularDisplacement(angVel, next, dt, limits), aligned: false };
}
