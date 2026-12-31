import { RadiansPerDegree } from '../sensors/signals/Signature';
import type { Vec2 } from '../vec';
import type { PdsBlueprint } from '../weapons/catalog/pdsBlueprints';

/** Physical part of a paid shot. No track, allegiance, launcher or selected source enters the test. */
export class DefencePattern
{
    public constructor(private readonly _origin: Readonly<Vec2>, private readonly _centre: Readonly<Vec2>,
        private readonly _model: Pick<PdsBlueprint, 'range_km' | 'patternSpread_deg'>) {}

    /** CIWS angular barrage radius at the aimed distance: R_aim * tan(patternSpread_deg). */
    public static Radius_km(origin: Readonly<Vec2>, centre: Readonly<Vec2>, spread_deg: number): number
    {
        if (spread_deg <= 0) return 0;
        const aimRange = Math.hypot(centre.x - origin.x, centre.y - origin.y);
        return aimRange * Math.tan(spread_deg * RadiansPerDegree);
    }

    public get Radius(): number
    {
        return DefencePattern.Radius_km(this._origin, this._centre, this._model.patternSpread_deg);
    }

    public Resolve<T extends { readonly id: number; readonly pos: Readonly<Vec2> }>(rounds: readonly T[]): T | null
    {
        let closest: T | null = null;
        let distance = this.Radius;
        for (const round of rounds)
        {
            const offset = Math.hypot(round.pos.x - this._centre.x, round.pos.y - this._centre.y);
            if (offset > distance || (offset === distance && closest && round.id >= closest.id)) continue;
            if (Math.hypot(round.pos.x - this._origin.x, round.pos.y - this._origin.y) > this._model.range_km) continue;
            distance = offset;
            closest = round;
        }
        return closest;
    }
}
