import { SensorTuning } from '../SensorTuning';

/** Detection laws and seeded deviates shared by receivers. All SNRs are linear power ratios. */
export class Detection
{
    private constructor() {}

    // Switch to the asymptotic form before subtracting two nearly equal doubles.
    private static readonly TailBoundary = -5;

    /** Swerling I threshold for a false-alarm probability: Pfa = exp(−T). */
    public static Threshold(pfa: number): number
    {
        return -Math.log(pfa);
    }

    /** The SNR that gives Pd = 0.5 at the default threshold (a radar's quoted detection range). */
    public static readonly ReferenceSnr = Detection.Threshold(SensorTuning.radar.pfa) / Math.LN2 - 1;

    /** Pd = exp(−T / (1 + SNR)), Swerling I with a square-law detector. */
    public static Probability(snr: number, threshold: number): number
    {
        return Math.exp(-threshold / (1 + snr));
    }

    /** The error function (Abramowitz and Stegun 7.1.26, |error| < 1.5e-7). */
    public static Erf(x: number): number
    {
        const s = Math.sign(x);
        const t = 1 / (1 + 0.3275911 * Math.abs(x));
        const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
        return s * y;
    }

    /** The standard normal distribution function Φ(x). */
    public static NormalCdf(x: number): number
    {
        return 0.5 * (1 + Detection.Erf(x / Math.SQRT2));
    }

    /** ln Φ(x), with the Mills-ratio tail below −5 where Φ itself loses its digits. */
    public static LogNormalCdf(x: number): number
    {
        if (x > Detection.TailBoundary) return Math.log(Detection.NormalCdf(x));
        return -0.5 * x * x - Math.log(-x * Math.sqrt(2 * Math.PI)) + Math.log(1 - 1 / (x * x));
    }

    /**
     * Range of a healthy reference IRST at the median threshold. Nothing but the signal limits it.
     */
    public static IrstReach_km(intensity: number): number
    {
        const ir = SensorTuning.ir;
        return ir.rangeRef_km * Math.sqrt(Math.max(0, intensity) / ir.detectionSnr);
    }

    /** A standard normal deviate from a uniform stream (Box–Muller). */
    public static Gaussian(random: () => number): number
    {
        const u = Math.max(random(), Number.MIN_VALUE);
        return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * random());
    }

    /** A Poisson count with mean λ (Knuth; λ is small here). */
    public static Poisson(lambda: number, random: () => number): number
    {
        if (!(lambda > 0)) return 0;
        const limit = Math.exp(-lambda);
        let count = 0;
        let product = random();
        while (product > limit)
        {
            count++;
            product *= random();
        }
        return count;
    }
}
