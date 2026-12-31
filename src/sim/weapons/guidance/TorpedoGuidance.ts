import type { Vec2 } from '../../vec';
import type { eGuidanceLaw } from '../enums';
import type { AimPoint, DatedPoint } from './AimPoint';

/** Launch-frame velocity in km/s. X points along the observed line of sight, Y to its left. */
export interface IGuidanceInput
{
    readonly Own: Vec2;
    readonly Target: Vec2 | null;
    readonly Cruise: number;
    readonly DeltaVLeft: number;
    /** Positive on approach. Missing Doppler uses own progress along the bearing. */
    readonly Closure: number;
    readonly BearingRate: number;
    /** Estimated acceleration normal to the sight line, km/s². */
    readonly TargetAcceleration: number;
}

/** One law per computer. Inputs are observations, never references to the physical target. */
export abstract class TorpedoGuidance
{
    public abstract get Law(): eGuidanceLaw;
    public get NavigationConstant(): number | undefined { return undefined; }

    /** A zero turn still permits thrust. A missing solution inhibits the entire manoeuvre. */
    public abstract Request(input: IGuidanceInput): Vec2 | null;

    /** Only laws with a motion estimator need to extend the dated observation. */
    public Observe(_previous: DatedPoint | null, fix: AimPoint, time: number, _dt: number,
        _sampleInterval = _dt): DatedPoint
    {
        return { pos: fix.pos, vel: fix.vel, time };
    }
}
