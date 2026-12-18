import { eTrackSource } from '../enums';
import { LinkMargin } from '../LinkMargin';
import { detectionProbability, irFalseAlarm, normalCdf, thresholdFor } from '../signature';
import { SENSOR_TUNING } from '../tuning';

/** The smallest chance a look's evidence takes: keeps ln(Pd) and ln(1 − Pd) finite. */
const CHANCE_FLOOR = 1e-12;

/**
 * One look's detection chances under each sensor's own threshold law: the chance it detects a source
 * at its mean SNR, and the chance its detector passes noise in one resolution cell.
 */
export class DetectionChances
{
    public static Of(sensor: eTrackSource, snr: number): { pd: number; pfa: number }
    {
        const clamp = (p: number): number => Math.min(1 - CHANCE_FLOOR, Math.max(CHANCE_FLOOR, p));
        switch (sensor)
        {
            case eTrackSource.Infrared:
            {
                const t = SENSOR_TUNING.ir.detectionSnr;
                return { pd: clamp(normalCdf(snr - t)), pfa: clamp(irFalseAlarm(t)) };
            }
            case eTrackSource.Esm:
                // ESM hears a steady emitter by the intercept law (LinkMargin.Heard); noise in one channel
                // and bearing cell crosses its threshold, the detection margin above it, as a Rayleigh
                // envelope does: exp(−10^(margin/10)).
                return { pd: clamp(LinkMargin.Heard(snr)), pfa: clamp(LinkMargin.InterceptFalseAlarm) };
            default:
            {
                // Swerling I on one look: Pd = exp(−T/(1 + SNR)) at the threshold T of the radar's Pfa.
                const pfa = SENSOR_TUNING.radar.pfa;
                return { pd: clamp(detectionProbability(snr, thresholdFor(pfa))), pfa };
            }
        }
    }

    /** Whether a sensor's looks range a source. */
    public static IsRanged(sensor: eTrackSource): boolean
    {
        return sensor === eTrackSource.Radar || sensor === eTrackSource.Passive;
    }
}
