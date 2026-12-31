import { RadarEquation } from '../radar/RadarEquation';
import { Waveform } from '../Waveform';
import { Detection } from '../signals/Detection';
import { eStreamPurpose } from '../../enums';
import { SubSystem, type UnitSpec } from '../../ship/subsystem';
import { type Vec2, wrapAngle } from '../../vec';
import type { IRadarPlot } from '../radar/RadarEcho';
import { SearchSweep } from '../radar/SearchSweep';
import { RadarControls, type IRadarSweep, type IRadarState } from './RadarControls';
import { RadarVideo } from '../radar/RadarVideo';
import { GhostSource } from '../GhostSource';
import { SearchImages } from '../SearchImages';
import { eObservationChannel, eRadarProcessing } from '../enums';
import type { IRadarBlueprint } from '../catalog/RadarBlueprints';
import type { ObservationBuffer } from '../ObservationBuffer';
import type { ISensor } from './ISensor';
import type { ISenseContext } from './ISenseContext';
import type { Environment } from '../../environment';
import { RadiansPerDegree, type ISignature } from '../signals/Signature';

/**
 * The installed search radar: one instance of the blueprint's radar set, with
 * the sweep's state: on, RANGE, channel, MTI, where the frame's dwells are, and its own display.
 */
export class SearchRadar extends SubSystem<UnitSpec & { set: IRadarBlueprint }> implements ISensor
{
    /** At the search edge the frame takes time proportional to range. SNR therefore falls as 1/R³. */
    public static MedianRange_km(set: IRadarBlueprint, rcs_m2: number): number
    {
        const secondsPerKm = Waveform.SearchFrame_s(set.beamWidth_deg, set.pulsesPerBeam, 1);
        const snrAtOneKm = RadarEquation.SearchSnrPerM2(set, 1, secondsPerKm) * rcs_m2;
        return Math.min(set.maxRange_km, Math.cbrt(snrAtOneKm / Detection.ReferenceSnr));
    }

    private _set: IRadarBlueprint;
    private _range_km: number;
    private _on = false;
    private _channel = 0;
    private _mti = false;
    private _phase = 0;
    private _display = false;
    private readonly _afterglow: { pos: Vec2; time: number }[] = [];
    private _sweep: IRadarSweep | null = null;
    private _background = 0;
    private readonly _ghosts = new GhostSource(eObservationChannel.Search, 1);
    private readonly _images = new SearchImages();
    private _firstEcho = 0;
    private _endEcho = 0;
    private readonly _video = new RadarVideo();

    /** The search radar's ghosts, which the contact picture follows as sources of their own. */
    public get Ghosts(): GhostSource
    {
        return this._ghosts;
    }

    public constructor(spec: Readonly<UnitSpec & { set: IRadarBlueprint }>)
    {
        super(spec);
        this._set = spec.set;
        this._range_km = spec.set.maxRange_km;
    }

    /** The set's blueprint, with the fitted fire-control set. */
    public get Set(): IRadarBlueprint
    {
        return this._set;
    }

    /** The scale of this display, in km. The frame scales with it. */
    public get Range_km(): number
    {
        return this._range_km;
    }

    /** Search sweep enabled. */
    public get On(): boolean
    {
        return this._on;
    }

    /** Channel 0–3 (A–D). */
    public get Channel(): number
    {
        return this._channel;
    }

    public get SupportsMti(): boolean
    {
        return this._set.processing === eRadarProcessing.Doppler;
    }

    /** Moving-target filtering is independent of the transmitter switch. */
    public get Mti(): boolean
    {
        return this._mti && this.SupportsMti;
    }

    /** Where the frame's dwell sequence is, radians: directions are served in bearing order. */
    public get Phase(): number
    {
        return this._phase;
    }

    public set Phase(value: number)
    {
        this._phase = value;
    }

    /** Someone watches this radar's own display: only then does it keep its raw plots. */
    public get Display(): boolean
    {
        return this._display;
    }

    /** The radar's own display: its raw plots within the afterglow, true and false alike, oldest first. */
    public get Afterglow(): { pos: Vec2; time: number }[]
    {
        return this._afterglow;
    }

    /** The arc the search swept on its last tick, null while it is off: the tracker's missed looks. */
    public get Sweep(): IRadarSweep | null
    {
        return this._sweep;
    }

    public set Sweep(value: IRadarSweep | null)
    {
        this._sweep = value;
    }

    /** Foreign noise all round over our own, as this receiver measures it for its threshold. 0 while it is off. */
    public get Background(): number
    {
        return this._background;
    }

    public Forget(): void
    {
        this._background = 0;
        this._afterglow.length = 0;
        this._images.Clear();
        this._sweep = null;
        this._firstEcho = this._endEcho = 0;
    }

    public SetOn(on: boolean): void
    {
        if (!on && this._on) this._images.Clear();
        this._on = on;
    }

    /** RANGE: clamp the instrumented range to what the set can do. */
    public SetRange(km: number): void
    {
        this._range_km = Math.min(this._set.maxRange_km, Math.max(RadarControls.MinimumRange_km, km));
    }

    public SetChannel(channel: number): void
    {
        this._channel = channel;
    }

    public SetMti(on: boolean): void
    {
        this._mti = on;
    }

    public SetDisplay(on: boolean): void
    {
        this._display = on;
    }

    /** Fit another set in place of this one, as a test or a refit does. */
    public Refit(set: IRadarBlueprint): void
    {
        if (set !== this._set) this._images.Clear();
        this._set = set;
        this.SetRange(this._range_km);
    }

    /** This tick's search looks. A short scale sweeps the sky more than once a tick: one look then stands for all. */
    public Observe(context: ISenseContext, time: number, dt: number, log: ObservationBuffer): void
    {
        const radar = context.Radar;
        log.Configure(eObservationChannel.Search, SearchSweep.Cell(radar));
        this._firstEcho = log.Looks.length;
        SearchRadar.Scan(radar, context.Own, context.Others, context.Environment, context.SearchEffectiveness, dt,
            context.Random(eStreamPurpose.Radar), log, context.Random(eStreamPurpose.Ghost));
        this._background = radar.sweep ? SearchSweep.Background(radar, context.Own, context.Others, context.Bodies) : 0;
        this.RecordReturns(context, time, dt);
        this._endEcho = log.Looks.length;
        if (!radar.sweep) this._images.Clear();
    }

    /** Complete the same pass after the other receivers report. No additional draws. */
    public ResolveImages(context: ISenseContext, log: ObservationBuffer): void
    {
        if (!this._sweep) return;
        this._images.Resolve(log, this._firstEcho, this._endEcho, context.Own.pos, this._sweep, this._set.searchPattern,
            context.Environment.activity?.Cloud?.id);
        this._ghosts.KeyEchoes(log, this._firstEcho, this._endEcho, context.Own);
    }

    /** A separate receiver draw uses the same physical sweep, without consulting the contact picture. */
    public RecordReturns(context: ISenseContext, time: number, dt: number): void
    {
        const radar = context.Radar;
        if (!radar.display) return;
        RadarVideo.Age(radar, time);
        if (!radar.sweep) return;
        const random = context.Random(eStreamPurpose.Display);
        const plots = SearchSweep.Raw(radar, radar.sweep, context.Own, context.Others, context.Environment,
            context.SearchEffectiveness, dt, random);
        this._video.Record(radar, context.Own.pos, plots, time, random);
    }

    public override copy(): SearchRadar
    {
        return this.copyStateTo(new SearchRadar(this.spec));
    }

    public CopyFrom(other: SearchRadar): void
    {
        this._set = other._set;
        this._range_km = other._range_km;
        this._on = other._on;
        this._channel = other._channel;
        this._mti = other._mti;
        this._phase = other._phase;
        this._background = other._background;
        this._display = other._display;
        this._sweep = structuredClone(other._sweep);
        this._afterglow.splice(0, this._afterglow.length, ...structuredClone(other._afterglow));
        this._images.CopyFrom(other._images);
        this._ghosts.CopyFrom(other._ghosts);
        this._video.CopyFrom(other._video);
        this._firstEcho = this._endEcho = 0;
    }

    /** The transmitter keeps its scan schedule even if there is no processing path. */
    public static Advance(radar: IRadarState, dt: number): IRadarSweep
    {
        const frame = RadarControls.Frame_s(radar);
        const swept = 2 * Math.PI * dt / frame;
        const from = radar.phase;
        radar.phase = wrapAngle(from + swept);
        return { from, swept, blind_km: Math.min(radar.spec.minRange_km, radar.range_km),
            range_km: radar.range_km, frame_s: frame, beam: radar.spec.beamWidth_deg * RadiansPerDegree };
    }

    /** Search only. The FCR owns a separate dwell clock. */
    public static Scan(radar: IRadarState, own: ISignature, others: readonly ISignature[], environment: Environment,
        effectiveness: number, dt: number, random: () => number, log?: ObservationBuffer, ghostRandom?: () => number): IRadarPlot[]
    {
        if (!radar.on || effectiveness <= 0 || dt <= 0)
        {
            radar.sweep = null;
            return [];
        }
        radar.sweep = SearchRadar.Advance(radar, dt);
        return SearchSweep.Receive(radar, radar.sweep, own, others, environment, effectiveness, random, log, ghostRandom);
    }
}
