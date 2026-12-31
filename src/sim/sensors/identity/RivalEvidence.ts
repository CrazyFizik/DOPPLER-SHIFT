/** One feature of a catalogue design, compared with every rival. */
export interface IDifference
{
    readonly Delta2: Float64Array;
    readonly Variance: Float64Array;
    /** Optional continuous prior variances for Gaussian KL variance-mismatch (Occam) penalty. */
    readonly Spread?: { readonly Source: number; readonly Rival: Float64Array };
}

/** One private draw per contact and rival. Only measured features contribute information. */
export class RivalEvidence
{
    private readonly _bias: Float64Array;
    private readonly _precision: Float64Array;
    private readonly _applied: Float64Array;
    private readonly _changed: number[] = [];
    private readonly _distance: Float64Array;
    private readonly _divergence: Float64Array;
    private readonly _posterior: Float64Array;
    private _newChannel = false;
    private _measured?: Float64Array;
    private _reported = false;

    public constructor(private readonly _sample: number, private readonly _logPrior: Float64Array,
        private readonly _features: readonly (IDifference | null)[], normal: (index: number) => number)
    {
        const count = _logPrior.length;
        this._precision = new Float64Array(_features.length);
        this._applied = new Float64Array(_features.length);
        this._distance = new Float64Array(count);
        this._divergence = new Float64Array(count);
        this._posterior = new Float64Array(count);
        this._bias = new Float64Array(count);
        for (let i = 0; i < count; i++) if (i !== _sample) this._bias[i] = normal(i);
    }

    public get NewChannel(): boolean { return this._newChannel; }

    public Add(channel: number, precision: number): void
    {
        if (!(precision > 0) || !Number.isFinite(precision) || !this._features[channel]) return;
        const current = this._precision[channel];
        if (current === 0) this._newChannel = true;
        if (current === this._applied[channel]) this._changed.push(channel);
        this._precision[channel] = current + precision;
    }

    /** A measured answer already includes receiver errors. Count its likelihood once without drawing another error. */
    public Report(indices: readonly number[], logRatio: number): void
    {
        if (!indices.length || !logRatio || !Number.isFinite(logRatio)) return;
        if (!this._measured)
        {
            this._measured = this._logPrior.slice();
            this._newChannel = true;
        }
        for (const i of indices) this._measured[i] += logRatio;
        this._reported = true;
    }

    /** Non-negative Gaussian KL variance-mismatch term: v0/vj - 1 + ln(vj/v0), zero at precision 0 or equal variances. */
    private static VariancePenalty(sourceVar: number, rivalVar: number, precision: number): number
    {
        if (!(precision > 0) || sourceVar === rivalVar) return 0;
        const inv = 1 / precision;
        const v0 = sourceVar + inv;
        const vj = rivalVar + inv;
        return v0 / vj - 1 + Math.log(vj / v0);
    }

    /** Update only the changed terms of D. Repeated reads leave the numbers untouched. */
    public Review(): boolean
    {
        if (!this._changed.length && !this._reported) return false;
        this._reported = false;
        const weights = this._measured ?? this._logPrior;
        for (const c of this._changed)
        {
            const { Delta2, Variance, Spread } = this._features[c]!;
            const p = this._precision[c];
            const old = this._applied[c];
            this._applied[c] = p;
            for (let j = 0; j < this._distance.length; j++)
            {
                if (Delta2[j] !== 0)
                {
                    // Difference of P / (1 + variance * P) at the two precisions.
                    this._distance[j] += Delta2[j] * (p - old) / ((1 + Variance[j] * p) * (1 + Variance[j] * old));
                }
                if (Spread && Spread.Rival[j] !== Spread.Source)
                {
                    this._divergence[j] += RivalEvidence.VariancePenalty(Spread.Source, Spread.Rival[j], p)
                        - RivalEvidence.VariancePenalty(Spread.Source, Spread.Rival[j], old);
                }
            }
        }
        this._changed.length = 0;
        this._newChannel = false;
        const scores = this._posterior;
        let peak = -Infinity;
        for (let j = 0; j < scores.length; j++)
        {
            const d = this._distance[j];
            scores[j] = weights[j] - (d + this._divergence[j]) / 2 - Math.sqrt(d) * this._bias[j];
            peak = Math.max(peak, scores[j]);
        }
        let sum = 0;
        for (let j = 0; j < scores.length; j++) sum += scores[j] = Math.exp(scores[j] - peak);
        for (let j = 0; j < scores.length; j++) scores[j] /= sum;
        return true;
    }

    public Probability(index: number): number
    {
        return this._posterior[index];
    }

    /** Priors and feature tables are immutable. A branch keeps its existing biases, including rare channels. */
    public Clone(): RivalEvidence
    {
        const copy = new RivalEvidence(this._sample, this._logPrior, this._features, i => this._bias[i]);
        copy._precision.set(this._precision);
        copy._applied.set(this._applied);
        copy._distance.set(this._distance);
        copy._divergence.set(this._divergence);
        copy._posterior.set(this._posterior);
        copy._changed.push(...this._changed);
        copy._newChannel = this._newChannel;
        copy._measured = this._measured?.slice();
        copy._reported = this._reported;
        return copy;
    }
}
