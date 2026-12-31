import { eIntegrationMethod } from '../physics/enums';
import { angleOf, dot, fromAngle, length, scale, sub, type Vec2 } from '../vec';
import type { AxialCommand, ConstantMassAxial, VariableMassAxial } from './axial/dynamics';
import { atGoal, tolerances, type Goal } from './flightPilot';
import { sameHull, sampleHull, type HullSample, type HullState, type HullStep } from './hull';
import type { ConstantMassInertial, InertialCommand, VariableMassInertial } from './inertial/dynamics';

type Drive = ConstantMassAxial | VariableMassAxial | ConstantMassInertial | VariableMassInertial;
type Command = AxialCommand & InertialCommand;

/** Final two samples of a free-heading stop on an axial drive. SIE burns
 * along the entry nose. Both axial families can turn during that burn
 * without changing its impulse or spending additional propellant. */
export class AxialStop
{
    private _prepared: { sample: HullSample; point: Vec2 } | null = null;

    public Clone(): AxialStop
    {
        const copy = new AxialStop();
        // The snapshot is immutable. Each flight consumes its own permission.
        copy._prepared = this._prepared;
        return copy;
    }

    public Step(drive: Drive, entry: HullState, request: Command, goal: Goal | null, dt: number): HullStep
    {
        const planned = AxialStop.Advance(drive, entry, request, dt);
        const prepared = this._prepared;
        this._prepared = null;
        if (drive.integrationMethod !== eIntegrationMethod.SemiImplicitEuler || !goal || goal.via
            || goal.brake || entry.propellant <= 0
            || (goal.vel && length(goal.vel) > 0) || (goal.arrive && length(goal.arrive) > 0)) return planned;

        const mid = planned.state;
        if (mid.vel.x === 0 && mid.vel.y === 0) return planned;
        const view = { pos: mid.pos, vel: mid.vel, accel: drive.accelNow(mid.propellant) };
        const tol = tolerances(view, goal, dt);
        const onPoint = length(sub(mid.pos, goal.pos)) <= tol.pos;
        const continuing = prepared && prepared.point.x === goal.pos.x
            && prepared.point.y === goal.pos.y && sameHull(prepared.sample, entry, dt);
        // Preserve the planner's approach until it would reach both ordinary
        // tolerances, or this is the second sample of a verified continuation.
        if (continuing || (onPoint && length(mid.vel) <= tol.vel))
        {
            const finish = AxialStop.Finish(drive, entry, goal, dt);
            if (finish) return finish;
        }

        // Point the second burn only when the original bearing cannot finish.
        if (!onPoint || length(mid.vel) > view.accel * dt || AxialStop.Finish(drive, mid, goal, dt)) return planned;
        const heading = angleOf(scale(mid.vel, -1));
        const first = AxialStop.Advance(drive, entry, { ...request, heading, targetHeading: heading, pointingTicks: 1, spin: 0 }, dt);
        if (!AxialStop.SameTranslation(mid, first.state) || !AxialStop.Finish(drive, first.state, goal, dt)) return planned;
        this._prepared = { sample: sampleHull(first.state, dt), point: { ...goal.pos } };
        return first;
    }

    private static Finish(drive: Drive, state: HullState, goal: Goal, dt: number): HullStep | null
    {
        const nose = fromAngle(state.heading);
        const accel = Math.min(drive.accelNow(state.propellant), -dot(state.vel, nose) / dt);
        if (!(accel > 0)) return null;
        const result = this.Advance(drive, state, {
            accel: scale(nose, accel), heading: state.heading, targetHeading: state.heading, spin: 0, pointingTicks: 1,
        }, dt);
        const end = result.state;
        if (end.vel.x !== 0 || end.vel.y !== 0 || end.angVel !== 0) return null;
        return atGoal({ ...end, accel: drive.accelNow(end.propellant) }, goal, dt) ? result : null;
    }

    private static SameTranslation(a: HullState, b: HullState): boolean
    {
        return a.pos.x === b.pos.x && a.pos.y === b.pos.y && a.vel.x === b.vel.x && a.vel.y === b.vel.y
            && a.propellant === b.propellant;
    }

    private static Advance(drive: Drive, entry: HullState, request: Command, dt: number): HullStep
    {
        if ('angularAccelNow' in drive) return drive.step(entry, request, dt);
        const { state, throttle, saturation } = drive.step(entry, request, dt);
        return { state: { ...state, angVel: 0 }, throttle, saturation };
    }
}
