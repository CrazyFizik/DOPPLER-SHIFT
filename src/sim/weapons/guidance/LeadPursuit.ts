import { length, type Vec2 } from '../../vec';
import { eGuidanceLaw } from '../enums';
import { WEAPON_TUNING } from '../tuning';
import { PurePursuit } from './PurePursuit';
import { TorpedoGuidance, type IGuidanceInput } from './TorpedoGuidance';

/** Lead pursuit cancels transverse relative velocity onto a constant-bearing intercept. */
export class LeadPursuit extends TorpedoGuidance
{
    private readonly _responseTime: number;
    private readonly _fallback: PurePursuit;

    public constructor(responseTime = WEAPON_TUNING.guidance.pursuitTime_s)
    {
        super();
        this._responseTime = responseTime;
        this._fallback = new PurePursuit(responseTime);
    }

    public get Law(): eGuidanceLaw { return eGuidanceLaw.LeadPursuit; }

    /** First positive intercept at constant speed. The predicted range must close on this branch. */
    public static LeadDirection(target: Vec2, speed: number): Vec2 | null
    {
        const crossing = Math.abs(target.y);
        if (speed <= 0 || crossing > speed) return null;
        // Match the target's transverse speed. The larger longitudinal root arrives first.
        const forward = Math.sqrt((speed - crossing) * (speed + crossing));
        if (forward <= target.x) return null;
        return { x: forward / speed, y: target.y / speed };
    }

    public Request(input: IGuidanceInput): Vec2 | null
    {
        const { Own: own, Target: target } = input;
        if (!target) return null;
        // Cruise specifies closure. Convert to a speed in the launch frame before testing intercept feasibility.
        const planned = Math.hypot(Math.max(0, target.x + input.Cruise), target.y);
        const gained = length(own);
        const speed = Math.min(gained + input.DeltaVLeft, Math.max(gained, input.Cruise, planned));
        const lead = LeadPursuit.LeadDirection(target, speed);
        // A placed target may still be unreachable at this speed. Keep closing on the known point.
        if (!lead) return this._fallback.Request(input);
        // CBDR: drive transverse velocity u_y to target crossing velocity q_y without braking closure along LOS.
        return { x: 0, y: (target.y - own.y) / this._responseTime };
    }
}
