import type { AimPoint, DatedPoint } from './AimPoint';
import { SameTime } from '../../clock';
import { add, scale, sub, type Vec2 } from '../../vec';
import { eGuidanceLaw } from '../enums';
import { WEAPON_TUNING } from '../tuning';
import { TorpedoGuidance, type IGuidanceInput } from './TorpedoGuidance';

/** Augmented PN adds a filtered estimate of target acceleration to the LOS-normal correction. */
export class AugmentedProportionalNavigation extends TorpedoGuidance
{
    private readonly _navigationConstant: number;

    public constructor(navigationConstant = WEAPON_TUNING.guidance.navigationConstant)
    {
        super();
        this._navigationConstant = navigationConstant;
    }

    public get Law(): eGuidanceLaw { return eGuidanceLaw.Augmented; }
    public get NavigationConstant(): number { return this._navigationConstant; }

    public Request(input: IGuidanceInput): Vec2
    {
        const closure = Math.max(0, input.Closure);
        const demand = closure * input.BearingRate + 0.5 * input.TargetAcceleration;
        return { x: 0, y: this._navigationConstant * demand };
    }

    /** Only distinct source observations advance the filter. A projection preserves the saved estimate. */
    public override Observe(previous: DatedPoint | null, fix: AimPoint, time: number, dt: number,
        sampleInterval = dt): DatedPoint
    {
        const aim = super.Observe(previous, fix, time, dt, sampleInterval);
        if (!previous || !SameTime(time - previous.time, dt)) return aim;
        if (sampleInterval <= 0)
        {
            aim.vel = previous.vel;
            if (previous.acceleration) aim.acceleration = previous.acceleration;
            return aim;
        }
        const gain = -Math.expm1(-sampleInterval / WEAPON_TUNING.guidance.accelerationTau_s);
        const measured = scale(sub(aim.vel, previous.vel), 1 / sampleInterval);
        const prior = previous.acceleration ?? { x: 0, y: 0 };
        aim.acceleration = add(prior, scale(sub(measured, prior), gain));
        return aim;
    }
}
