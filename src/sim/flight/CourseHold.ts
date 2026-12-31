import { length, scale, sub, type Vec2 } from '../vec';
import { clampLength, tolerances, ZERO, type Goal, type VectorView } from './flightPilot';
import type { CruiseLeg } from './speedLimit';

/**
 * An order for a course and a speed. It names a velocity and no place: the ship turns, burns the difference
 * between the two velocities and coasts on. Where it is at the end of the burn is not part of the order, so
 * it spends no Δv on returning to a line. A push off the course is corrected the same way.
 */
export class CourseHold
{
    /** The goal a drive asks for: here and now, at the ordered velocity. */
    public static Goal(ship: VectorView, velocity: Vec2): Goal
    {
        return { pos: ship.pos, arrive: velocity };
    }

    public static Reached(ship: VectorView, velocity: Vec2, dt: number): boolean
    {
        return length(sub(velocity, ship.vel)) <= tolerances(ship, CourseHold.Goal(ship, velocity), dt).vel;
    }

    /** One step of the burn, in the form the speed governor hands to every drive. */
    public static Control(ship: VectorView & { rcsAccel?: number }, velocity: Vec2, dt: number): CruiseLeg
    {
        // The way from the one velocity to the other never leaves the larger of the two circles.
        const limit = Math.max(length(ship.vel), length(velocity));
        const accel = CourseHold.Reached(ship, velocity, dt) ? ZERO
            : clampLength(scale(sub(velocity, ship.vel), 1 / dt), Math.max(ship.accel, ship.rcsAccel ?? 0));
        return { index: 0, limit, active: true, command: { accel, dampRotation: true } };
    }
}
