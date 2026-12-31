import { eTrackSource } from './enums';
import { LinkMargin } from './LinkMargin';
import { Detection } from './signals/Detection';
import { SensorTuning } from './SensorTuning';
import { CmsTuning } from './units/CmsTuning';

/** The chance that one look detects a source at its mean SNR, under each sensor's own threshold law. */
export class DetectionChances
{
    private constructor() {}

    private static readonly RadarThreshold = Detection.Threshold(SensorTuning.radar.pfa);

    public static Of(sensor: eTrackSource, snr: number): number
    {
        switch (sensor)
        {
            // The averaged signal of a spot clears the threshold with unit noise.
            case eTrackSource.Infrared: return Detection.NormalCdf(snr - SensorTuning.ir.detectionSnr);
            // A steady emitter against the intercept threshold.
            case eTrackSource.Esm: return LinkMargin.Heard(snr);
            // Swerling I on one look: Pd = exp(−T/(1 + SNR)) at the threshold T of the radar's Pfa.
            default: return Detection.Probability(snr, DetectionChances.RadarThreshold);
        }
    }

    /** Whether a look with this chance is worth taking. */
    public static Worth(chance: number): boolean { return chance > CmsTuning.Faint; }

    /** Whether a sensor's looks range a source. */
    public static IsRanged(sensor: eTrackSource): boolean
    {
        return sensor === eTrackSource.Radar || sensor === eTrackSource.Passive;
    }
}
