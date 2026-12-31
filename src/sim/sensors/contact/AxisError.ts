import type { eObservationChannel } from '../enums';

/** Cross covariance of the estimate error with one receiver's unit-variance alignment bias. */
export interface IBias
{
    Position: number;
    Speed: number;
    /** Last calibration scale applied on this channel (guards against scale-change bias cancellation). */
    Scale?: number;
}

/**
 * Scalar Schmidt-Kalman consider filter for one position and its rate.
 * Stores the reducible (free) covariance separately from per-receiver calibration biases and
 * unit-variance consider acceleration [c_p, c_v] so total covariance
 * P = P_free + Σ b_i b_i^T + c c^T remains strictly positive semi-definite under Joseph-form
 * updates, phase mixtures, DWNA renewals and changing measurement scales.
 */
export class AxisError
{
    private _freeP = Infinity;
    private _freeD = 0;
    private _freeV = Infinity;
    private _accP = 0;
    private _accV = 0;
    private _provisional = false;
    private _bias = new Map<eObservationChannel, IBias>();

    public get Position(): number
    {
        if (!this.Started) return Infinity;
        let total = this._freeP + this._accP * this._accP;
        for (const b of this._bias.values()) total += b.Position * b.Position;
        return total;
    }

    public get Drift(): number
    {
        if (!this.Started) return 0;
        let total = this._freeD + this._accP * this._accV;
        for (const b of this._bias.values()) total += b.Position * b.Speed;
        return total;
    }

    public get Speed(): number
    {
        if (!this.Started) return Infinity;
        if (!Number.isFinite(this._freeV)) return Infinity;
        let total = this._freeV + this._accV * this._accV;
        for (const b of this._bias.values()) total += b.Speed * b.Speed;
        return total;
    }

    public get Started(): boolean { return this._freeP < Infinity; }
    public get FreePosition(): number { return this._freeP; }
    public get FreeDrift(): number { return this._freeD; }
    public get FreeSpeed(): number { return this._freeV; }
    public get AccPosition(): number { return this._accP; }
    public get AccSpeed(): number { return this._accV; }
    public get Provisional(): boolean { return this._provisional; }
    public get Biases(): ReadonlyMap<eObservationChannel, IBias> { return this._bias; }

    /** Reconstruct a 1D axis from reducible covariance components, consider acceleration and per-channel biases. */
    public static FromComponents(
        freeP: number, freeD: number, freeV: number, biases: ReadonlyMap<eObservationChannel, IBias>,
        accP = 0, accV = 0,
    ): AxisError
    {
        const axis = new AxisError();
        axis._freeP = Math.max(0, freeP);
        axis._freeD = freeD;
        axis._freeV = Number.isFinite(freeV) ? Math.max(0, freeV) : Infinity;
        axis._accP = accP;
        axis._accV = accV;
        for (const [channel, bias] of biases) axis._bias.set(channel, { Position: bias.Position, Speed: bias.Speed, Scale: bias.Scale });
        return axis;
    }

    /** Continuous white-noise acceleration of intensity q over h seconds (CwnaRevisit). */
    public Predict(h: number, q: number): void
    {
        if (!this.Started) return;
        this._provisional = false;
        this._freeP += h * (2 * this._freeD + h * (this._freeV + q * h / 3));
        this._freeD += h * (this._freeV + q * h / 2);
        this._freeV += q * h;
        this._accP += h * this._accV;
        for (const b of this._bias.values()) b.Position += h * b.Speed;
    }

    /**
     * Exact zero-Q Schmidt-Kalman prediction under an unknown consider acceleration of standard deviation `sigma`.
     * Strictly invariant to step subdivision (F(h2)(F(h1)c + G(h1)) + G(h2) = F(h1+h2)c + G(h1+h2)).
     */
    public PredictConsider(h: number, sigma: number): void
    {
        if (!this.Started) return;
        this._provisional = false;
        this._freeP += h * (2 * this._freeD + h * this._freeV);
        this._freeD += h * this._freeV;
        this._accP += h * this._accV + 0.5 * sigma * h * h;
        this._accV += sigma * h;
        for (const b of this._bias.values()) b.Position += h * b.Speed;
    }

    /**
     * DWNA renewal: decay correlation with past unknown acceleration by `reset` in [0, 1] while
     * preserving total state covariance by transferring (1 - (1 - reset)^2) c c^T into P_free.
     */
    public Renew(reset: number): void
    {
        if (!this.Started) return;
        const r = Math.max(0, Math.min(1, reset));
        if (!(r > 0) || this._accP === 0 && this._accV === 0) return;
        const moved = r * (2 - r);
        this._freeP += moved * this._accP * this._accP;
        if (Number.isFinite(this._freeV))
        {
            this._freeD += moved * this._accP * this._accV;
            this._freeV += moved * this._accV * this._accV;
        }
        const keep = 1 - r;
        this._accP *= keep;
        this._accV *= keep;
    }

    /** One initial rate scale, without counting a second plot. */
    public Open(variance: number): void
    {
        if (this.Started) return;
        this._freeV = Math.min(this._freeV, variance);
        this._provisional = true;
    }

    /** Only the independent noise scales with exposure. Mix the updated and predicted moments by phase. */
    public Fix(noise: number, own: number, channel: eObservationChannel, phase = 1): void
    {
        const offset = Math.sqrt(Math.max(0, own));
        let bias = this._bias.get(channel);
        const scaleChanged = bias?.Scale !== undefined && Math.abs(offset - bias.Scale) > 1e-12 * Math.max(1, offset, bias.Scale);
        if (!bias && offset > 0)
        {
            bias = { Position: 0, Speed: 0, Scale: offset };
            this._bias.set(channel, bias);
        }
        else if (bias) bias.Scale = offset;
        if (!this.Started)
        {
            this._freeP = Math.max(0, noise);
            this._accP = this._accV = 0;
            if (bias) bias.Position = offset;
            return;
        }
        // Compute P_{-j} = P_free + c c^T + sum_{i != j} b_i b_i^T without subtraction so PSD is exact.
        let pMj = this._freeP + this._accP * this._accP;
        let dMj = this._freeD + this._accP * this._accV;
        for (const b of this._bias.values())
        {
            if (b === bias) continue;
            pMj += b.Position * b.Position;
            dMj += b.Position * b.Speed;
        }
        const bp = bias?.Position ?? 0;
        const bv = bias?.Speed ?? 0;
        const total = pMj + (offset - bp) ** 2 + noise;
        if (!(total > 0) || !Number.isFinite(total)) return;
        const x = pMj + bp * (bp - offset);
        const v = dMj + bv * (bp - offset);
        const gRaw = x / total;
        // When calibration scale changes between looks (e.g. angular boresight mapped into km as
        // range closes or opens), clamp the scalar gain to [0, 1] so the filter cannot cancel bias.
        // At constant scale, retain exact unconstrained Schmidt-Kalman fusion across channels.
        if (scaleChanged && gRaw <= 0) return;
        const clamped = scaleChanged && gRaw > 1;
        const k = clamped ? 1 : gRaw;
        const finiteV = Number.isFinite(this._freeV);
        const l = finiteV ? (clamped ? v / x : v / total) : 0;

        // Exact Joseph-form update of reducible 2x2 covariance.
        const q0 = 1 - k;
        const pPost = Math.max(0, q0 * q0 * this._freeP + k * k * noise);
        const dPost = finiteV ? q0 * (this._freeD - l * this._freeP) + k * l * noise : 0;
        const vPost = finiteV ? Math.max(0, this._freeV - 2 * l * this._freeD + l * l * (this._freeP + noise)) : Infinity;

        // Exact phase mixture using the Law of Total Variance:
        // (1 - w) b b^T + w b+ b+^T = b_mix b_mix^T + w(1 - w) (b+ - b)(b+ - b)^T.
        const w0 = 1 - phase;
        const w1 = phase;
        const mix = w0 * w1;
        this._freeP = w0 * this._freeP + w1 * pPost;
        this._freeD = finiteV ? w0 * this._freeD + w1 * dPost : 0;
        this._freeV = finiteV ? w0 * this._freeV + w1 * vPost : Infinity;
        // Consider acceleration has zero gain (s = 0).
        if (this._accP !== 0)
        {
            const dp = -k * this._accP;
            const dv = -l * this._accP;
            this._accP += w1 * dp;
            this._accV += w1 * dv;
            if (mix > 0)
            {
                this._freeP += mix * dp * dp;
                if (finiteV)
                {
                    this._freeD += mix * dp * dv;
                    this._freeV += mix * dv * dv;
                }
            }
        }
        for (const b of this._bias.values())
        {
            const residual = (b === bias ? offset : 0) - b.Position;
            const dp = k * residual;
            const dv = l * residual;
            b.Position += w1 * dp;
            b.Speed += w1 * dv;
            if (mix > 0)
            {
                this._freeP += mix * dp * dp;
                if (finiteV)
                {
                    this._freeD += mix * dp * dv;
                    this._freeV += mix * dv * dv;
                }
            }
        }
    }

    /** A direct rate observation carries no position alignment. */
    public Rate(noise: number, phase = 1, direct = false): void
    {
        // A second packet of the opening epoch can carry the first actual Doppler.
        if (direct && this._provisional) this._freeV = Infinity;
        this._provisional = false;
        if (!Number.isFinite(this._freeV))
        {
            this._freeV = Math.max(0, noise);
            this._accV = 0;
            return;
        }
        const totalV = this.Speed;
        const totalD = this.Drift;
        const total = totalV + noise;
        if (!(total > 0) || !Number.isFinite(total)) return;
        const k = totalD / total;
        const l = totalV / total;
        const r = 1 - l;

        // Exact Joseph-form update on H = [0, 1], R = noise: (I - K H) P_free (I - K H)^T + R K K^T.
        const pPost = Math.max(0, this._freeP - 2 * k * this._freeD + k * k * (this._freeV + noise));
        const dPost = r * (this._freeD - k * this._freeV) + k * l * noise;
        const vPost = Math.max(0, r * r * this._freeV + l * l * noise);

        const w0 = 1 - phase;
        const w1 = phase;
        const mix = w0 * w1;
        this._freeP = w0 * this._freeP + w1 * pPost;
        this._freeD = w0 * this._freeD + w1 * dPost;
        this._freeV = w0 * this._freeV + w1 * vPost;
        if (this._accV !== 0)
        {
            const dp = -k * this._accV;
            const dv = -l * this._accV;
            this._accP += w1 * dp;
            this._accV += w1 * dv;
            if (mix > 0)
            {
                this._freeP += mix * dp * dp;
                this._freeD += mix * dp * dv;
                this._freeV += mix * dv * dv;
            }
        }
        for (const b of this._bias.values())
        {
            const dp = -k * b.Speed;
            const dv = -l * b.Speed;
            b.Position += w1 * dp;
            b.Speed += w1 * dv;
            if (mix > 0)
            {
                this._freeP += mix * dp * dp;
                this._freeD += mix * dp * dv;
                this._freeV += mix * dv * dv;
            }
        }
    }

    /** The same error in other units: an angle seen at a distance, or back. */
    public Scale(k: number): void
    {
        const k2 = k * k;
        this._freeP *= k2;
        this._freeD *= k2;
        this._freeV *= k2;
        this._accP *= k;
        this._accV *= k;
        for (const b of this._bias.values())
        {
            b.Position *= k;
            b.Speed *= k;
            if (b.Scale !== undefined) b.Scale *= Math.abs(k);
        }
    }

    public Exact(): void
    {
        this._provisional = false;
        this._freeP = this._freeD = this._freeV = 0;
        this._accP = this._accV = 0;
        this._bias.clear();
    }

    public Clone(): AxisError
    {
        const copy = new AxisError();
        copy._freeP = this._freeP;
        copy._freeD = this._freeD;
        copy._freeV = this._freeV;
        copy._accP = this._accP;
        copy._accV = this._accV;
        copy._provisional = this._provisional;
        for (const [channel, bias] of this._bias) copy._bias.set(channel, { Position: bias.Position, Speed: bias.Speed, Scale: bias.Scale });
        return copy;
    }
}
