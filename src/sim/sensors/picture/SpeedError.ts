import { gaussian } from '../signature';

/**
 * Repeated readings refine the speed estimate. Here the input is the radial speed an ESM line measures from its Doppler. It emulates a one-state Kalman
 * filter whose speed walks under the source's possible acceleration, without filtering readings.
 *
 * - The variance runs the filter's recursion: time grows it by the process density, a reading of
 *   variance r shrinks it, P⁺ = P r / (P + r). One reading gives the reading's own error; a run of
 *   them averages it down until the source's possible acceleration balances them.
 * - The error draws once, at the first reading, where in its own sigma it settles. A reading keeps
 *   (1 − K) of its departure from that plateau, draw · σ⁺: an exponential approach with a residual
 *   bias at the filter's resolution. No reading adds noise, so the estimate does not jitter; a
 *   source that changed speed since is corrected with a filter's lag.
 */
export class SpeedError
{
    private readonly _random: () => number;
    private _variance = Infinity;
    private _draw = 0;
    private _error = 0;
    private _time = 0;

    public constructor(random: () => number)
    {
        this._random = random;
    }

    /** Whether a reading has been taken. */
    public get Fixed(): boolean
    {
        return Number.isFinite(this._variance);
    }

    /** The estimate's one-sigma error now, km/s. */
    public get Sigma(): number
    {
        return Math.sqrt(this._variance);
    }

    /** The time of the last reading, s. */
    public get Time(): number
    {
        return this._time;
    }

    /**
     * A reading at `time` of one-sigma `sigma`, km/s, with the process density `q`, km²/s³.
     * `carried` is the estimate's error as it stands against the source before the reading (its
     * last value minus the source's speed now); returns the error after it, km/s.
     */
    public Read(time: number, sigma: number, q: number, carried: number): number
    {
        const r = sigma * sigma;
        if (!this.Fixed)
        {
            this._draw = gaussian(this._random);
            this._variance = r;
            this._time = time;
            this._error = this._draw * sigma;
            return this._error;
        }
        const p = this._variance + q * Math.max(0, time - this._time);
        const k = p / (p + r);
        this._variance = (1 - k) * p;
        this._time = time;
        const plateau = this._draw * Math.sqrt(this._variance);
        this._error = plateau + (1 - k) * (carried - plateau);
        return this._error;
    }
}
