import type { Vec2 } from '../../vec';
import { eGuidanceLaw } from '../enums';
import { WEAPON_TUNING } from '../tuning';
import { TorpedoGuidance, type IGuidanceInput } from './TorpedoGuidance';

/** Pure pursuit in the game cancels the velocity across the current bearing. */
export class PurePursuit extends TorpedoGuidance
{
    private readonly _responseTime: number;

    public constructor(responseTime = WEAPON_TUNING.guidance.pursuitTime_s)
    {
        super();
        this._responseTime = responseTime;
    }

    public get Law(): eGuidanceLaw { return eGuidanceLaw.Pursuit; }

    public Request(input: IGuidanceInput): Vec2
    {
        return { x: 0, y: -input.Own.y / this._responseTime };
    }
}
