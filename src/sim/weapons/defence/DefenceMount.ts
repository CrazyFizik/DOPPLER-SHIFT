export interface MountState
{
    readonly ammo_s: number;
    readonly reloadUntil: number;
}

/** A magazine belongs to one mount. A timer never reserves ammunition. */
export class DefenceMount
{
    // Far below the smallest game step. Repeated subtraction at 60 Hz can leave a few femtoseconds.
    private static readonly EmptyTolerance_s = 1e-10;
    private _ammo: number;
    private _reloadUntil: number;

    public constructor(state: MountState)
    {
        this._ammo = state.ammo_s;
        this._reloadUntil = state.reloadUntil;
    }

    public get Loaded(): number { return this._ammo; }
    public get Ready(): boolean { return this._ammo > 0 && this._reloadUntil === 0; }
    public get Reloading(): boolean { return this._reloadUntil > 0; }
    public get State(): MountState
    {
        return Object.freeze({ ammo_s: this._ammo, reloadUntil: this._reloadUntil });
    }

    public Service(time: number, duration: number, available: number): number
    {
        if (this._reloadUntil > 0 && time >= this._reloadUntil)
        {
            this._ammo = available;
            this._reloadUntil = 0;
            return available;
        }
        if (this._ammo <= 0 && !this.Reloading && available > 0) this._reloadUntil = time + duration;
        return 0;
    }

    public Fire(dt: number): number
    {
        if (!(Number.isFinite(dt) && dt > 0)) throw new RangeError('Invalid firing interval');
        if (!this.Ready) return 0;
        const paid = Math.min(this._ammo, dt);
        this._ammo -= paid;
        if (this._ammo < DefenceMount.EmptyTolerance_s) this._ammo = 0;
        return paid;
    }
}
