import { length, sub, type Vec2 } from '../../vec';
import type { Look } from '../Look';
import type { RadarPlot } from '../radar';
import { ErrorProcess, type Density } from './ErrorProcess';
import type { CooperativeReport, Kinematics } from './IContactPicture';

/**
 * A contact's ranged estimate: the source's state at the last fix plus the error process's error,
 * and the line of sight it was placed on. The contact decides when the estimate holds and which
 * process noise it runs with; this component carries the estimate between fixes.
 */
export class RangeEstimate
{
    private readonly _random: () => number;
    private _error: ErrorProcess;
    /** The process density at the last successful update. */
    private _noise: Density = 0;
    private _pos: Vec2 | null = null;
    private _vel: Vec2 = { x: 0, y: 0 };
    private _time: number;
    private _los: Vec2 = { x: 1, y: 0 };
    private _sourceSpeed = 0;
    private _lastHit = -Infinity;
    private _sample: Kinematics | null = null;
    private _revisit = 0;

    public constructor(random: () => number, time: number)
    {
        this._random = random;
        this._error = new ErrorProcess(random, time);
        this._time = time;
    }

    public get Error(): ErrorProcess
    {
        return this._error;
    }

    /** The process density at the last successful update. */
    public get Noise(): Density
    {
        return this._noise;
    }

    /** Whether the estimate has been placed (null until the first fix or report). */
    public get Placed(): boolean
    {
        return this._pos !== null;
    }

    /** When the estimate was last placed. */
    public get Time(): number
    {
        return this._time;
    }

    /** The line of sight the estimate was placed on. */
    public get Los(): Vec2
    {
        return this._los;
    }

    /** The source's speed at the last fix, km/s. */
    public get SourceSpeed(): number
    {
        return this._sourceSpeed;
    }

    /** When a range or a report last fixed the source. */
    public get LastHit(): number
    {
        return this._lastHit;
    }

    /** The source's state sampled at the last fix: what resolution compares. */
    public get Sample(): Kinematics | null
    {
        return this._sample;
    }

    /** The revisit of the looks that range the source, s. */
    public get Revisit(): number
    {
        return this._revisit;
    }

    /** A position no longer held: the estimate starts afresh. */
    public Clear(time: number): void
    {
        this._error = new ErrorProcess(this._random, time);
        this._noise = 0;
        this._pos = null;
        this._sample = null;
    }

    /**
     * Start as `host`'s estimate (track splitting): a source first ranged in a cell another estimate
     * holds was part of that estimate's echo, so its own track begins where that one stands,
     * with its error and covariance, and its looks then pull it to its own source at the filter's
     * pace. Without this the first fix draws a fresh velocity at the prior's one-sigma.
     */
    public Inherit(host: RangeEstimate): void
    {
        if (host._pos === null || !host._error.Fixed) return;
        this._error.CopyFrom(host._error);
        this._noise = host._noise;
        this._pos = { ...host._pos };
        this._vel = { ...host._vel };
        this._time = host._time;
        this._los = { ...host._los };
        this._revisit = host._revisit;
    }

    /** A cooperative report: the reported state, exact when sent, under process noise `q`. */
    public Report(report: CooperativeReport, q: Density): void
    {
        this._error.Report(report.Time);
        this._noise = q;
        this._pos = { ...report.Pos };
        this._vel = { ...report.Vel };
        this._sample = { pos: this._pos, vel: this._vel };
        this._time = report.Time;
        this._sourceSpeed = Math.hypot(report.Vel.x, report.Vel.y);
        this._lastHit = Math.max(this._lastHit, report.Time);
    }

    /** One range: the error process measures along and across the line, under process noise `q`. */
    public Take(look: Look, own: Kinematics, truth: Kinematics, q: Density, radialSigma: number | null): void
    {
        const plot = look.Plot as RadarPlot;
        const time = look.Time;
        this._revisit = look.Cell.Revisit_s;
        const offset = sub(truth.pos, own.pos);
        const range = Math.max(1e-6, length(offset));
        const los = { x: offset.x / range, y: offset.y / range };
        if (!this._error.Fixed) this._error.RollOffset({ Along_km: plot.errAlong, Cross_km: plot.errCross });
        else
        {
            this._error.Predict(time, this._noise || q);
            if (this._pos !== null) this.Carry(truth, los, time);
        }
        this._error.Measure(time, q, { Along_km: plot.errAlong, Cross_km: plot.errCross }, radialSigma, undefined, look.Cell.Revisit_s);
        this._noise = q;
        this._error.Refine(time, look.Snr, plot.refinement, plot.accuracy_km);
        this._lastHit = time;
        this._sample = { pos: { ...truth.pos }, vel: { ...truth.vel } };
        this.Place(truth, los, time);
    }

    /** A bearing on a placed estimate (PSV): it corrects the estimate across the line only. */
    public Cross(look: Look, own: Kinematics, truth: Kinematics, los: Vec2, err_rad: number, radialSigma: number | null, q: Density): void
    {
        const time = look.Time;
        this._error.Predict(time, this._noise || q);
        const estimate = length(sub(this.Carry(truth, los, time), own.pos));
        this._error.Measure(time, q, { Along_km: Infinity, Cross_km: estimate * err_rad }, radialSigma, undefined, look.Cell.Revisit_s);
        this._noise = q;
        this.Place(truth, los, time);
    }

    /** The one-sigma without the first fix's offset, km: what the gate and the DATUM test read. */
    public GateSigma(time: number): number
    {
        const v = this._error.PredictedVariance(time, this._noise, false);
        return Math.sqrt(v.Along + v.Cross);
    }

    /** The estimate at `time`: dead reckoning plus the correction still settling. */
    public At(time: number, settling = this._error.Settling(time)): Vec2 | null
    {
        if (this._pos === null) return null;
        const age = time - this._time;
        const los = this._los;
        return {
            x: this._pos.x + this._vel.x * age + los.x * settling.Along_km - los.y * settling.Cross_km,
            y: this._pos.y + this._vel.y * age + los.y * settling.Along_km + los.x * settling.Cross_km,
        };
    }

    public VelocityAt(time: number, settling = this._error.Settling(time)): Vec2
    {
        const los = this._los;
        return {
            x: this._vel.x + los.x * settling.Along_kms - los.y * settling.Cross_kms,
            y: this._vel.y + los.y * settling.Along_kms + los.x * settling.Cross_kms,
        };
    }

    /**
     * The estimate's realised error before a look, against its source, along and across the line of
     * sight `los`; the first fix's offset moves from the last look's line to this one.
     */
    private Carry(truth: Kinematics, los: Vec2, time: number): Vec2
    {
        const settling = this._error.Settling(time);
        const at = this.At(time, settling)!;
        const vel = this.VelocityAt(time, settling);
        const offset = this._error.Offset();
        const held = this._los;
        const dx = at.x - truth.pos.x - (held.x * offset.Along_km - held.y * offset.Cross_km) + (los.x * offset.Along_km - los.y * offset.Cross_km);
        const dy = at.y - truth.pos.y - (held.y * offset.Along_km + held.x * offset.Cross_km) + (los.y * offset.Along_km + los.x * offset.Cross_km);
        const vx = vel.x - truth.vel.x;
        const vy = vel.y - truth.vel.y;
        this._error.Carry({ Along_km: dx * los.x + dy * los.y, Cross_km: -dx * los.y + dy * los.x },
            { Along_kms: vx * los.x + vy * los.y, Cross_kms: -vx * los.y + vy * los.x });
        return at;
    }

    /** The estimate after a look: the source's state plus the error process's error. */
    private Place(truth: Kinematics, los: Vec2, time: number): void
    {
        const e = this._error.PositionError();
        const v = this._error.VelocityError();
        this._pos = { x: truth.pos.x + los.x * e.Along_km - los.y * e.Cross_km, y: truth.pos.y + los.y * e.Along_km + los.x * e.Cross_km };
        this._vel = { x: truth.vel.x + los.x * v.Along_kms - los.y * v.Cross_kms, y: truth.vel.y + los.y * v.Along_kms + los.x * v.Cross_kms };
        this._time = time;
        this._los = los;
        this._sourceSpeed = Math.hypot(truth.vel.x, truth.vel.y);
    }
}
