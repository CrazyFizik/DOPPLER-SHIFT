import type { Vec2 } from '../../vec';
import { eGuidanceLaw } from '../enums';
import { WEAPON_TUNING } from '../tuning';
import { TorpedoGuidance, type IGuidanceInput } from './TorpedoGuidance';

/** Pure PN turns normal to the velocity gained since launch. No range or Doppler is required. */
export class PureProportionalNavigation extends TorpedoGuidance
{
    private readonly _navigationConstant: number;

    public constructor(navigationConstant = WEAPON_TUNING.guidance.navigationConstant)
    {
        super();
        this._navigationConstant = navigationConstant;
    }

    public get Law(): eGuidanceLaw { return eGuidanceLaw.PureProportional; }
    public get NavigationConstant(): number { return this._navigationConstant; }

    public Request(input: IGuidanceInput): Vec2
    {
        const gain = this._navigationConstant * input.BearingRate;
        return { x: -input.Own.y * gain, y: input.Own.x * gain };
    }
}
