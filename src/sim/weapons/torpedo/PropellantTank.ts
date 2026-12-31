import { TorpedoComponent } from './TorpedoComponent';
import { eTorpedoComponent } from '../enums';
/** One fitted impulse budget. A partial final burn cannot draw a second time from an empty tank. */
export interface TankModel
{
    readonly deltaV_kms: number;
    readonly propellant_kg: number;
    readonly exhaust_kms: number;
}

export class PropellantTank extends TorpedoComponent
{
    private readonly _model: TankModel;
    private _beforeDraw: number;
    private _remaining: number;
    private _dryAt: number | null;

    public constructor(model: TankModel, remaining: number, dryAt: number | null)
    {
        super(eTorpedoComponent.Tank);
        if (!Number.isFinite(remaining) || remaining < 0 || remaining > model.deltaV_kms)
            throw new RangeError('Round exceeds its impulse budget');
        if (dryAt !== null && (!Number.isFinite(dryAt) || remaining > 0))
            throw new RangeError('Invalid fuel exhaustion time');
        this._model = model;
        this._beforeDraw = remaining;
        this._remaining = remaining;
        this._dryAt = dryAt;
    }

    public get Model(): TankModel { return this._model; }
    public get Remaining(): number { return this._remaining; }
    public get PropellantKg(): number
    {
        // Invert the rocket equation. This keeps impulse and mass on a single ledger.
        const { propellant_kg: capacity, exhaust_kms: exhaust, deltaV_kms: full } = this._model;
        return capacity * (Math.expm1(this._remaining / exhaust) / Math.expm1(full / exhaust));
    }

    public get DryAt(): number | null { return this._dryAt; }

    /** A ruptured tank leaves no usable impulse. A later impact cannot refill it by truncating a burn. */
    public Drain(time: number): void
    {
        this._beforeDraw = 0;
        this._remaining = 0;
        this._dryAt = this._dryAt === null ? time : Math.min(time, this._dryAt);
    }

    public Draw(requested: number, time: number): number
    {
        if (!Number.isFinite(requested) || requested < 0) throw new RangeError('Invalid impulse demand');
        this._beforeDraw = this._remaining;
        const delivered = Math.min(requested, this._beforeDraw);
        this._remaining -= delivered;
        // Resolving a clipped burn into world axes can leave less than one full-tank rounding unit.
        // Clear that residue here so the next tick has neither thrust nor a spurious plume.
        if (this._remaining <= Number.EPSILON * this._model.deltaV_kms)
        {
            this._remaining = 0;
            this._dryAt ??= time;
        }
        // A correction too small to debit the tank cannot move the round or light a plume.
        return this._remaining === this._beforeDraw ? 0 : delivered;
    }

    /** A burst ends the last interval early. Even a tank-limited burn is uniform over that interval. */
    public TruncateDraw(fraction: number): void
    {
        if (!(fraction >= 0 && fraction <= 1)) throw new RangeError('Invalid burn fraction');
        if (fraction === 1 || this._remaining === this._beforeDraw) return;
        this._remaining += (this._beforeDraw - this._remaining) * (1 - fraction);
        if (this._remaining > 0) this._dryAt = null;
    }
}
