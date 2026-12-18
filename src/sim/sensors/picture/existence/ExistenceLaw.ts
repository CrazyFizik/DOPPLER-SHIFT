import { SENSOR_TUNING } from '../../tuning';

const SCORE = SENSOR_TUNING.tracker.score;

/** The smallest chance a look's evidence takes: keeps ln(Pd) and ln(1 − Pd) finite. */
const CHANCE_FLOOR = 1e-12;

/**
 * The laws every existence option shares (Wald 1947; Blackman and Popoli 1999, §6.2). A sighting is
 * tested against the hypothesis Pd it expects: the peak Pd it has held. The truth's Pd at the look
 * drives the outcome, so a source that fades or leaves fails the test it set itself.
 */
export class ExistenceLaw
{
    /** Wald's upper bound: confirm, ln((1 − β)/α). */
    public static readonly ConfirmBound = Math.log((1 - SCORE.missRisk) / SCORE.falseRisk);
    /** Wald's lower bound: drop, ln(β/(1 − α)). */
    public static readonly DropBound = Math.log(SCORE.missRisk / (1 - SCORE.falseRisk));
    /** The most support a long run of detections can store. */
    public static readonly Cap = SCORE.max;

    public static Clamp(p: number): number
    {
        return Math.min(1 - CHANCE_FLOOR, Math.max(CHANCE_FLOOR, p));
    }

    /**
     * A detection's log-likelihood ratio under hypothesis Pd `pdH` against noise of `pfa`, plus the
     * amplitude's own `signal` term where the sensor measures one (see `SignalGain`).
     */
    public static HitEvidence(pdH: number, pfa: number, signal = 0): number
    {
        return Math.log(ExistenceLaw.Clamp(pdH) / ExistenceLaw.Clamp(pfa)) + signal;
    }

    /**
     * The signal term of a detection's amplitude (Blackman and Popoli 1999, §6.2), expected at the
     * source's mean SNR `snr`: a Swerling I echo's excess over the threshold is exponential, of mean
     * 1 + s for a source and 1 for noise, so ln p(e | s)/p(e | noise) = e·s/(1 + s) − ln(1 + s), whose
     * mean under the source is s − ln(1 + s). A bright echo is itself evidence; a faint one adds little.
     */
    public static SignalGain(snr: number): number
    {
        return snr > 0 ? snr - Math.log1p(snr) : 0;
    }

    /** A miss's log-likelihood ratio, negative. */
    public static MissEvidence(pdH: number, pfa: number): number
    {
        return Math.log((1 - ExistenceLaw.Clamp(pdH)) / (1 - ExistenceLaw.Clamp(pfa)));
    }

    /** The expected evidence of one look when the truth detects with `pd`. */
    public static ExpectedEvidence(pd: number, pdH: number, pfa: number, signal = 0): number
    {
        return pd * ExistenceLaw.HitEvidence(pdH, pfa, signal) + (1 - pd) * ExistenceLaw.MissEvidence(pdH, pfa);
    }

    /**
     * Wald's average sample number under the source hypothesis, looks: the stages a confirmation takes.
     * E[n] = ((1 − β)·A + β·B) / D(Pd‖Pfa), with A and B the bounds and D the Kullback–Leibler divergence.
     */
    public static ConfirmLooks(pdH: number, pfa: number, signal = 0): number
    {
        const divergence = ExistenceLaw.ExpectedEvidence(pdH, pdH, pfa, signal);
        if (!(divergence > 0)) return Infinity;
        const n = ((1 - SCORE.missRisk) * ExistenceLaw.ConfirmBound + SCORE.missRisk * ExistenceLaw.DropBound) / divergence;
        return Math.max(1, Math.ceil(n));
    }

    /** Misses in a row that take a score from `from` down to the drop bound. */
    public static MissRun(from: number, pdH: number, pfa: number): number
    {
        const step = -ExistenceLaw.MissEvidence(pdH, pfa);
        if (!(step > 0)) return Infinity;
        return Math.max(1, Math.ceil((from - ExistenceLaw.DropBound) / step));
    }

    /**
     * The Pd a sighting expects of its source: the truth's Pd at the look, but never below the Pd the
     * sets' ranges are specified at. The tracker judges a new plot by its measured amplitude, which
     * crossed the threshold, so even a noise plot is expected to recur at that Pd.
     */
    public static Expected(pd: number): number
    {
        return Math.max(pd, SENSOR_TUNING.tracker.existence.hypothesisPd);
    }

    /** Option D spreads the remaining evidence by a unit-mean Erlang variate with Wald's stage count. */
    public static DrawThreshold(pd: number, pfa: number, random: () => number, signal: number): number
    {
        const peak = ExistenceLaw.Expected(pd);
        const first = ExistenceLaw.HitEvidence(peak, pfa, signal);
        if (first >= ExistenceLaw.ConfirmBound) return ExistenceLaw.ConfirmBound;
        const stages = ExistenceLaw.ConfirmLooks(peak, pfa, signal);
        if (!Number.isFinite(stages)) return Infinity;
        let erlang = 0;
        for (let i = 0; i < stages; i++) erlang -= Math.log1p(-random());
        return Math.min(ExistenceLaw.Cap, first + (ExistenceLaw.ConfirmBound - first) * erlang / stages);
    }
}
