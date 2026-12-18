import { SENSOR_TUNING } from '../tuning';

/**
 * One published error as the CMS shows it: the filter's value through a first-order lag in
 * logarithmic units, so it converges exponentially and never jumps by orders of magnitude between
 * looks. The lag's time constant is the CMS's publication time (`tracker.publishTau_s`). Several
 * calls at one time blend from the same baseline. Subsecond readings preview the next second
 * without changing the lag on a finer simulation step. Values below the display's
 * resolution `floor` blend as the floor. An exact fix (a zero error: an open transponder or a fleet
 * report) shows at once, and the error grows smoothly from the floor when the reports stop. A new estimate, a change of units (a range gained or lost) or a value that is not a
 * number starts again from the filter's value.
 */
export class PublishedError
{
    /**
     * The floors the lag works from, the game's machine precision for a published error: the lag
     * runs in logarithmic units, so an exact fix (zero) needs a smallest value to blend from. A tenth
     * of a kilometre and 10⁻⁴ rad (0.006°) lie below anything the bridge shows. Numerical floors,
     * not sensor physics; both cores publish through them.
     */
    public static readonly FloorKm = 0.1;
    public static readonly FloorRad = 1e-4;

    private _base = NaN;
    private _baseTime = NaN;
    private _value = NaN;
    private _time = NaN;

    public get Value(): number
    {
        return this._value;
    }

    /** Continue the same point's published history when another row takes it over. */
    public CopyFrom(other: PublishedError): void
    {
        this._base = other._base;
        this._baseTime = other._baseTime;
        this._value = other._value;
        this._time = other._time;
    }

    /** The published value at `time` for the filter's `raw` value, in units whose resolution is `floor`. */
    public Publish(raw: number, time: number, floor: number): number
    {
        if (time !== this._time)
        {
            // Anchor at whole game seconds. Exact fixes, new estimates and sparse passes
            // also establish a baseline even if they fall between those boundaries.
            if (Number.isInteger(this._time) || this._time - this._baseTime >= 1 || !Number.isFinite(this._baseTime)
                || this._value === 0 || !Number.isFinite(this._value))
            {
                this._base = this._value;
                this._baseTime = this._time;
            }
            this._time = time;
        }
        if (raw === 0 || !Number.isFinite(raw) || !Number.isFinite(this._base) || !(time > this._baseTime))
        {
            this._value = raw;
            return raw;
        }
        const keep = Math.exp(-(time - this._baseTime) / SENSOR_TUNING.tracker.publishTau_s);
        const blend = Math.exp(keep * Math.log(Math.max(floor, this._base)) + (1 - keep) * Math.log(Math.max(floor, raw)));
        // Below the floor the filter's own value shows: the display cannot tell the difference.
        this._value = blend <= floor * (1 + 1e-9) && raw < floor ? raw : blend;
        return this._value;
    }

    /** Forget the past: the next value is the filter's own. */
    public Reset(): void
    {
        this._base = NaN;
        this._baseTime = NaN;
        this._value = NaN;
        this._time = NaN;
    }
}
