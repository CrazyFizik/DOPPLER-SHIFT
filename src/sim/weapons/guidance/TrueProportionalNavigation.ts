import type { Vec2 } from '../../vec';
import { eGuidanceLaw } from '../enums';
import { WEAPON_TUNING } from '../tuning';
import { TorpedoGuidance, type IGuidanceInput } from './TorpedoGuidance';

/** True PN turns normal to the line of sight, scaled by positive observed closure. */
export class TrueProportionalNavigation extends TorpedoGuidance
{
    private readonly _navigationConstant: number;

    public constructor(navigationConstant = WEAPON_TUNING.guidance.navigationConstant)
    {
        super();
        this._navigationConstant = navigationConstant;
    }

    public get Law(): eGuidanceLaw { return eGuidanceLaw.TrueProportional; }
    public get NavigationConstant(): number { return this._navigationConstant; }

    public Request(input: IGuidanceInput): Vec2
    {
        const closure = Math.max(0, input.Closure);
        return { x: 0, y: this._navigationConstant * closure * input.BearingRate };
    }
}
