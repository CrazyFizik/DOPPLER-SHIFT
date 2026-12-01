import type { Vec2 } from '../vec';

/** Explicit physical resolution for rest, independent of world position, timestep,
 * integrator and pilot. These are dimensional floors, not a claim about binary64
 * roundoff: Number.EPSILON by itself has no velocity units.
 *
 * Linear: 1e-13 km/s = 0.1 nm/s, at most 0.36 micrometres per game hour.
 * Angular: 1e-12 rad/s, at most 3.6e-9 radians per game hour.
 * The linear floor also stays below the stock RCS-only arrival-speed tolerance.
 * Ships are regularized at physical tick boundaries, never at RK/Verlet stages.
 * No position, heading, fuel or navigation target is snapped to a desired value. */
export const REST_THRESHOLDS = {
  linearSpeed: 1e-13,
  angularSpeed: 1e-12,
} as const;

/** Test the whole speed, so a small transverse component of a moving ship survives. */
export function zeroSmallLinearVelocity(velocity: Vec2): Vec2 {
  if (Math.hypot(velocity.x, velocity.y) <= REST_THRESHOLDS.linearSpeed) {
    return { x: 0, y: 0 };
  }
  return velocity;
}

/** Both spin directions use the same absolute rest resolution. */
export function zeroSmallAngularVelocity(velocity: number): number {
  if (Math.abs(velocity) <= REST_THRESHOLDS.angularSpeed) {
    return 0;
  }
  return velocity;
}
