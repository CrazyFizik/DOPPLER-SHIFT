import { eBearingSensor, eObservationChannel, eRangeSensor, eTrackSource } from './enums';
import type { MeasuredParams } from './emission';
import type { BearingPlot } from './observation';
import type { RadarPlot } from './radar';

/**
 * Sample interval and the cell in which two sources read as one. Infinity marks a dimension
 * the sensor does not measure.
 */
export interface SensorCell
{
    /** How often it looks at a source, s (its frame, dwell interval or sample period): when its next look is due. */
    readonly Revisit_s: number;
    readonly Range_km: number;
    readonly Bearing_rad: number;
    readonly Radial_kms: number;
}

/** A sensor's false-plot density where a plot read: per km² for a ranged plot, per radian for a bearing. */
export type FalseDensityLaw = (plot: RadarPlot | BearingPlot) => number;

/** A live receiver can notify a held channel directly, without constructing a failed Look. */
export type MissReceiver = (channel: eObservationChannel, source: number, time: number, snr: number, revisit: number) => void;

/** A sensor whose looks have no cell set: every pass, and no resolution limit. */
const UnsetCell: SensorCell = Object.freeze({ Revisit_s: 0, Range_km: Infinity, Bearing_rad: 0, Radial_kms: Infinity });

/**
 * One sensor's observation on one tick. A miss records a checked source, unlike a skipped pass.
 * The picture keeps the source ID private. Unassigned noise and clutter have no source ID.
 */
export interface Look
{
    /** Append position within this observer's pass. Multiple observations can share a time and source. */
    readonly CaptureIndex: number;
    readonly Sensor: eTrackSource;
    /** Which receiver made this check, including misses without a plot. */
    readonly Channel: eObservationChannel;
    readonly Source: number | null;
    readonly Time: number;
    /** The mean SNR the roll was made at (a detected look's measured excess is in its plot). */
    readonly Snr: number;
    /** This source's contribution when Snr includes the whole unresolved patch. */
    readonly MemberSnr?: number;
    readonly Detected: boolean;
    /** The sensor's revisit and resolution cell. */
    readonly Cell: SensorCell;
    /**
     * False plots per unit of the measurement on this look where it read: per km² for
     * a ranged look, per radian for a bearing. 0 where the sensor gives none: its detector's Pfa
     * over its cell then stands for it. 0 on a missed look.
     */
    readonly Density: number;
    /**
     * The picture still needs each contribution to a shared plot and each ghost update.
     * The raw display skips duplicate contributions but retains independent images.
     */
    readonly Absorbed: boolean;
    /** Measured on a detected look; the line of sight on a missed one. Radians. */
    readonly Bearing: number;
    /** Measured range, km; null for bearing-only sensors and missed looks. */
    readonly Range_km: number | null;
    /** Measured radial speed, km/s, positive opening; null where none is measured. */
    readonly Radial: number | null;
    /** The received intensity (IR) or amplitude (radar) as measured; null on a missed look. */
    readonly Power: number | null;
    /** ESM: the emitter's parameters as this intercept measured them; null otherwise. */
    readonly Emitter: MeasuredParams | null;
    /** The underlying measurement, null on a miss. */
    Plot: RadarPlot | BearingPlot | null;
}

/**
 * The looks one CMS pass collects, in the order the sensors rolled them. A sensor step writes into
 * it when given one; without one it writes nothing, so standalone callers pay nothing.
 */
export class LookLog
{
    /** Bridge labels are a projection of the receiver that wrote the look. */
    public static readonly Sources: Readonly<Record<eObservationChannel, eTrackSource>> = {
        [eObservationChannel.Search]: eTrackSource.Radar,
        [eObservationChannel.FireControl]: eTrackSource.Radar,
        [eObservationChannel.Passive]: eTrackSource.Passive,
        [eObservationChannel.Esm]: eTrackSource.Esm,
        [eObservationChannel.Infrared]: eTrackSource.Infrared,
    };

    public readonly Looks: Look[] = [];
    private readonly _cells = new Map<eObservationChannel, SensorCell>();
    private readonly _densities = new Map<eObservationChannel, FalseDensityLaw>();

    public constructor(public readonly Time: number, private readonly _miss?: MissReceiver)
    {
    }

    /** Keep seeded draws and first-contact numbering in capture order even after replay or transport. */
    public static InCaptureOrder(looks: readonly Look[]): readonly Look[]
    {
        for (let i = 1; i < looks.length; i++)
        {
            if (looks[i].CaptureIndex < looks[i - 1].CaptureIndex)
                return [...looks].sort((a, b) => a.CaptureIndex - b.CaptureIndex);
        }
        return looks;
    }

    /**
     * A sensor about to roll its looks says how it looks: every look it writes carries its cell, and
     * each detected one the false-plot density its law gives where it read.
     */
    public Configure(channel: eObservationChannel, cell: SensorCell, density?: FalseDensityLaw): void
    {
        this._cells.set(channel, cell);
        if (density === undefined) this._densities.delete(channel);
        else this._densities.set(channel, density);
    }

    /** A plot already identifies its receiver. Only configuration and misses need a channel argument. */
    private static ChannelOf(plot: RadarPlot | BearingPlot): eObservationChannel
    {
        switch (plot.kind)
        {
            case eRangeSensor.Radar: return plot.lock ? eObservationChannel.FireControl : eObservationChannel.Search;
            case eRangeSensor.Passive: return eObservationChannel.Passive;
            case eBearingSensor.Esm: return eObservationChannel.Esm;
            case eBearingSensor.Ir: return eObservationChannel.Infrared;
        }
    }

    public Hit(plot: RadarPlot): void
    {
        const channel = LookLog.ChannelOf(plot);
        this.Looks.push({
            CaptureIndex: this.Looks.length,
            Sensor: LookLog.Sources[channel], Channel: channel, Source: plot.objectId, Time: this.Time, Snr: plot.snr, Detected: true, Cell: this.CellOf(channel),
            // A false plot has no source to score: its density is never read.
            Density: plot.objectId === null ? 0 : this.DensityOf(channel, plot),
            Absorbed: false, Bearing: plot.bearing, Range_km: plot.range, Radial: plot.radial ?? null, Power: plot.amplitude, Emitter: null, Plot: plot,
        });
    }

    /** Replace a pending search observation in place, preserving its original capture order. */
    public Image(index: number, plot: RadarPlot): void
    {
        const look = this.Looks[index];
        this.Looks[index] = { ...look, Source: null, Range_km: plot.range, Plot: plot, Absorbed: true,
            Density: plot.ghost ? this.DensityOf(look.Channel, plot) : 0 };
    }

    /** A bearing look; `snr` is the mean SNR the roll was made at, not the measured excess. */
    public HitBearing(plot: BearingPlot, snr: number, memberSnr = snr): void
    {
        const channel = LookLog.ChannelOf(plot);
        this.Looks.push({
            CaptureIndex: this.Looks.length,
            Sensor: LookLog.Sources[channel], Channel: channel, Source: plot.objectId, Time: this.Time, Snr: snr, Detected: true, Cell: this.CellOf(channel), Density: this.DensityOf(channel, plot),
            Absorbed: false, MemberSnr: memberSnr, Bearing: plot.bearing, Range_km: null, Radial: channel === eObservationChannel.Esm ? plot.radial : null,
            Power: plot.intensity ?? null, Emitter: plot.params ?? null, Plot: plot,
        });
    }

    public Miss(channel: eObservationChannel, source: number | null, snr: number, bearing: number): void
    {
        if (this._miss)
        {
            if (source !== null) this._miss(channel, source, this.Time, snr, this.CellOf(channel).Revisit_s);
            return;
        }
        this.Looks.push({
            CaptureIndex: this.Looks.length,
            Sensor: LookLog.Sources[channel], Channel: channel, Source: source, Time: this.Time, Snr: snr, Detected: false, Cell: this.CellOf(channel), Density: 0, Absorbed: false,
            Bearing: bearing, Range_km: null, Radial: null, Power: null, Emitter: null, Plot: null,
        });
    }

    /**
     * A ghost update or false alarm for the contact picture. The ghost source supplies its key
     * when a later pass should be able to refer to the same observation.
     */
    public Follow(plot: RadarPlot | BearingPlot, source: number | null, snr: number): void
    {
        const channel = LookLog.ChannelOf(plot);
        this.Looks.push({
            CaptureIndex: this.Looks.length,
            Sensor: LookLog.Sources[channel], Channel: channel, Source: source, Time: this.Time, Snr: snr, Detected: true, Cell: this.CellOf(channel), Density: this.DensityOf(channel, plot),
            Absorbed: true, Bearing: plot.bearing, Range_km: 'range' in plot ? plot.range : null, Radial: plot.radial ?? null,
            Power: 'amplitude' in plot ? plot.amplitude : plot.intensity ?? null, Emitter: 'params' in plot ? plot.params ?? null : null, Plot: plot,
        });
    }

    /** A source merged into `plot` (a brighter source's), detected with it; `snr` is its own mean SNR. */
    public Absorbed(plot: RadarPlot | BearingPlot, source: number, snr: number): void
    {
        const channel = LookLog.ChannelOf(plot);
        this.Looks.push({
            CaptureIndex: this.Looks.length,
            Sensor: LookLog.Sources[channel], Channel: channel, Source: source, Time: this.Time, Snr: snr, Detected: true, Cell: this.CellOf(channel), Density: this.DensityOf(channel, plot),
            Absorbed: true, Bearing: plot.bearing, Range_km: 'range' in plot ? plot.range : null, Radial: plot.radial ?? null, Power: null, Emitter: null,
            Plot: plot,
        });
    }

    private CellOf(channel: eObservationChannel): SensorCell
    {
        return this._cells.get(channel) ?? UnsetCell;
    }

    private DensityOf(channel: eObservationChannel, plot: RadarPlot | BearingPlot): number
    {
        const law = this._densities.get(channel);
        return law === undefined ? 0 : law(plot);
    }
}
