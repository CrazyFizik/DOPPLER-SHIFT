import { toBearingDeg } from '../vec';

/** A display value and the resolution at which it was rounded, in the same units. */
export interface IDisplayReading
{
    readonly Value: number;
    readonly Step: number;
}

/** Quantisation for the bridge only. No rounding is fed back into the world or contact model. */
export class InformationLadder
{
    public static readonly Confidence = 1;
    /** Each angular increment divides a full turn, including the last bin around north. */
    public static readonly Degrees: readonly number[] = [1, 2, 5, 10, 15, 30, 45, 90];
    /** The plot reads whole kilometres. The fastest numerical velocity readout uses hundredths. */
    public static readonly Kilometres: readonly number[] = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1_000, 2_000, 5_000, 10_000, 20_000, 50_000, 100_000];
    public static readonly KilometresPerSecond: readonly number[] = [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100];

    private constructor() {}

    /** Select the first supported graduation no finer than the error in display units. */
    public static DisplayStep(sigma: number, series: readonly number[], k: number = InformationLadder.Confidence): number | null
    {
        if (!Number.isFinite(sigma) || sigma < 0 || !Number.isFinite(k) || k <= 0) return null;
        const minimum = k * sigma;
        for (const step of series) if (step >= minimum && step > 0 && Number.isFinite(step)) return step;
        return null;
    }

    /** A sign or magnitude below its own uncertainty is unknown. Exact zero remains a reading. */
    public static Scalar(value: number, sigma: number, series: readonly number[], k: number = InformationLadder.Confidence): IDisplayReading | null
    {
        if (!Number.isFinite(value) || Math.abs(value) < k * sigma) return null;
        const step = InformationLadder.DisplayStep(sigma, series, k);
        if (step === null) return null;
        const count = Math.round(Math.abs(value) / step);
        if (count === 0 && value !== 0) return null;
        return { Value: value < 0 ? -count * step : count * step, Step: step };
    }

    /** Ship speed and relative approach share the same resolution rule. Our own velocity is known. */
    public static Speed(speed: number, sigma: number | undefined, k: number = InformationLadder.Confidence): IDisplayReading | null
    {
        return sigma === undefined ? null : InformationLadder.Scalar(speed, sigma, InformationLadder.KilometresPerSecond, k);
    }

    /** Directions are circular. The numerical distance from north does not measure observability. */
    public static Bearing(angle: number, sigma: number, k: number = InformationLadder.Confidence): IDisplayReading | null
    {
        if (!Number.isFinite(angle)) return null;
        const step = InformationLadder.DisplayStep(sigma * 180 / Math.PI, InformationLadder.Degrees, k);
        if (step === null) return null;
        return { Value: Math.round(toBearingDeg(angle) / step) * step % 360, Step: step };
    }
}
