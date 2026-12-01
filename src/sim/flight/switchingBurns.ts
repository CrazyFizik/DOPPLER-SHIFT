import { length, scale, sub, type Vec2 } from '../vec';
import type { GoalFrame } from './flightPilot';
import { rocketBurnPositionWeight } from './massLaws';

interface Impulses {
  first: Vec2;
  last: Vec2;
}

/**
 * Solve for the two world-space velocity impulses that reach the measured endpoint.
 * Each arm is the mean time from delivery of its impulse to arrival, in seconds.
 * Then I1 + I2 = u - w and c1 I1 + c2 I2 = r - w T. The arcs must be
 * nonempty and ordered (c1 > c2). Slew time and partial thrust enter through T
 * and the two arms. The hull checks whether it can deliver the resulting impulses.
 */
export function solveImpulseMoments(frame: GoalFrame, totalSeconds: number, firstArm: number, lastArm: number): Impulses {
  const dv = sub(frame.u, frame.w);
  const displacement = sub(frame.r, scale(frame.w, totalSeconds));
  const first = scale(sub(displacement, scale(dv, lastArm)), 1 / (firstArm - lastArm));
  return { first, last: sub(dv, first) };
}

/**
 * Two constant mean-acceleration arcs with dark ticks before ignition and at the switch.
 * At constant mass, each impulse acts at the middle of its arc. For a rocket each tick
 * delivers the same Δv within that arc, but its instantaneous acceleration rises while
 * fuel flows. Its position weight moves the effective time arm by (weight - 1/2) dt.
 * Re-evaluate that shift with the solved impulses until the endpoint residual stops improving.
 */
export function switchingImpulses(frame: GoalFrame, dt: number, wait: number, first: number,
  gap: number, last: number, exhaust?: number): Impulses {
  const time = (wait + first + gap + last) * dt;
  const firstArm = (first / 2 + gap + last) * dt;
  const lastArm = last * dt / 2;
  let result = solveImpulseMoments(frame, time, firstArm, lastArm);
  if (exhaust === undefined) {
    return result;
  }

  const displacement = sub(frame.r, scale(frame.w, time));
  let best = result;
  let bestMiss = Infinity;
  for (; ;) {
    const a = firstArm + dt * (rocketBurnPositionWeight(length(result.first) / (first * exhaust)) - 0.5);
    const b = lastArm + dt * (rocketBurnPositionWeight(length(result.last) / (last * exhaust)) - 0.5);
    const miss = length(sub(sub(displacement, scale(result.first, a)), scale(result.last, b)));
    if (!(miss < bestMiss)) {
      return best;
    }
    if (miss === 0) {
      return result;
    }
    best = result;
    bestMiss = miss;
    result = solveImpulseMoments(frame, time, a, b);
  }
}
