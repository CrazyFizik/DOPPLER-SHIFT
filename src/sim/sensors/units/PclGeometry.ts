import { add, dot, fromAngle, length, normalize, scale, sub, type Vec2 } from '../../vec';
import type { IVelocityProjection } from '../Observation';
import { SensorTuning } from '../SensorTuning';

/** An independently ranged illuminator in receiver-relative position and world velocity. */
export interface IPclReference
{
    readonly offset: Vec2;
    readonly distance: number;
    readonly err: number;
    readonly velocity: Vec2;
    readonly velocityVariance: number;
}

export interface IPclFix
{
    readonly pos: Vec2;
    readonly direction: Vec2;
    readonly measured: number;
    readonly pathEstimate: number;
    readonly delayGain: number;
    readonly rangeBearing_km: number;
    readonly errAlong: number;
    readonly errCross: number;
}

/** Bistatic inversion uses receiver measurements and the independent reference only. */
export class PclGeometry
{
    private constructor() {}

    // Numerical guards at the direct pulse and at a vanishing Doppler projection.
    private static readonly OriginEpsilon_km = 1e-9;
    private static readonly MinimumGain = 1e-6;
    /** Do not resolve a direction within one kilometre of the transmitter. */
    public static readonly MinimumLeg_km = 1;

    /**
     * Intersect the measured ray u with the ellipse around our origin and the estimated
     * transmitter a. The sum of distances k is the excess path plus the direct path.
     * Differentiate r = (k² − |a|²) / 2(k − a·u) for delay, bearing and transmitter error.
     */
    public static Locate(belief: IPclReference, delay: number, bearing: number, delayErr: number, errBearing: number): IPclFix | undefined
    {
        const pcl = SensorTuning.passive;
        const u = fromAngle(bearing, 1);
        const a = belief.offset;
        const k = delay + belief.distance;
        const denominator = 2 * (k - dot(a, u));
        if (denominator <= 0) return undefined;
        const measured = (k * k - dot(a, a)) / denominator;
        if (!(measured > 0)) return undefined;
        // The inverse is unstable when the denominator or the measured range can cross zero.
        const slack = denominator / 2;
        const across = { x: -u.y, y: u.x };
        const cross = dot(a, across);
        const aHat = { x: a.x / Math.max(belief.distance, PclGeometry.OriginEpsilon_km), y: a.y / Math.max(belief.distance, PclGeometry.OriginEpsilon_km) };
        const gradA = {
            x: ((k - measured) * aHat.x - a.x + measured * u.x) / slack,
            y: ((k - measured) * aHat.y - a.y + measured * u.y) / slack,
        };
        const slackError = Math.hypot(delayErr, errBearing * cross, belief.err * length(sub(aHat, u)));
        if (slack <= pcl.geometrySigma * slackError || measured >= k) return undefined;
        const delayGain = (k - measured) / slack;
        const rangeBearing_km = measured * cross / slack;
        const errAlong = Math.hypot(
            delayErr * delayGain,
            errBearing * rangeBearing_km,
            belief.err * length(gradA),
        );
        if (measured <= pcl.geometrySigma * errAlong) return undefined;
        const pos = fromAngle(bearing, measured);
        return {
            pos, direction: u, measured, pathEstimate: length(sub(pos, a)), delayGain,
            rangeBearing_km, errAlong, errCross: measured * errBearing,
        };
    }

    /** Project a measured path rate onto the bistatic bisector and propagate reference errors. */
    public static Project(fix: IPclFix, belief: IPclReference, receiverVelocity: Vec2, pathRate: number,
        rateError: number, speedEnvelope: number): IVelocityProjection | undefined
    {
        const { pos, direction, pathEstimate, measured, errAlong, errCross } = fix;
        if (pathEstimate <= PclGeometry.MinimumLeg_km || belief.distance <= PclGeometry.MinimumLeg_km) return undefined;

        const it = normalize(sub(pos, belief.offset));
        const ri = normalize(belief.offset);
        const projectionAxis = add(it, direction);
        const gain = length(projectionAxis);
        if (gain <= PclGeometry.MinimumGain) return undefined;

        const illuminatorAxis = add(it, ri);
        const receiverAxis = sub(direction, ri);
        const positionError = Math.hypot(errAlong, errCross);
        const angularError = positionError / pathEstimate + positionError / measured
            + belief.err / pathEstimate + belief.err / belief.distance;
        const value = (pathRate + dot(illuminatorAxis, belief.velocity) + dot(receiverAxis, receiverVelocity)) / gain;
        const speed = Math.max(Math.abs(value), speedEnvelope);
        const geometryError = angularError * (speed + length(belief.velocity) + length(receiverVelocity));
        return {
            axis: scale(projectionAxis, 1 / gain),
            value,
            error: Math.hypot(rateError, Math.sqrt(belief.velocityVariance) * length(illuminatorAxis), geometryError) / gain,
        };
    }
}
