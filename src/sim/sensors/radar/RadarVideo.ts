import type { IRadarBlueprint } from '../catalog/RadarBlueprints';
import { add, fromAngle, type Vec2 } from '../../vec';
import { RadiansPerDegree } from '../signals/Signature';
import { Detection } from '../signals/Detection';
import { SensorTuning } from '../SensorTuning';
import { eSearchPattern } from '../enums';
import type { IRadarState } from '../units/RadarControls';
import type { IRadarPlot } from './RadarEcho';

/** A radar screen retains only anonymous echo positions and their illumination times. */
export class RadarVideo
{
    private _alternate = false;

    public CopyFrom(other: RadarVideo): void
    {
        this._alternate = other._alternate;
    }

    /** Thermal error is already in the measured echo. Draw the finite pulse and beam footprint once. */
    public static Paint(spec: IRadarBlueprint, origin: Vec2, plot: IRadarPlot, random: () => number, range = plot.range): Vec2
    {
        const { along, across } = RadarVideo.PaintedOffset(spec, plot, random);
        const offset = plot.range > 0 ? across / plot.range : 0;
        return add(origin, fromAngle(plot.bearing + offset, range + along));
    }

    /**
     * Where in its painted cell one raw return shows, km along and across the line of sight from the
     * plot's centre. The sweeping beam paints an echo wherever its two-way pattern keeps it over the
     * threshold: with a Gaussian beam of 3 dB width θ_B the two-way gain is exp(−8 ln2 θ²/θ_B²), so an
     * echo of peak power A (in noise units, over the threshold T) paints ±θ_B √(ln(A/T) / (8 ln 2)),
     * the 3 dB two-way width at A = 2T. A bright echo blooms wider, a weak one (far, in clutter or under
     * jamming) shrinks to a speck. In range it fills one pulse, the range resolution.
     */
    public static PaintedOffset(spec: IRadarBlueprint, plot: IRadarPlot, random: () => number): { along: number; across: number }
    {
        const threshold = Detection.Threshold(SensorTuning.radar.pfa);
        const excess = Math.log(Math.max(1, (plot.amplitude ?? threshold) / threshold));
        const half = spec.beamWidth_deg * RadiansPerDegree * Math.sqrt(excess / (8 * Math.LN2));
        return {
            along: spec.rangeResolution_km * (random() - 0.5),
            across: plot.range * half * (2 * random() - 1),
        };
    }

    public Record(radar: IRadarState, origin: Vec2, plots: readonly IRadarPlot[], time: number, random: () => number): void
    {
        const stagger = radar.spec.searchPattern === eSearchPattern.Staggered && this._alternate;
        for (const plot of plots)
        {
            const range = stagger && plot.fold ? (plot.range + radar.range_km / 2) % radar.range_km : plot.range;
            radar.afterglow.push({ pos: RadarVideo.Paint(radar.spec, origin, plot, random, range), time });
        }
        // Staggering follows the antenna even when a weak reflector skips a turn.
        if (radar.sweep && radar.sweep.from + radar.sweep.swept >= Math.PI) this._alternate = !this._alternate;
    }

    public static Age(radar: IRadarState, time: number): void
    {
        // Plots arrive in time order: drop the expired head instead of rebuilding the list.
        let expired = 0;
        while (expired < radar.afterglow.length && time - radar.afterglow[expired].time > SensorTuning.radar.afterglow_s) expired++;
        if (expired > 0) radar.afterglow.splice(0, expired);
    }
}
