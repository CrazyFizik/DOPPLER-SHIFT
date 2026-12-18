import { eTrackSource } from '../enums';
import type { Look } from '../Look';
import type { BearingPlot } from '../observation';
import type { RadarPlot } from '../radar';
import { thresholdFor } from '../signature';
import { SENSOR_TUNING } from '../tuning';
import { DetectionChances } from './DetectionChances';

const SCORE = SENSOR_TUNING.tracker.score;

/**
 * Wald's score of a plot track in a gate (Blackman and Popoli 1999, §6.2): the law that decides how
 * often noise plots make a false track, which the ghost sources draw their birth rate from.
 * - a source's first look: L₁ = ln(β_NT / λ) + the signal term. β_NT is the prior density of new
 *   sources, λ the false plots there: where false plots are dense (clutter, a strobe) a new track
 *   starts low, below the drop bound, and waits for a second look as an initiator;
 * - a hit: ln(Pd / (λ · A)) − d²/2 + the signal term, A the gate's Gaussian area 2π√|S| (√(2πS) for
 *   a bearing). The look is its source's, so d² takes its expected value, the gate's degrees of
 *   freedom;
 * - a miss: ln(1 − Pd).
 * Over one resolution cell λ·A is the cell's Pfa, and a hit's ratio is the existence tests'
 * ln(Pd/Pfa); a gate wider than a cell holds more false plots, so noise confirms less often.
 */
export class GateEvidence
{
    /** Wald's upper bound: confirm, ln((1 − β)/α). */
    public static readonly ConfirmBound = Math.log((1 - SCORE.missRisk) / SCORE.falseRisk);
    /** Wald's lower bound: drop, ln(β/(1 − α)). */
    public static readonly DropBound = Math.log(SCORE.missRisk / (1 - SCORE.falseRisk));

    /** A source's first look: L₁ = ln(β_NT / λ) + the signal term at the likeliest SNR, the plot's own excess less one. */
    public static Initial(sensor: eTrackSource, plot: RadarPlot | BearingPlot | null, density: number): number
    {
        const likeliest = plot !== null && 'amplitude' in plot ? Math.max(0, GateEvidence.Excess(plot) - 1) : 0;
        return Math.log(GateEvidence.NewTargets(sensor) / density) + GateEvidence.SignalGain(sensor, plot, likeliest);
    }

    /** A hit in a gate of Gaussian area `area` where false plots fall at `density`: ln(Pd / (λ·A)) − dof/2 + the signal term. */
    public static Hit(sensor: eTrackSource, snr: number, plot: RadarPlot | BearingPlot | null, density: number, area: number): number
    {
        const { pd } = DetectionChances.Of(sensor, snr);
        const dof = DetectionChances.IsRanged(sensor) ? 2 : 1;
        return Math.log(pd / (density * area)) - dof / 2 + GateEvidence.SignalGain(sensor, plot, snr);
    }

    /** A look that should have seen the source and did not: ln(1 − Pd). */
    public static Miss(sensor: eTrackSource, snr: number): number
    {
        return Math.log(1 - DetectionChances.Of(sensor, snr).pd);
    }

    /**
     * A look's false-plot density, per km² (ranged) or per radian (bearing): the sensor's own law where
     * it gives one (clutter, strobes), else its detector's Pfa over the look's resolution cell.
     */
    public static FalseDensity(look: Look): number
    {
        if (look.Density > 0) return look.Density;
        const { pfa } = DetectionChances.Of(look.Sensor, look.Snr);
        const cell = look.Cell;
        const size = DetectionChances.IsRanged(look.Sensor) ? cell.Range_km * Math.max(1, look.Range_km ?? 1) * cell.Bearing_rad : cell.Bearing_rad;
        return Number.isFinite(size) && size > 0 ? pfa / size : pfa;
    }

    /**
     * The prior density of new sources per unit of a look's measurement: per km² for a ranged look;
     * for a bearing, the same areal density summed over the sensor's reach, ∫₀^R β r dr = β R²/2 per
     * radian. ESM reaches its instrumented limit; the IRST, the reference plume at its threshold.
     */
    private static NewTargets(sensor: eTrackSource): number
    {
        const beta = SCORE.newTargets_km2;
        switch (sensor)
        {
            case eTrackSource.Esm:
                return beta * SENSOR_TUNING.esm.maxRange_km ** 2 / 2;
            case eTrackSource.Infrared:
            {
                const ir = SENSOR_TUNING.ir;
                return beta * ir.rangeRef_km ** 2 / ir.detectionSnr / 2;
            }
            default:
                return beta;
        }
    }

    /**
     * The signal term (Blackman and Popoli §6.2): ln p(amplitude | source of mean SNR s) / p(amplitude |
     * noise), both past the threshold. A radar echo's excess e over the threshold is exponential
     * (Swerling I), of mean 1 + s for a source and 1 for noise: e·s/(1 + s) − ln(1 + s). Other sensors
     * carry no amplitude term.
     */
    private static SignalGain(sensor: eTrackSource, plot: RadarPlot | BearingPlot | null, snr: number): number
    {
        if (sensor !== eTrackSource.Radar || plot === null || !('amplitude' in plot)) return 0;
        const s = Math.max(0, snr);
        return GateEvidence.Excess(plot) * s / (1 + s) - Math.log(1 + s);
    }

    private static Excess(plot: RadarPlot): number
    {
        return plot.amplitude - thresholdFor(SENSOR_TUNING.radar.pfa);
    }
}
