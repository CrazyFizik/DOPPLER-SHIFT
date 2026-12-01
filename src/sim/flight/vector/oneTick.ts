import { add, length, scale, sub } from '../../vec';
import { roundingBound, type GoalFrame } from '../flightPilot';

/** On one constant-acceleration tick the exit velocity fixes the impulse. Only its trapezoidal
 * displacement is reachable. Allow the roundings of the velocity difference, norm and limit
 * (three), and of the endpoint sum, product, difference and displacement norm (four). */
export function fitsOneTick(frame: GoalFrame, acceleration: number, dt: number): boolean {
  const speeds = length(frame.w) + length(frame.u);
  const impulse = length(sub(frame.u, frame.w));
  const miss = sub(frame.r, scale(add(frame.w, frame.u), dt / 2));
  return impulse <= acceleration * dt + roundingBound(3) * speeds
    && length(miss) <= roundingBound(4) * (length(frame.r) + dt * speeds);
}
