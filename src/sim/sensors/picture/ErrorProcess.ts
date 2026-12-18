import { gaussian } from '../signature';
import { SENSOR_TUNING } from '../tuning';

/** One look's one-sigma errors along and across the line of sight, km. */
export interface AxisSigma
{
    Along_km: number;
    Cross_km: number;
}

/**
 * A process noise density, km²/s³ (rad²/s³ for a bearing): one for both axes, or one per axis
 * when the axes are looked at by different sensors or the source accelerates along one of them.
 * With Decay_s the density is specified at the start of the prediction and decays exponentially.
 */
export type Density = number | { Along: number; Cross: number; Decay_s?: number };

/** A constant-velocity filter's covariance on one axis: position, cross term and velocity (km², km²/s, km²/s²). */
interface AxisCovariance
{
    pp: number;
    pv: number;
    vv: number;
}

/**
 * The realised error on one axis: position and velocity, km and km/s (radians and rad/s for a
 * bearing), and the axis's standard-normal draws: where in its own one-sigma the estimate settles.
 */
interface AxisError
{
    p: number;
    v: number;
    drawP: number;
    drawV: number;
    /** The velocity error the last look left it on: drawV times that look's posterior sigma. */
    plateauV: number;
    /** When a look last measured the axis, s (null: never). */
    look: number | null;
}

/**
 * What one axis of the estimate has yet to take of its last look's correction: position and
 * velocity (km, km/s; rad, rad/s for a bearing), the variance the estimate carries for it, and the
 * time constants it settles with.
 */
interface Settling
{
    p: number;
    v: number;
    varP: number;
    varV: number;
    tauP: number;
    tauV: number;
    /** The sensor's revisit, s: the correction is in by the next look. */
    period: number;
    /** The share of the variance each look left, P⁺/P⁻, position and velocity: e^(−T/τ). */
    rhoP: number;
    rhoV: number;
    /** When the look that began it measured the axis, s. */
    start: number;
}

/**
 * A contact's estimate error: what a filtered track's
 * estimate carries, emulated without filtering plots.
 *
 * - The covariance is a constant-velocity Kalman filter's on two axes, along and across the line of
 *   sight, run as its Riccati recursion: looks shrink it, time grows it. It is hyperbolic
 *   convergence while the looks outweigh the process noise and an exponential approach to the
 *   steady-state plateau once they balance.
 * - The realised error follows that filter's convergence, not its noise. Each axis draws once, at its
 *   first fix, where in its own one-sigma the estimate settles (a standard-normal draw for position
 *   and one for velocity). A look moves the error toward that draw times the filter's posterior
 *   sigma by the filter's own gain: an exponential approach to a plateau that keeps a residual bias
 *   at the filter's resolution, and narrows as more sensors or better geometry shrink the
 *   covariance. No look adds noise, so the estimate never jitters. Between looks the error moves
 *   only along its velocity error (e_p += e_v·dt) and by the source's departure from a constant
 *   velocity, which the contact carries in; that departure is the innovation the filter then
 *   corrects, with the lag a real filter has.
 * - A look's correction enters the estimate continuously over the sensor's revisit T, not at once.
 *   The discrete filter keeps ρ = P⁺/P⁻ of the error per cycle; the estimate instead moves from where
 *   the look met it as the continuous filter with that decay would, e^(−t/τ) with τ = −T / ln ρ, and
 *   arrives at the look's estimate by the next look: the share still to come at t is
 *   w = (e^(−t/τ) − ρ) / (1 − ρ). Its convergence per cycle is the filter's own; noisy looks (ρ near 1)
 *   move it slowly and almost linearly, sharp ones quickly at first. While a correction settles the
 *   estimate is that much less certain: its variance is P⁺ + w²(P⁻ − P⁺) (the posterior error and
 *   the prior one correlate by P⁺ in a Kalman filter). Overlapping looks update the full posterior.
 *   The tracker and the bridge read the same smoothly settling estimate.
 * - A first fix carries an offset: the first plot's own error, drawn per axis at that plot's
 *   one-sigma along and across the line of sight (the sensor's accuracy and its SNR's scatter
 *   together). It shrinks with good looks exponentially, both axes alike, to the plateau of
 *   the sensor's accuracy. Measurements carry it as much as the estimate does, so it does not enter
 *   the innovation. The first plot's error is the offset, so the filter's share of that plot is
 *   absorbed: the filter adds to the error only what its variance holds beyond the first fix's
 *   (a worse plot, a coast), and the first fix shows that plot's error once.
 */
export class ErrorProcess
{
    private readonly _random: () => number;
    private readonly _along: AxisCovariance = { pp: Infinity, pv: 0, vv: Infinity };
    private readonly _cross: AxisCovariance = { pp: Infinity, pv: 0, vv: Infinity };
    private readonly _alongError: AxisError = { p: 0, v: 0, drawP: 0, drawV: 0, plateauV: 0, look: null };
    private readonly _crossError: AxisError = { p: 0, v: 0, drawP: 0, drawV: 0, plateauV: 0, look: null };
    /** When the covariance and the realised error were last brought forward, s. */
    private _time: number;
    /** The first fix's offset along and across the line of sight, km, and its one-sigma per axis. */
    private _offsetAlong = 0;
    private _offsetCross = 0;
    private _offsetSigmaAlong = 0;
    private _offsetSigmaCross = 0;
    /** The first fix's variance per axis the offset took over from the filter, km². */
    private _absorbedAlong = 0;
    private _absorbedCross = 0;
    /**
     * The part of each axis's variance the offset holds now, km²: the absorbed variance, at most the
     * last look's posterior. A look leaves the filter's own error on the plateau of what its posterior
     * holds beyond the absorbed share; what the covariance grows by after the look is all the filter's.
     */
    private _heldAlong = 0;
    private _heldCross = 0;
    /** Whether the next look's first fix of an axis gives its error to the offset. */
    private _absorbPending = false;
    /** The realised velocity error a first fix starts from, per axis, where the prior mean is known (null: a draw). */
    private _priorAlongV: number | null = null;
    private _priorCrossV: number | null = null;
    private _lastRefine: number | null = null;
    /** The last look's correction still settling on each axis, and when it began. */
    private readonly _alongSettling: Settling = ErrorProcess.Settled();
    private readonly _crossSettling: Settling = ErrorProcess.Settled();

    public constructor(random: () => number, time: number)
    {
        this._random = random;
        this._time = time;
    }

    /** The time the estimate was last predicted or measured to, s. */
    public get Time(): number
    {
        return this._time;
    }

    /** Whether any position measurement has fixed the estimate. */
    public get Fixed(): boolean
    {
        return Number.isFinite(this._along.pp) && Number.isFinite(this._cross.pp);
    }

    /** Whether a measurement has fixed the cross-line axis: all a bearing filter ever measures. */
    public get CrossFixed(): boolean
    {
        return Number.isFinite(this._cross.pp);
    }

    /**
     * Take another estimate's whole state: covariance, realised error, offset and what is still
     * settling. A track split from a merged one starts as the track it was part of.
     */
    public CopyFrom(other: ErrorProcess): void
    {
        Object.assign(this._along, other._along);
        Object.assign(this._cross, other._cross);
        Object.assign(this._alongError, other._alongError);
        Object.assign(this._crossError, other._crossError);
        Object.assign(this._alongSettling, other._alongSettling);
        Object.assign(this._crossSettling, other._crossSettling);
        this._time = other._time;
        this._offsetAlong = other._offsetAlong;
        this._offsetCross = other._offsetCross;
        this._offsetSigmaAlong = other._offsetSigmaAlong;
        this._offsetSigmaCross = other._offsetSigmaCross;
        this._absorbedAlong = other._absorbedAlong;
        this._absorbedCross = other._absorbedCross;
        this._heldAlong = other._heldAlong;
        this._heldCross = other._heldCross;
        this._absorbPending = other._absorbPending;
        this._lastRefine = other._lastRefine;
    }

    /**
     * Roll the first fix's offset once: the first plot's error, a normal draw on each axis at
     * that plot's one-sigma `sigma` along and across the line of sight. The look that fixes the axes
     * then gives its error to the offset.
     */
    public RollOffset(sigma: AxisSigma): void
    {
        this._offsetSigmaAlong = sigma.Along_km;
        this._offsetSigmaCross = sigma.Cross_km;
        this._offsetAlong = sigma.Along_km * gaussian(this._random);
        this._offsetCross = sigma.Cross_km * gaussian(this._random);
        this._absorbPending = true;
    }

    /**
     * Where a first fix's velocity starts (km/s; rad/s for a bearing filter): the prior mean's error
     * against the source, per axis. A filter with no velocity measured yet holds its prior mean, the
     * source at rest; its realised error is then what the source's own motion makes it, while its
     * one-sigma stays the prior's. Without it a first fix draws the error at the prior's one-sigma.
     */
    public PriorVelocity(along_kms: number | null, cross_kms: number | null): void
    {
        this._priorAlongV = along_kms;
        this._priorCrossV = cross_kms;
    }

    /**
     * Start the cross-line axis from a bearing track already held on the line (a ranged
     * track initiated on a held bearing keeps what the bearing knew). `source` is that bearing
     * filter (radians); its covariance, brought to `time` with its process density `q` and its
     * settling, scales to km at `range_km`; `error_km` and `rate_kms` are its estimate's error and
     * its rate's error across the line at that range. The first ranged look then updates this axis
     * as any later look does, and the look's cross offset enters by the gain it gets against the
     * line, P/(P + r) for a plot of cross variance `r`: a sharp line keeps a coarse beam's offset out.
     * The estimate stays where the line had it until the look's correction settles.
     */
    public SeedCross(source: ErrorProcess, time: number, q: number, range_km: number, error_km: number, rate_kms: number, r: number): void
    {
        const c = source._cross;
        if (!Number.isFinite(c.pp) || !Number.isFinite(c.vv)) return;
        const dt = Math.max(0, time - source._time);
        const since = Math.max(0, time - source._crossSettling.start);
        const settling = source._crossSettling;
        const scale = range_km * range_km;
        this._cross.pp = (c.pp + 2 * dt * c.pv + dt * dt * c.vv + q * dt ** 3 / 3 + settling.varP * ErrorProcess.ShareP(settling, since) ** 2) * scale;
        this._cross.pv = (c.pv + dt * c.vv + q * dt * dt / 2) * scale;
        this._cross.vv = (c.vv + q * dt + settling.varV * ErrorProcess.ShareV(settling, since) ** 2) * scale;
        this._crossError.drawP = source._crossError.drawP;
        this._crossError.drawV = source._crossError.drawV;
        const gain = this._cross.pp / (this._cross.pp + r);
        this._offsetCross *= gain;
        this._offsetSigmaCross *= gain;
        // The estimate stands where the line put it, the offset's share included: the look's
        // correction, that share's with it, then settles from there.
        this._crossError.p = error_km - this._offsetCross;
        this._crossError.v = rate_kms;
        this._crossError.plateauV = this._crossError.drawV * Math.sqrt(this._cross.vv);
        this._time = time;
    }

    /**
     * A good look refines the offset toward the sensor's accuracy (the tracker's rule): it
     * keeps exp(−w · refinement · √(Δt / biasLook_s)) of it on both axes alike, w = SNR / (SNR +
     * biasSnrHalf), Δt the time since the last refining look, capped; never below the accuracy, the
     * offset's one-sigma over both axes.
     */
    public Refine(time: number, snr: number, refinement: number, accuracy_km: number): void
    {
        const t = SENSOR_TUNING.tracker;
        const gap = this._lastRefine === null ? t.biasLook_s : Math.min(t.biasGapCap_s, time - this._lastRefine);
        const sigma = Math.hypot(this._offsetSigmaAlong, this._offsetSigmaCross);
        if (sigma <= accuracy_km) return;
        const w = snr / (snr + t.biasSnrHalf);
        const keep = Math.exp(-w * refinement * Math.sqrt(Math.max(0, gap) / t.biasLook_s));
        const target = Math.max(accuracy_km, sigma * keep);
        // An unchanged offset cannot consume the interval of a useful correction at this instant.
        if (!(target < sigma)) return;
        this._lastRefine = time;
        const scale = target / sigma;
        // The offset's share of this look's correction settles with it.
        if (time === this._alongSettling.start) this._alongSettling.p += this._offsetAlong * (1 - scale);
        if (time === this._crossSettling.start) this._crossSettling.p += this._offsetCross * (1 - scale);
        this._offsetSigmaAlong *= scale;
        this._offsetSigmaCross *= scale;
        this._offsetAlong *= scale;
        this._offsetCross *= scale;
    }

    /**
     * Bring the covariance and the realised error forward to `time` with white-acceleration process
     * noise of density `q`, km²/s³. The error moves along its velocity error alone: the filter's
     * prediction is a constant velocity, and only the source's own departure from one (carried in by
     * `Carry`) adds to it.
     */
    public Predict(time: number, q: Density): void
    {
        const dt = time - this._time;
        if (dt <= 0) return;
        this._time = time;
        const growth = ErrorProcess.Growth(dt, q);
        ErrorProcess.Propagate(this._along, dt, ErrorProcess.AlongDensity(q), growth);
        ErrorProcess.Propagate(this._cross, dt, ErrorProcess.CrossDensity(q), growth);
        this._alongError.p += this._alongError.v * dt;
        this._crossError.p += this._crossError.v * dt;
    }

    /**
     * The estimate's realised error now, as the contact's dead-reckoned estimate stands against its
     * source (the offset included), along and across the line of sight: the error state takes it,
     * so the source's burns and the line of sight's turning since the last look enter it.
     */
    public Carry(position: AxisSigma, velocity: { Along_kms: number; Cross_kms: number }): void
    {
        this._alongError.p = position.Along_km - this._offsetAlong;
        this._crossError.p = position.Cross_km - this._offsetCross;
        this._alongError.v = velocity.Along_kms;
        this._crossError.v = velocity.Cross_kms;
    }

    /**
     * A look at `time`: position errors along and across the line of sight (either may be Infinity:
     * a bearing measures across only), and the radial speed's error if it measured one (along).
     * A first measurement of an axis's velocity starts from `initialVelocitySigma` (km/s; rad/s for
     * a bearing filter). Returns the look's normalised innovation squared over the position axes it
     * measured on an estimate already fixed, νᵀS⁻¹ν with S = σ_p² + r (the offset is in the
     * measurement as in the estimate, so not in ν): the filter's own manoeuvre evidence; null on a
     * first fix.
     */
    public Measure(time: number, q: Density, sigma: AxisSigma, radialSigma_kms: number | null,
        initialVelocitySigma: number = SENSOR_TUNING.tracker.initialVelocitySigma_kms, period_s = 0): number | null
    {
        this.Predict(time, q);
        const random = this._random;
        const fixed = this.Fixed;
        const v0 = initialVelocitySigma ** 2;
        // An axis the look does not fix in position takes no part in its position update: its last
        // correction settles on (a bearing look, or a radial speed alone, must not stop a range's
        // correction arriving). A radial speed then moves only the velocity it is heading to.
        const alongMeasured = Number.isFinite(sigma.Along_km);
        const crossMeasured = Number.isFinite(sigma.Cross_km);
        // The estimate the look meets is still settling its last correction: that is in its error
        // (the contact carried it in) and in its variance.
        const alongAge = time - this._alongSettling.start;
        const crossAge = time - this._crossSettling.start;
        // The error's drift since the axis's last look: its velocity error over the gap, the
        // settling part of it as far as it has carried the estimate, and the part of the last
        // correction not yet in. A look meets the estimate where it is heading: what is still to
        // settle is the last look's own correction, not a departure of the source.
        const drift = (e: AxisError, settling: Settling, age: number): number => (e.v - settling.v * ErrorProcess.ShareV(settling, age)) * (e.look === null ? 0 : time - e.look)
            + ErrorProcess.Carried(settling, age) + settling.p * ErrorProcess.ShareP(settling, age);
        const alongDrift = drift(this._alongError, this._alongSettling, alongAge);
        const crossDrift = drift(this._crossError, this._crossSettling, crossAge);
        const alongPendingV = this._alongSettling.v * ErrorProcess.ShareV(this._alongSettling, alongAge);
        const crossPendingV = this._crossSettling.v * ErrorProcess.ShareV(this._crossSettling, crossAge);
        if (alongMeasured) this._alongError.look = time;
        else ErrorProcess.Hold(this._alongError, this._alongSettling, alongAge);
        if (crossMeasured) this._crossError.look = time;
        else ErrorProcess.Hold(this._crossError, this._crossSettling, crossAge);
        const along = { p: this._alongError.p, v: this._alongError.v, pp: this._along.pp, vv: this._along.vv };
        const cross = { p: this._crossError.p, v: this._crossError.v, pp: this._cross.pp, vv: this._cross.vv };
        const alongFirst = !Number.isFinite(this._along.vv);
        const crossFirst = !Number.isFinite(this._cross.vv);
        const alongFix = !Number.isFinite(this._along.pp) && Number.isFinite(sigma.Along_km);
        const crossFix = !Number.isFinite(this._cross.pp) && Number.isFinite(sigma.Cross_km);
        const nis = ErrorProcess.UpdatePosition(this._along, this._alongError, sigma.Along_km ** 2, v0, alongDrift, alongPendingV, random, this._absorbedAlong)
            + ErrorProcess.UpdatePosition(this._cross, this._crossError, sigma.Cross_km ** 2, v0, crossDrift, crossPendingV, random, this._absorbedCross);
        // The first plot's error is the offset: the filter's share of it is absorbed.
        if (this._absorbPending)
        {
            if (alongFix)
            {
                this._absorbedAlong = this._along.pp;
                this._alongError.p = 0;
            }
            if (crossFix)
            {
                this._absorbedCross = this._cross.pp;
                this._crossError.p = 0;
            }
            this._absorbPending = false;
        }
        this._heldAlong = Math.min(this._absorbedAlong, Number.isFinite(this._along.pp) ? this._along.pp : 0);
        this._heldCross = Math.min(this._absorbedCross, Number.isFinite(this._cross.pp) ? this._cross.pp : 0);
        if (alongFirst && Number.isFinite(this._along.vv) && this._priorAlongV !== null) this._alongError.v = this._priorAlongV;
        if (crossFirst && Number.isFinite(this._cross.vv) && this._priorCrossV !== null) this._crossError.v = this._priorCrossV;
        if (radialSigma_kms !== null) ErrorProcess.UpdateVelocity(this._along, this._alongError, radialSigma_kms ** 2, random);
        if (alongMeasured) ErrorProcess.Begin(this._alongSettling, along, this._along, this._alongError, period_s, time);
        if (crossMeasured) ErrorProcess.Begin(this._crossSettling, cross, this._cross, this._crossError, period_s, time);
        return fixed ? nis : null;
    }

    /**
     * The part of the last look's correction the estimate has yet to take at `time`, along and
     * across the line of sight (km and km/s): it adds to the error the look left.
     */
    public Settling(time: number): { Along_km: number; Cross_km: number; Along_kms: number; Cross_kms: number }
    {
        const a = this._alongSettling;
        const c = this._crossSettling;
        const alongAge = Math.max(0, time - a.start);
        const crossAge = Math.max(0, time - c.start);
        return {
            Along_km: a.p * ErrorProcess.ShareP(a, alongAge) + ErrorProcess.Carried(a, alongAge),
            Cross_km: c.p * ErrorProcess.ShareP(c, crossAge) + ErrorProcess.Carried(c, crossAge),
            Along_kms: a.v * ErrorProcess.ShareV(a, alongAge),
            Cross_kms: c.v * ErrorProcess.ShareV(c, crossAge),
        };
    }

    /**
     * A cooperative report at `time`: the source's own navigation, exact. The estimate
     * is the report: no covariance, no offset; the error grows again from here by process noise.
     */
    public Report(time: number): void
    {
        this._time = time;
        this._lastRefine = null;
        for (const c of [this._along, this._cross])
        {
            c.pp = 0;
            c.pv = 0;
            c.vv = 0;
        }
        for (const e of [this._alongError, this._crossError])
        {
            e.p = 0;
            e.v = 0;
            e.plateauV = 0;
            e.look = time;
        }
        this._offsetAlong = 0;
        this._offsetCross = 0;
        this._offsetSigmaAlong = 0;
        this._offsetSigmaCross = 0;
        this._absorbedAlong = 0;
        this._absorbedCross = 0;
        this._heldAlong = 0;
        this._heldCross = 0;
        this._absorbPending = false;
        ErrorProcess.ResetSettling(this._alongSettling, time);
        ErrorProcess.ResetSettling(this._crossSettling, time);
    }

    /** The position error now, along and across the line of sight, km: offset plus wander. */
    public PositionError(): AxisSigma
    {
        return {
            Along_km: this._offsetAlong + this._alongError.p,
            Cross_km: this._offsetCross + this._crossError.p,
        };
    }

    /** The first fix's offset now, along and across the line of sight, km: what a look of this contact carries as its estimate does. */
    public Offset(): AxisSigma
    {
        return { Along_km: this._offsetAlong, Cross_km: this._offsetCross };
    }

    /** The velocity error now, along and across the line of sight, km/s. */
    public VelocityError(): { Along_kms: number; Cross_kms: number }
    {
        return {
            Along_kms: this._alongError.v,
            Cross_kms: this._crossError.v,
        };
    }

    /** The velocity's one-sigma error, km/s: both axes. */
    public get VelocitySigma(): number
    {
        return this.VelocitySigmaAt(this._time);
    }

    /** The velocity's one-sigma error at `time`, km/s: both axes, with what is still settling. */
    public VelocitySigmaAt(time: number, q: Density = 0): number
    {
        const a = this._alongSettling;
        const c = this._crossSettling;
        const growth = q === 0 || time <= this._time ? 0 : ErrorProcess.Growth(time - this._time, q).vv;
        return Math.sqrt(this._along.vv + this._cross.vv + (ErrorProcess.AlongDensity(q) + ErrorProcess.CrossDensity(q)) * growth
            + a.varV * ErrorProcess.ShareV(a, Math.max(0, time - a.start)) ** 2
            + c.varV * ErrorProcess.ShareV(c, Math.max(0, time - c.start)) ** 2);
    }

    /** Include the unconsumed portion of a correction in the displayed component error. */
    public RadialSigmaAt(time: number, q: Density = 0): number
    {
        const axis = this._alongSettling;
        const growth = q === 0 || time <= this._time ? 0 : ErrorProcess.Growth(time - this._time, q).vv;
        return Math.sqrt(this._along.vv + ErrorProcess.AlongDensity(q) * growth + axis.varV * ErrorProcess.ShareV(axis, Math.max(0, time - axis.start)) ** 2);
    }

    /** The radial speed's one-sigma error, km/s. */
    public get RadialSigma(): number
    {
        return Math.sqrt(this._along.vv);
    }

    /**
     * The position's one-sigma error `age` seconds after the last update with no process noise,
     * km: σ_p² + 2t σ_pv + t² σ_v² on both axes, plus the offset (velocity uncertainty alone).
     * Without the offset it is the filter's own variance (a gate's); with it, the filter adds only
     * what it holds beyond the first fix's variance the offset took over.
     */
    public PositionSigma(age: number, withOffset = true): number
    {
        const axis = (c: AxisCovariance, settling: Settling, offset: number, held: number): number => Number.isFinite(c.pp)
            ? ErrorProcess.Shown(c, age, settling.varP * ErrorProcess.ShareP(settling, this.SinceSettle(settling, age)) ** 2, offset, held, withOffset)
            : Infinity;
        return Math.sqrt(axis(this._along, this._alongSettling, this._offsetSigmaAlong, this._heldAlong)
            + axis(this._cross, this._crossSettling, this._offsetSigmaCross, this._heldCross));
    }

    /**
     * An axis's position variance `dt` after its covariance `c`, km², with `extra` (process noise,
     * settling): the filter's alone for a gate; else the offset's plus the filter's own error, its
     * position variance less the share the offset `held`, its correlation with the velocity error
     * scaled by that position error's share, k = √((σ_p² − held)/σ_p²).
     */
    private static Shown(c: AxisCovariance, dt: number, extra: number, offsetSigma: number, held: number, withOffset: boolean): number
    {
        if (!withOffset) return c.pp + 2 * dt * c.pv + dt * dt * c.vv + extra;
        const own = Math.max(0, c.pp - held);
        const k = c.pp > 0 ? Math.sqrt(own / c.pp) : 1;
        return offsetSigma * offsetSigma + Math.max(0, own + 2 * dt * k * c.pv + dt * dt * c.vv + extra);
    }

    /**
     * Each axis's one-sigma error `age` seconds after the last update with no process noise, no
     * offset: a bearing filter measures across only, and its along axis stays unknown (Infinity).
     */
    public AxisSigma(age: number): { Along: number; Cross: number }
    {
        const axis = (c: AxisCovariance, settling: Settling): number => Number.isFinite(c.pp)
            ? Math.sqrt(c.pp + 2 * age * c.pv + age * age * c.vv + settling.varP * ErrorProcess.ShareP(settling, this.SinceSettle(settling, age)) ** 2)
            : Infinity;
        return { Along: axis(this._along, this._alongSettling), Cross: axis(this._cross, this._crossSettling) };
    }

    /** The time since `settling` began, `age` seconds after the covariance's last update. */
    private SinceSettle(settling: Settling, age: number): number
    {
        return Math.max(0, this._time + age - settling.start);
    }

    /** The first fix's offset's one-sigma along the line of sight, km. */
    public get OffsetSigmaAlong(): number
    {
        return this._offsetSigmaAlong;
    }

    /** The first fix's offset's one-sigma across the line of sight, km. */
    public get OffsetSigmaCross(): number
    {
        return this._offsetSigmaCross;
    }

    /**
     * The position variances along and across predicted to `time` with process density `q`, the
     * first fix's offset included unless `withOffset` is false, km²: how far from the truth the
     * estimate may read. A gate leaves the offset out: the measurements carry it as the estimate does.
     */
    public PredictedVariance(time: number, q: Density, withOffset = true): { Along: number; Cross: number }
    {
        const dt = Math.max(0, time - this._time);
        const growth = dt > 0 ? ErrorProcess.Growth(dt, q).pp : 0;
        const axis = (c: AxisCovariance, settling: Settling, offset: number, held: number, q: number): number => Number.isFinite(c.pp)
            ? ErrorProcess.Shown(c, dt, q * growth + settling.varP * ErrorProcess.ShareP(settling, Math.max(0, time - settling.start)) ** 2, offset, held, withOffset)
            : Infinity;
        return {
            Along: axis(this._along, this._alongSettling, this._offsetSigmaAlong, this._heldAlong, ErrorProcess.AlongDensity(q)),
            Cross: axis(this._cross, this._crossSettling, this._offsetSigmaCross, this._heldCross, ErrorProcess.CrossDensity(q)),
        };
    }

    /** The predicted position variances along and across, km², for a gate. */
    public get PositionVariance(): { Along: number; Cross: number }
    {
        return { Along: this._along.pp, Cross: this._cross.pp };
    }

    /** Reuse the axis state. Each new sample folds both axes without allocating a second pair. */
    private static ResetSettling(s: Settling, time: number): void
    {
        s.p = s.v = 0;
        s.varP = s.varV = 0;
        s.tauP = s.tauV = 0;
        s.rhoP = s.rhoV = 0;
        s.period = 0;
        s.start = time;
    }

    private static Settled(): Settling
    {
        return { p: 0, v: 0, varP: 0, varV: 0, tauP: 0, tauV: 0, period: 0, rhoP: 0, rhoV: 0, start: 0 };
    }

    /**
     * The share of a correction of time constant `tau` still to come `age` seconds on,
     * (e^(−t/τ) − ρ)/(1 − ρ) = 1 + expm1(−t/τ)/(1 − ρ), 0 from the period on. Written with expm1,
     * it keeps its precision when a look barely informs (ρ near 1).
     */
    private static Share(tau: number, rho: number, period: number, age: number): number
    {
        if (!(tau > 0) || age >= period) return 0;
        return Math.max(0, 1 + Math.expm1(-age / tau) / (1 - rho));
    }

    /** The position share still to come. */
    private static ShareP(s: Settling, age: number): number
    {
        return ErrorProcess.Share(s.tauP, s.rhoP, s.period, age);
    }

    /** The velocity share still to come. */
    private static ShareV(s: Settling, age: number): number
    {
        return ErrorProcess.Share(s.tauV, s.rhoV, s.period, age);
    }

    /** How far a settling velocity correction has carried the estimate `age` seconds on: the integral of its share. */
    private static Carried(s: Settling, age: number): number
    {
        if (!(s.tauV > 0)) return 0;
        const t = Math.min(age, s.period);
        // ∫₀ᵗ share = t − τ·g(t/τ)/(1 − ρ), g(x) = x − (1 − e^(−x)), by its series where x is small.
        const x = t / s.tauV;
        const g = x < 1e-3 ? x * x * (0.5 - x / 6 + x * x / 24) : x + Math.expm1(-x);
        return s.v * (t - s.tauV * g / (1 - s.rhoV));
    }

    /**
     * An axis a look does not measure: its error becomes where the estimate is heading, the
     * carried error less what the settling correction has carried and has still to bring, so that
     * the settling, left as it is, goes on to bring it from the same curve.
     */
    private static Hold(e: AxisError, s: Settling, age: number): void
    {
        e.p -= s.p * ErrorProcess.ShareP(s, age) + ErrorProcess.Carried(s, age);
        e.v -= s.v * ErrorProcess.ShareV(s, age);
    }

    /**
     * A look's correction starts to settle: what it moved the error by, from `before` to the error
     * it left, and the variance it removed, at the time constant −T / ln(P⁺/P⁻) of a sensor of
     * revisit T. An axis the look first fixed, or one it barely informed, takes its correction at once.
     */
    private static Begin(s: Settling, before: { p: number; v: number; pp: number; vv: number }, c: AxisCovariance, e: AxisError, period_s: number, time: number): void
    {
        // Pending motion belongs to the visible estimate. Feeding its variance back into
        // the filter lets a coarse bearing undo a precise fix received on the same tick.
        const age = time - s.start;
        const pp = before.pp + s.varP * ErrorProcess.ShareP(s, age) ** 2;
        const vv = before.vv + s.varV * ErrorProcess.ShareV(s, age) ** 2;
        if (pp > before.pp && c.pp > 0 && period_s > 0)
        {
            // Weight the two remaining intervals by the precision each look contributed.
            const pending = 1 / before.pp - 1 / pp;
            const total = 1 / c.pp - 1 / pp;
            if (total > 0) period_s += (s.period - age - period_s) * pending / total;
        }
        s.start = time;
        const tau = (prior: number, posterior: number): number =>
        {
            if (!(period_s > 0) || !Number.isFinite(prior) || !(posterior > 0) || posterior >= prior) return 0;
            return -period_s / Math.log1p(-(prior - posterior) / prior);
        };
        s.period = period_s;
        s.tauP = tau(pp, c.pp);
        s.tauV = tau(vv, c.vv);
        s.rhoP = s.tauP > 0 ? c.pp / pp : 0;
        s.rhoV = s.tauV > 0 ? c.vv / vv : 0;
        s.p = s.tauP > 0 ? before.p - e.p : 0;
        s.v = s.tauV > 0 ? before.v - e.v : 0;
        s.varP = s.tauP > 0 ? pp - c.pp : 0;
        s.varV = s.tauV > 0 ? vv - c.vv : 0;
    }

    private static AlongDensity(q: Density): number
    {
        return typeof q === 'number' ? q : q.Along;
    }

    private static CrossDensity(q: Density): number
    {
        return typeof q === 'number' ? q : q.Cross;
    }

    /**
     * Integrated acceleration noise per unit of starting density. The three covariance entries
     * integrate (dt − u)^k exp(−u/τ) for k = 2, 1, 0. Near zero use their Taylor expansions to
     * avoid subtracting nearly equal terms at the fine simulation step.
     */
    private static Growth(dt: number, q: Density): AxisCovariance
    {
        const tau = typeof q === 'number' ? 0 : q.Decay_s ?? 0;
        if (tau <= 0) return { pp: dt ** 3 / 3, pv: dt * dt / 2, vv: dt };
        const x = dt / tau;
        const vv = -tau * Math.expm1(-x);
        if (x < .01)
        {
            const pv = dt * dt * (.5 - x * (1 / 6 - x * (1 / 24 - x * (1 / 120 - x / 720))));
            const pp = dt ** 3 * (1 / 3 - x * (1 / 12 - x * (1 / 60 - x * (1 / 360 - x / 2520))));
            return { pp, pv, vv };
        }
        const pv = tau * (dt - vv);
        return { pp: tau * (dt * dt - 2 * pv), pv, vv };
    }

    private static Propagate(c: AxisCovariance, dt: number, q: number, growth: AxisCovariance): void
    {
        if (!Number.isFinite(c.pp)) return;
        c.pp += 2 * dt * c.pv + dt * dt * c.vv + q * growth.pp;
        c.pv += dt * c.vv + q * growth.pv;
        c.vv += q * growth.vv;
    }

    /**
     * A position measurement of variance `r`, `gap` seconds after the last: the Kalman update of the
     * covariance, and the error's step toward its plateau. On the plateau a look leaves the position
     * error at drawP·σ_p⁺ and the velocity error at drawV·σ_v⁺, which carries it until the next:
     * the look's departure from that, d = e_p − drawP·σ_p⁺ − e_v·gap, keeps (1 − K_p) of itself, and
     * the velocity's departure from the plateau the last look left keeps (1 − g_v), g_v the share
     * of the velocity variance the look removed (Settle). A first fix draws the axis and starts the error on its plateau, the
     * velocity from the prior `v0`. Returns d² / (σ_p² + r), the step's normalised innovation: near
     * zero while the source keeps the filter's constant velocity, large once a burn the contact
     * carried in moved it (0 for an axis not measured or not yet fixed).
     */
    private static UpdatePosition(c: AxisCovariance, e: AxisError, r: number, v0: number, drift: number, pendingV: number, random: () => number, absorbed: number): number
    {
        if (!Number.isFinite(r)) return 0;
        if (!Number.isFinite(c.pp))
        {
            e.drawP = gaussian(random);
            c.pp = r;
            c.pv = 0;
            e.p = e.drawP * Math.sqrt(r);
            if (!Number.isFinite(c.vv))
            {
                e.drawV = gaussian(random);
                c.vv = v0;
                e.v = e.drawV * Math.sqrt(v0);
                e.plateauV = e.v;
            }
            return 0;
        }
        const s = c.pp + r;
        const kp = c.pp / s;
        const kv = c.pv / s;
        const pv = c.pv;
        const vv = c.vv;
        c.pp = (1 - kp) * c.pp;
        c.pv = (1 - kp) * pv;
        c.vv -= kv * pv;
        // The plateau is the filter's error beyond what the offset took over from the first fix.
        const plateau = e.drawP * Math.sqrt(Math.max(0, c.pp - absorbed));
        const departure = e.p - plateau - drift;
        e.p = plateau + (1 - kp) * departure;
        ErrorProcess.Settle(e, vv > 0 ? 1 - c.vv / vv : 0, c.vv, pendingV);
        return departure * departure / s;
    }

    /** A velocity measurement (the radial speed) of variance `r`: the covariance's update and the velocity error's step to its plateau. */
    private static UpdateVelocity(c: AxisCovariance, e: AxisError, r: number, random: () => number): void
    {
        if (!Number.isFinite(c.vv))
        {
            e.drawV = gaussian(random);
            c.vv = r;
            e.v = e.drawV * Math.sqrt(r);
            e.plateauV = e.v;
            return;
        }
        const s = c.vv + r;
        const kp = c.pv / s;
        const kv = c.vv / s;
        const pv = c.pv;
        c.pp -= kp * pv;
        c.pv = (1 - kv) * pv;
        c.vv = (1 - kv) * c.vv;
        ErrorProcess.Settle(e, kv, c.vv, 0);
    }

    /**
     * The velocity error after a look of velocity gain `gain` and posterior variance `vv`: its new
     * plateau, drawV times the posterior sigma, plus (1 − gain) of its departure from the plateau the
     * last look left (what the source's own change of velocity moved it by). `pending` is the last
     * correction's share not yet in: the estimate is heading past it. The position error's rule: on
     * its plateau the error stays drawV sigma as sigma shrinks.
     */
    private static Settle(e: AxisError, gain: number, vv: number, pending: number): void
    {
        const plateau = e.drawV * Math.sqrt(Math.max(0, vv));
        e.v = plateau + (1 - gain) * (e.v - pending - e.plateauV);
        e.plateauV = plateau;
    }
}
