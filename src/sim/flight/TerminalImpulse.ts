import { add, angleOf, length, scale, sub, type Vec2 } from '../vec';
import { atGoal, goalFrame, tolerances, type Goal, type VectorView } from './flightPilot';
import { inertialAlignsAtEntry } from './inertial/actuator';
import type { InertialView } from './inertial/dynamics';
import { fitsOneTick } from './vector/oneTick';

/** A one-tick endpoint fixes the required impulse. The installed drive decides
 * whether it can deliver that impulse at entry, including projection and cutoff. */
export class TerminalImpulse
{
    private constructor() {}

    public static Reaches(next: VectorView, goal: Goal, dt: number): boolean
    {
        const moved = goal.vel ? { ...goal, pos: add(goal.pos, scale(goal.vel, dt)) } : goal;
        return atGoal(next, moved, dt);
    }

    public static Inertial(view: InertialView, goal: Goal, dt: number): Vec2 | null
    {
        if (!(view.accel > 0)) return null;
        const frame = goalFrame(view, goal);
        const impulse = sub(frame.u, frame.w);
        const deltaV = length(impulse);
        const tolerance = tolerances(view, goal, dt);
        if (deltaV > view.accel * dt + tolerance.vel) return null;
        const acceleration = scale(impulse, 1 / dt);
        if (view.reachesInOneTick)
        {
            // Bound the displacement added to free drift before trying a full plant step.
            if (length(sub(frame.r, scale(frame.w, dt))) > deltaV * dt + tolerance.pos) return null;
            return view.reachesInOneTick(acceleration, goal, dt) ? acceleration : null;
        }

        // An isolated guidance view has no plant. Keep the analytic SIE certificate.
        let budget = view.availableDeltaV ?? Infinity;
        const ve = view.exhaustVelocity;
        if (ve !== undefined) budget = -ve * Math.expm1(-budget / ve);
        const converted = { ...frame, r: sub(frame.r, scale(impulse, dt / 2)) };
        if (deltaV > budget || !fitsOneTick(converted, view.accel, dt)) return null;
        if (deltaV > 0 && !inertialAlignsAtEntry(view, angleOf(impulse), undefined, 0, dt)) return null;
        return acceleration;
    }
}
