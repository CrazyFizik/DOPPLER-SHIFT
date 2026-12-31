import { eBearingSensor, eMeasurement, eObservationChannel, eRangeSensor, eTrackSource } from './enums';
import type { IBearingPlot, MissReceiver, IObservation, ISensorCell } from './Observation';
import type { IRadarPlot } from './radar/RadarEcho';

/** A sensor whose looks have no cell set: every pass, and no resolution limit. */
const UnsetCell: ISensorCell = Object.freeze({ Revisit_s: 0, Range_km: Infinity, Bearing_rad: 0, Radial_kms: Infinity });

/**
 * The looks one CMS pass collects, in the order the sensors took them. A sensor step writes into
 * it when given one; without one it writes nothing, so standalone callers pay nothing.
 */
export class ObservationBuffer
{
    /** Bridge labels are a projection of the receiver that wrote the look. */
    public static readonly Sources: Readonly<Record<eObservationChannel, eTrackSource>> = {
        [eObservationChannel.Search]: eTrackSource.Radar,
        [eObservationChannel.FireControl]: eTrackSource.Radar,
        [eObservationChannel.Passive]: eTrackSource.Passive,
        [eObservationChannel.Esm]: eTrackSource.Esm,
        [eObservationChannel.Infrared]: eTrackSource.Infrared,
    };

    private _looks: IObservation[] = [];
    private _time: number;
    private _miss?: MissReceiver;
    private readonly _cells = new Map<eObservationChannel, ISensorCell>();

    public constructor(time = 0, miss?: MissReceiver)
    {
        this._time = time;
        this._miss = miss;
    }

    public get Time(): number { return this._time; }
    public get Looks(): IObservation[] { return this._looks; }

    /** A published array can outlive this pass. Reuse the writer and calibration maps. */
    public Begin(time: number, miss?: MissReceiver): void
    {
        this._time = time;
        this._miss = miss;
        this._cells.clear();
        this._looks = [];
    }

    public static Support(plot: IRadarPlot | IBearingPlot): eMeasurement
    {
        let support = eMeasurement.Bearing;
        if ('range' in plot)
        {
            support |= eMeasurement.Range;
            if (plot.velocityProjection) support |= eMeasurement.Projection;
            else if (plot.radial !== undefined && plot.errRadial !== undefined) support |= eMeasurement.Radial;
        }
        else
        {
            if (plot.params !== undefined || plot.spectral !== undefined) support |= eMeasurement.Spectrum;
            if (plot.kind === eBearingSensor.Esm && !plot.ghost && Number.isFinite(plot.radial)) support |= eMeasurement.Radial;
        }
        return support;
    }

    /** CaptureIndex identifies one reading within the observer's pass, even after retransmission. */
    public static InCaptureOrder(looks: readonly IObservation[], time?: number): readonly IObservation[]
    {
        for (let i = 0; i < looks.length; i++)
        {
            const look = looks[i];
            if ((time === undefined || look.Time === time) && (!i || look.CaptureIndex > looks[i - 1].CaptureIndex)) continue;
            // The receiver writes ordered, unique entries. Only a transported batch needs a copy.
            const ordered = looks.filter(entry => time === undefined || entry.Time === time)
                .sort((a, b) => a.CaptureIndex - b.CaptureIndex);
            if (time === undefined) return ordered;
            return ordered.filter((entry, j) => !j || entry.CaptureIndex !== ordered[j - 1].CaptureIndex);
        }
        return looks;
    }

    /** A sensor about to look says how it looks: every look it writes carries its cell. */
    public Configure(channel: eObservationChannel, cell: ISensorCell): void { this._cells.set(channel, cell); }

    /** A plot already identifies its receiver. Only configuration and misses need a channel argument. */
    private static ChannelOf(plot: IRadarPlot | IBearingPlot): eObservationChannel
    {
        switch (plot.kind)
        {
            case eRangeSensor.Radar: return plot.lock ? eObservationChannel.FireControl : eObservationChannel.Search;
            case eRangeSensor.Passive: return eObservationChannel.Passive;
            case eBearingSensor.Esm: return eObservationChannel.Esm;
            case eBearingSensor.Ir: return eObservationChannel.Infrared;
        }
    }

    public Hit(plot: IRadarPlot, centre?: IObservation['Centre']): void
    {
        this.Write(plot, plot.objectId, plot.snr, false, centre);
    }

    /** A bearing look; `snr` is the mean SNR. */
    public HitBearing(plot: IBearingPlot, snr: number): void
    {
        this.Write(plot, plot.objectId, snr, false);
    }

    /** An intercept too faint to hold its source. Enough of them in a row still tell what is on the air. */
    public Glimpse(plot: IBearingPlot, snr: number): void
    {
        this.Write(plot, plot.objectId, snr, false, undefined, false);
    }

    /** A synthetic return. The ghost source supplies its key when a later pass has to refer to the same image. */
    public Follow(plot: IRadarPlot | IBearingPlot, source: number | null, snr: number): void
    {
        this.Write(plot, source, snr, true);
    }

    /** Replace a pending search observation in place, preserving its original capture order. */
    public Image(index: number, plot: IRadarPlot): void
    {
        const look = this._looks[index];
        this._looks[index] = { ...look, Centre: undefined, Source: null, Range_km: plot.range, Plot: plot, Absorbed: true,
            Support: ObservationBuffer.Support(plot), Bearing: plot.bearing, Radial: plot.radial ?? null, Power: plot.amplitude };
    }

    /** A look too faint to be worth taking, or one that could not have seen the source at all. */
    public Miss(channel: eObservationChannel, source: number | null, snr: number, bearing: number, chance = 0): void
    {
        if (this._miss)
        {
            if (source !== null) this._miss(channel, source, this._time, chance, this.CellOf(channel).Revisit_s);
            return;
        }
        this._looks.push({
            CaptureIndex: this._looks.length, Sensor: ObservationBuffer.Sources[channel], Channel: channel, Source: source, Time: this._time,
            Snr: snr, Detected: false, Chance: chance, Support: eMeasurement.None, Cell: this.CellOf(channel), Absorbed: false,
            Bearing: bearing, Range_km: null, Radial: null, Power: null, Emitter: null, Plot: null,
        });
    }

    private Write(plot: IRadarPlot | IBearingPlot, source: number | null, snr: number, synthetic: boolean, centre?: IObservation['Centre'], worth = true): void
    {
        const channel = ObservationBuffer.ChannelOf(plot), ranged = 'range' in plot;
        this._looks.push({
            CaptureIndex: this._looks.length, Sensor: ObservationBuffer.Sources[channel], Channel: channel, Source: source, Time: this._time,
            Snr: snr, Detected: worth, Chance: plot.chance ?? 1, Support: ObservationBuffer.Support(plot), Cell: this.CellOf(channel), Centre: centre,
            Absorbed: synthetic, Bearing: plot.bearing, Range_km: ranged ? plot.range : null,
            Radial: ranged || channel === eObservationChannel.Esm ? plot.radial ?? null : null,
            Power: ranged ? plot.amplitude : plot.intensity ?? null, Emitter: ranged ? null : plot.params ?? null, Plot: plot,
        });
    }

    private CellOf(channel: eObservationChannel): ISensorCell
    {
        return this._cells.get(channel) ?? UnsetCell;
    }
}
