import { SameTime } from '../../clock';
import { add, dot, fromAngle, scale, sub, type Vec2 } from '../../vec';
import { spherePass } from '../physics/stepGeometry';
import type { Aim, BearingAim, DatedAim, DatedPoint, IBearing } from './AimPoint';
import { WEAPON_TUNING } from '../tuning';

type Estimate = { readonly aim: Readonly<DatedAim> };

/** A direction is expressed in world axes. The fix source identifies the observing frame. */
export class TargetEstimate
{
    private constructor() {}

    public static Direction(angle: number, time: number): BearingAim & { time: number }
    {
        return Object.freeze({ time, bearing: Object.freeze({ Angle_rad: angle, Rate_rad_s: null }) });
    }

    /** Copy only the observable fields, including on restore. */
    public static Local(bearing: IBearing, time: number, close: boolean): BearingAim & { time: number }
    {
        const { Angle_rad, Rate_rad_s, Radial_kms } = bearing;
        return Object.freeze({ time, close, bearing: Object.freeze({
            Angle_rad, Rate_rad_s, ...(Radial_kms !== undefined && { Radial_kms }),
        }) });
    }

    /** The close indication and the motor use the same signed observation or launch-frame projection. */
    public static Closing(bearing: IBearing, own: Vec2, los?: Vec2): number
    {
        return bearing.Radial_kms === undefined ? dot(own, los ?? fromAngle(bearing.Angle_rad)) : -bearing.Radial_kms;
    }

    private static Position(aim: DatedPoint, time: number): Vec2
    {
        return add(aim.pos, scale(aim.vel, time - aim.time));
    }

    /** Only a point can coast in Cartesian space. A gap forgets rate, Doppler and proximity. */
    public static Project({ aim }: Estimate, time: number): Aim
    {
        const fresh = SameTime(time, aim.time);
        if (aim.bearing) return fresh ? aim : TargetEstimate.Direction(aim.bearing.Angle_rad, aim.time);
        return { pos: TargetEstimate.Position(aim, time), vel: aim.vel, acceleration: fresh ? aim.acceleration : undefined };
    }

    /** Evaluate both ends of the completed interval against the same command estimate. */
    public static Passed(round: Estimate & { readonly pos: Readonly<Vec2> }, start: Vec2, time: number, dt: number, checkFrom = 0): boolean
    {
        if (checkFrom >= 1 || round.aim.bearing) return false;
        const from = TargetEstimate.Position(round.aim, time - dt);
        const to = TargetEstimate.Position(round.aim, time);
        const radius = WEAPON_TUNING.guidance.pastCheck_km;
        const pass = spherePass(sub(from, start), sub(to, round.pos), radius, checkFrom);
        return pass.passed && pass.distance < radius;
    }
}
