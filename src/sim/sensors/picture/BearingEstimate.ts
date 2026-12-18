import { length, sub, wrapAngle } from '../../vec';
import type { Look } from '../Look';
import type { BearingPlot } from '../observation';
import { SENSOR_TUNING } from '../tuning';
import { ErrorProcess, type Density } from './ErrorProcess';
import type { Kinematics } from './IContactPicture';

/**
 * A contact's bearing line: the source's state at its last bearing and the line filter's error, in
 * radians across the line. The contact decides when the line holds; this component carries it.
 */
export class BearingEstimate
{
    private readonly _error: ErrorProcess;
    /** The process density at the last successful update. */
    private _noise: Density = 0;
    private _source: Kinematics = { pos: { x: 0, y: 0 }, vel: { x: 0, y: 0 } };
    private _time = -Infinity;
    private _range = 1;
    private _revisit = 0;
    private _cell = 0;
    private _lastHit = -Infinity;

    public constructor(random: () => number, time: number)
    {
        this._error = new ErrorProcess(random, time);
    }

    /** When a bearing last measured the source. */
    public get LastHit(): number
    {
        return this._lastHit;
    }

    /** The revisit of the looks that measure the line, s. */
    public get Revisit(): number
    {
        return this._revisit;
    }

    /** The widest bearing cell among the channels of the last pass, rad. */
    public get Cell(): number
    {
        return this._cell;
    }

    /** The source's state at the last bearing and when it was sampled. */
    public get Sample(): Kinematics
    {
        return this._source;
    }

    public get SampledAt(): number
    {
        return this._time;
    }

    /**
     * One bearing: the line filter measures the angle across the line, its rate from the line's
     * history. `m` is the contact's manoeuvre state, km/s².
     */
    public Take(look: Look, own: Kinematics, truth: Kinematics, m: number): void
    {
        const plot = look.Plot as BearingPlot;
        const time = look.Time;
        const offset = sub(truth.pos, own.pos);
        const range = Math.max(1e-6, length(offset));
        const relative = sub(truth.vel, own.vel);
        const rate = (offset.x * relative.y - offset.y * relative.x) / (range * range);
        const line = Math.atan2(offset.y, offset.x);
        this._range = range;
        this._revisit = look.Cell.Revisit_s;
        const qb = this.Process(m);
        if (this._error.CrossFixed)
        {
            this._error.Predict(time, this._noise || qb);
            const estimate = this.At(time, own);
            this._error.Carry({ Along_km: 0, Cross_km: wrapAngle(estimate.bearing - line) },
                { Along_kms: 0, Cross_kms: estimate.rate - rate });
        }
        // Before its rate is measured the line's filter holds the source at rest: the line turns with
        // our motion alone, and its rate's error is what the source's own motion makes it.
        else this._error.PriorVelocity(null, -(offset.x * truth.vel.y - offset.y * truth.vel.x) / (range * range));
        this._error.Measure(time, qb, { Along_km: Infinity, Cross_km: plot.err }, null, this.RatePrior(), look.Cell.Revisit_s);
        this._noise = qb;
        this._source = { pos: { ...truth.pos }, vel: { ...truth.vel } };
        this._time = time;
    }

    /** Several channels can describe one direction on a single pass: the cell is the widest of them. */
    public Hit(time: number, cell_rad: number): void
    {
        this._cell = Math.max(this._lastHit === time ? this._cell : 0, cell_rad);
        this._lastHit = time;
    }

    /** The line's one-sigma at `at`, rad: π until the filter has fixed it. */
    public Sigma(at: number): number
    {
        if (!this._error.CrossFixed) return Math.PI;
        return Math.min(Math.PI, Math.sqrt(this._error.PredictedVariance(at, this._noise, false).Cross));
    }

    /** The line carried to `time` from an observer at `own`. The angle and its rate share one settling correction. */
    public At(time: number, own: Kinematics): { bearing: number; rate: number }
    {
        const age = Math.max(0, time - this._time);
        const s = this._source;
        const dx = s.pos.x + s.vel.x * age - own.pos.x;
        const dy = s.pos.y + s.vel.y * age - own.pos.y;
        const range2 = Math.max(1e-12, dx * dx + dy * dy);
        const rate = (dx * (s.vel.y - own.vel.y) - dy * (s.vel.x - own.vel.x)) / range2;
        const e = this._error;
        const settling = e.Settling(time);
        const velocity = e.VelocityError().Cross_kms;
        return {
            bearing: wrapAngle(Math.atan2(dy, dx) + e.PositionError().Cross_km + velocity * age + settling.Cross_km),
            rate: rate + velocity + settling.Cross_kms,
        };
    }

    /**
     * The line filter's process density, rad²/s³: the manoeuvre's density over the source's range
     * squared, at most the rate band's growth over one revisit, π²/(3T³) (bearings T apart tell a
     * rate only within ±π/T).
     */
    private Process(m: number): Density
    {
        if (this._revisit <= 0) return 0;
        const band = Math.PI / this._revisit;
        const cross = Math.min(m * m * this._revisit / this._range ** 2, band * band / (3 * this._revisit));
        return cross === 0 ? 0 : { Along: 0, Cross: cross, Decay_s: SENSOR_TUNING.tracker.manoeuvreTau_s / 2 };
    }

    /** The rate prior, rad/s: the unknown cross velocity over range, within the rate band. */
    private RatePrior(): number
    {
        const band = this._revisit > 0 ? Math.PI / (this._revisit * Math.sqrt(3)) : Infinity;
        return Math.min(SENSOR_TUNING.tracker.initialVelocitySigma_kms / this._range, band);
    }
}
