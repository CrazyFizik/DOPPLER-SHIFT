import { dot, length, scale, sub, type Vec2 } from '../vec';
import { goalFrame, onTrack, roundingBound, tolerances, type BrakeSchedule, type Goal, type LegEstimate, type VectorView } from './flightPilot';

/** Shortest equal-impulse brake at entry authority. F/m, a*dt and v/(a*dt)
 * can put an integral burn just above its boundary. */
export function brakeBurns(speed: number, acceleration: number, dt: number): number
{
    const count = speed / (acceleration * dt);
    return Math.max(1, Math.ceil(count * (1 - roundingBound(3))));
}

/** SIE displacement divided by entry speed, in seconds. */
export function brakingDrift(turnTicks: number, burns: number, dt: number): number
{
    return dt * (turnTicks + (burns - 1) / 2);
}

/** Velocity-first drift over the dark ticks and the decreasing exit speeds.
 * The exhaust parameter affects fuel, not these moments. */
export function rocketBrakingDistance(speed: number, acceleration: number, _ve: number, turnTicks: number, dt: number): number
{
    return speed * brakingDrift(turnTicks, brakeBurns(speed, acceleration, dt), dt);
}

/**
 * Fastest post-kick speed u that still permits a stop after w dark turn ticks.
 * SIE drifts once at u now, w times during the slew, then brakes by q = A dt
 * per tick with a fractional last kick. For n = ceil(u/q) this covers
 * dt [(w+n)u - q n(n-1)/2]. Invert the breakpoints u = n q, then the
 * linear segment. The rationalised root also works for very short moves.
 */
export function brakingSpeed(distance: number, accel: number, dt: number, turnTicks = 0): number
{
    if (!(distance > 0 && accel > 0) || !Number.isFinite(turnTicks)) return 0;
    const q = accel * dt;
    const b = turnTicks + 0.5;
    const z = 2 * distance / (q * dt);
    const burns = Math.max(1, Math.ceil(z / (Math.sqrt(b * b + z) + b)));
    return (distance / dt + q * burns * (burns - 1) / 2) / (turnTicks + burns);
}

export interface RocketBrake {
  ticks: number;
  deltaV: number;
  accel: Vec2;
  ticksBeforeBurn: number;
  spin: 0;
}

/** Fuel certificate for this recognized equal-impulse STOP only. For a draining mass,
 * m_N/m_0 = (1 - dv/(N*Ve))^N, so continuum budget B permits
 * dv_N = -N*Ve*expm1(-B/(N*Ve)). A missing budget retains the caller's unlimited-fuel
 * assumption. Ordinary waypoint ETA estimates are not certified by this function. */
export function rocketBrakeEstimate(view: VectorView, goal: Goal, dt: number, brake: RocketBrake): LegEstimate {
  let available = Infinity;
  if (view.availableDeltaV !== undefined) {
    available = view.availableDeltaV;
  }
  if (view.exhaustVelocity !== undefined) {
    const powered = brake.ticks - brake.ticksBeforeBurn;
    const exhaustScale = powered * view.exhaustVelocity;
    available = -exhaustScale * Math.expm1(-available / exhaustScale);
  }
  let ticks = brake.ticks;
  if (brake.deltaV > available + tolerances(view, goal, dt).vel) {
    ticks = Infinity;
  }
  return { ticks, deltaV: brake.deltaV };
}

/** Advance the booking on a physical step, never on an estimate or pilot change. */
export function advanceBrake(plan: BrakeSchedule): BrakeSchedule | undefined
{
    if (plan.wait > 0) return { wait: plan.wait - 1, burns: plan.burns };
    if (plan.burns > 1) return { wait: 0, burns: plan.burns - 1 };
    return undefined;
}

/** A fresh plotted point can use a direct brake only when the shortest
 * equal-impulse brake lands there. A generated STOP keeps both phases
 * across pilot changes. Position verifies the clock, never defines it. */
export function tryRocketBrake(view: VectorView, goal: Goal, dt: number,
  alignmentTicks?: (direction: Vec2) => number, scheduledTicks = 0): RocketBrake | null {
  if (view.accel <= 0) return null;
  const { r, w, u } = goalFrame(view, goal);
  if (u.x !== 0 || u.y !== 0) return null;
  const speed = length(w);
  if (speed === 0) return null;
  const along = scale(w, 1 / speed);
  const projected = dot(r, along);
  const tolerance = tolerances(view, goal, dt);
  if (!onTrack(length(sub(r, scale(along, projected))), 0, tolerance)) return null;
  const direction = scale(along, -1);
  const turn = alignmentTicks?.(direction) ?? 0;
  if (!Number.isFinite(turn)) return null;
  if (goal.brake && goal.brake.wait !== turn) return null;
  const burns = goal.brake?.burns ?? (scheduledTicks > 0
      ? scheduledTicks - turn : brakeBurns(speed, view.accel, dt));
  if (!Number.isSafeInteger(burns) || burns < 1) return null;
  const distance = speed * brakingDrift(turn, burns, dt);
  if (!onTrack(Math.abs(projected - distance), 0, tolerance)) return null;
  const impulse = speed / burns;
  if (!onTrack(0, burns * Math.max(0, impulse - view.accel * dt), tolerance)) return null;
  return { ticks: turn + burns, deltaV: speed, accel: scale(direction, impulse / dt), ticksBeforeBurn: turn, spin: 0 };
}
