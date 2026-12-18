import { eGuidanceLaw } from './enums';
import { WEAPON_TUNING } from './tuning';

/** Signed acceleration normal to the line of sight, km/s². The motor limits the result. */
export class Steering
{
    private constructor() {}

    public static Lateral(law: eGuidanceLaw, drift: number, turnSpeed: number, bearingRate: number, targetAcceleration: number): number
    {
        const tuning = WEAPON_TUNING.guidance;
        switch (law)
        {
            case eGuidanceLaw.Pursuit:
                return -drift / tuning.pursuitTime_s;
            case eGuidanceLaw.Proportional:
                return tuning.navigationConstant * turnSpeed * bearingRate;
            case eGuidanceLaw.Augmented:
                return tuning.navigationConstant * (turnSpeed * bearingRate + 0.5 * targetAcceleration);
        }
    }
}
