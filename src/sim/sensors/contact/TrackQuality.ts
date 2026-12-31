import { eTrackQualityModel } from '../enums';
import { CmsTuning } from '../units/CmsTuning';

/** Current observer-local uncertainty slice evaluated by `TrackQuality.Evaluate`. */
export interface ITrackQualitySample
{
    readonly Ranged: boolean;
    readonly Error_km: number;
    readonly ErrorAlong_km: number;
    readonly ErrorAcross_km: number;
    readonly Worst_km: number;
    readonly Bearing_rad: number;
    readonly BearingLimit_rad: number;
}

/**
 * Observer-local spatial quality read directly from current error and loss scale, with no memory of its own.
 * Never depends on another ship class or a fleet-wide catalogue constant: 0 sits at the observer's loss ceiling
 * (`worst_km` or `cellSigma`) and 1 is reached only at exact zero error, with real sensors approaching 1
 * asymptotically toward `CmsTuning.IdealError_km`.
 */
export class TrackQuality
{
    /** Direction and range each account for half of the spatial solution. */
    public static readonly BearingCeiling = 1 / 2;
    /** Angular precision scale toward which `LogBearing` climbs asymptotically (0.01 deg, rad). */
    public static readonly IdealBearing_rad = 0.01 * Math.PI / 180;

    private constructor() {}

    public static Bearing(sigma: number, cellSigma: number): number
    {
        return cellSigma > 0 ? TrackQuality.BearingCeiling * Math.max(0, 1 - sigma / cellSigma) : 0;
    }

    /** Logarithmic bearing quality matched to logarithmic point scales so `PSV -> BRG` avoids a linear plateau. */
    public static LogBearing(sigma: number, cellSigma: number, ideal_rad: number = TrackQuality.IdealBearing_rad): number
    {
        return cellSigma > 0 ? TrackQuality.BearingCeiling * TrackQuality.LogQuality(sigma, cellSigma, ideal_rad) : 0;
    }

    /**
     * Smooth asymptotic logarithmic (information-gain) normalization from `worst_km` (0) toward `ideal_km` (→ 1).
     * Exact 0 at `error_km >= worst_km`, exact 1 only at `error_km <= 0`, and strictly `< 1` for every real sensor.
     */
    public static LogQuality(error_km: number, worst_km: number, ideal_km: number = CmsTuning.IdealError_km): number
    {
        if (!(worst_km > 0) || !Number.isFinite(error_km) || error_km >= worst_km * (1 - 1e-12)) return 0;
        if (error_km <= 0) return 1;
        const scale = Math.max(1e-9, ideal_km);
        const top = Math.log((worst_km + scale) / scale);
        if (!(top > 0)) return 0;
        return Math.max(0, Math.min(1, Math.log((worst_km + scale) / (error_km + scale)) / top));
    }

    /** Linear normalization from `worst_km` (0) to exact zero error (1), retained beside `LogQuality` for comparisons. */
    public static LinearQuality(error_km: number, worst_km: number, _ideal_km: number = CmsTuning.IdealError_km): number
    {
        if (!(worst_km > 0) || !Number.isFinite(error_km) || error_km >= worst_km * (1 - 1e-12)) return 0;
        if (error_km <= 0) return 1;
        return Math.max(0, Math.min(1, 1 - error_km / worst_km));
    }

    /**
     * The ellipse resolves both coordinates on the observer-local `LogQuality` scale (which already incorporates
     * fused passive bearings via covariance). A confirmed passive line floors the score at `bearing` so neither
     * `BRG -> POINT` promotion nor `PSV -> BRG` range loss jumps discontinuously.
     */
    public static Point(
        error_km: number,
        worst_km: number,
        bearing: number,
        ideal_km: number = CmsTuning.IdealError_km,
    ): number
    {
        if (!(worst_km > 0) || error_km >= worst_km) return bearing;
        return Math.max(TrackQuality.LogQuality(error_km, worst_km, ideal_km), bearing);
    }

    /**
     * Rotation-invariant 2D Gaussian differential entropy gain across both principal semi-axes.
     * Scaling each axis loss ceiling by `1 / sqrt(2)` aligns isotropic circular loss (`a = b = worst_km / sqrt(2)`)
     * with Euclidean exhaustion (`hypot(a, b) >= worst_km`), so quality vanishes continuously to `bearing` at loss.
     */
    public static AreaEntropy(
        semiMajor_km: number,
        semiMinor_km: number,
        worst_km: number,
        bearing: number,
        ideal_km: number = CmsTuning.IdealError_km,
    ): number
    {
        if (!(worst_km > 0) || !Number.isFinite(semiMajor_km) || !Number.isFinite(semiMinor_km)) return bearing;
        if (Math.hypot(semiMajor_km, semiMinor_km) >= worst_km) return bearing;
        const axisWorst = worst_km * Math.SQRT1_2;
        const quality = 0.5 * TrackQuality.LogQuality(semiMajor_km, axisWorst, ideal_km)
            + 0.5 * TrackQuality.LogQuality(semiMinor_km, axisWorst, ideal_km);
        return Math.max(quality, bearing);
    }

    /** Evaluate spatial quality under the selected `eTrackQualityModel`. */
    public static Evaluate(
        sample: ITrackQualitySample,
        model: eTrackQualityModel = CmsTuning.QualityModel,
        ideal_km: number = CmsTuning.IdealError_km,
    ): number
    {
        switch (model)
        {
            case eTrackQualityModel.AreaEntropy:
            {
                const bearing = TrackQuality.LogBearing(sample.Bearing_rad, sample.BearingLimit_rad);
                return sample.Ranged
                    ? TrackQuality.AreaEntropy(sample.ErrorAlong_km, sample.ErrorAcross_km, sample.Worst_km, bearing, ideal_km)
                    : bearing;
            }
            case eTrackQualityModel.LinearHypot:
            {
                const bearing = TrackQuality.Bearing(sample.Bearing_rad, sample.BearingLimit_rad);
                if (!sample.Ranged || !(sample.Worst_km > 0) || sample.Error_km >= sample.Worst_km) return bearing;
                return Math.max(TrackQuality.LinearQuality(sample.Error_km, sample.Worst_km, ideal_km), bearing);
            }
            case eTrackQualityModel.LogHypot:
            default:
            {
                const bearing = TrackQuality.Bearing(sample.Bearing_rad, sample.BearingLimit_rad);
                return sample.Ranged
                    ? TrackQuality.Point(sample.Error_km, sample.Worst_km, bearing, ideal_km)
                    : bearing;
            }
        }
    }
}
