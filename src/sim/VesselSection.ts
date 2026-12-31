import type { ISectionIntegrity } from './IVessel';
import { DAMAGE_TUNING } from './ship/damageTuning';

export interface ISectionHit
{
    readonly structural: number;
    readonly internal: number;
    readonly failureProbability: number;
}

/** One load-bearing frame. Both the screen and the equipment resistance use its pre-hit condition. */
export class VesselSection implements ISectionIntegrity
{
    private readonly _maximum: number;
    private _integrity: number;

    public constructor(maximum: number, integrity = maximum)
    {
        if (!Number.isFinite(maximum) || maximum < 0 || !Number.isFinite(integrity) || integrity < 0 || integrity > maximum)
            throw new RangeError('Invalid section integrity');
        this._maximum = maximum;
        this._integrity = integrity;
    }

    public get Maximum(): number { return this._maximum; }
    public get Integrity(): number { return this._integrity; }

    /** Structure in tonnes. Round the section share to two significant figures after apportionment. */
    public static Rating(structure_t: number, section_t = structure_t): number
    {
        if (structure_t === 0) return 0;
        const points = DAMAGE_TUNING.pointsPerStructure * structure_t ** (2 / 3) * section_t / structure_t;
        return Number(points.toPrecision(2));
    }

    public TakeHit(points: number, roll: number): ISectionHit
    {
        if (this._maximum <= 0) throw new Error('Hit outside the fitted layout');
        const fraction = this._integrity / this._maximum;
        const resistance = (this._maximum + this._integrity) / 2;
        const structural = points * (fraction + roll * (1 - fraction));
        const internal = Math.max(0, points - structural);
        this._integrity = Math.max(0, this._integrity - structural);
        const failureProbability = this._integrity > 0
            ? Math.min(1, DAMAGE_TUNING.internalFactor * internal / resistance) : 0;
        return { structural, internal, failureProbability };
    }

    /** Roll once per eligible installation, before any repairs consume additional draws. */
    public static Faults<T>(fittings: Iterable<T>, probability: number, draw: () => number): { unit: T; grave: boolean }[]
    {
        const events: { unit: T; grave: boolean }[] = [];
        if (probability <= 0) return events;
        for (const unit of fittings)
        {
            const roll = draw();
            if (roll < probability) events.push({ unit, grave: roll < probability * probability });
        }
        return events;
    }

    public SetIntegrityFraction(fraction: number): void
    {
        this._integrity = this._maximum * Math.max(0, Math.min(1, fraction));
    }

    public Copy(): VesselSection
    {
        return new VesselSection(this._maximum, this._integrity);
    }
}
