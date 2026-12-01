import { dot, length, scale, sub, type Vec2 } from '../vec';
import { goalFrame, onTrack, tolerances, type Goal, type LegEstimate, type VectorView } from './flightPilot';

/** Equal-impulse SIE brake. Entry acceleration limits the first tick; later mass loss
 * only increases authority. This O(1) law is not a minimum-time variable-mass brake.
 * The exhaust parameter is retained for callers; it affects fuel, not these moments. */
export function rocketBrakingDistance(speed: number, acceleration: number, _ve: number, turnTicks: number, dt: number): number {
  const burns = Math.max(1, Math.ceil(speed / (acceleration * dt)));
  return speed * dt * (turnTicks + (burns - 1) / 2);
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

/** Recognize the SIE stopping marker and retain its equal-impulse schedule as mass falls.
 * The continuum availableDeltaV is an upper estimate, not a discrete fuel certificate. */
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
  // The measured marker determines N even after a previously unobserved powered tick.
  let burns = Math.round(2 * (projected / (speed * dt) - turn) + 1);
  if (scheduledTicks > 0) burns = scheduledTicks - turn;
  if (!Number.isSafeInteger(burns) || burns < 1) return null;
  const distance = speed * dt * (turn + (burns - 1) / 2);
  if (!onTrack(Math.abs(projected - distance), 0, tolerance)) return null;
  const impulse = speed / burns;
  if (!onTrack(0, burns * Math.max(0, impulse - view.accel * dt), tolerance)) return null;
  return { ticks: turn + burns, deltaV: speed, accel: scale(direction, impulse / dt), ticksBeforeBurn: turn, spin: 0 };
}
