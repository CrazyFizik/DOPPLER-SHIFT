import { eStreamPurpose } from '../../enums';
import { SubSystem, type UnitSpec } from '../../ship/subsystem';
import type { Vec2 } from '../../vec';
import { falseDensity, inArc, MIN_RADAR_RANGE_KM, rawReturns, recordAfterglow, searchCell, searchFalseLaws, stepRadar, type RadarSweep } from '../radar';
import { GhostSource, type FalseLaw } from '../GhostSource';
import { SearchImages } from '../SearchImages';
import { eObservationChannel, eRadarProcessing } from '../enums';
import type { RadarBlueprint } from '../radarBlueprints';
import type { Look, LookLog } from '../Look';
import type { ISensor } from './ISensor';
import type { SenseContext } from './SenseContext';

/**
 * The installed search radar: one instance of the blueprint's radar set, with
 * the sweep's state: on, RANGE, channel, MTI, where the frame's dwells are, and its own display.
 */
export class SearchRadar extends SubSystem<UnitSpec & { set: RadarBlueprint }> implements ISensor
{
    private _set: RadarBlueprint;
    private _range_km: number;
    private _on = false;
    private _channel = 0;
    private _mti = false;
    private _phase = 0;
    private _display = false;
    private readonly _afterglow: { pos: Vec2; time: number }[] = [];
    private _sweep: RadarSweep | null = null;
    private readonly _ghosts = new GhostSource(eObservationChannel.Search, 1);
    private readonly _images = new SearchImages();
    private _firstEcho = 0;
    private _endEcho = 0;
    /** This pass's false-plot laws: the ghosts are drawn from them, and the display's false returns too. */
    private _laws: readonly FalseLaw[] = [];

    /** The search radar's ghosts, which the contact picture follows as sources of their own. */
    public get Ghosts(): GhostSource
    {
        return this._ghosts;
    }

    public constructor(spec: Readonly<UnitSpec & { set: RadarBlueprint }>)
    {
        super(spec);
        this._set = spec.set;
        this._range_km = spec.set.maxRange_km;
    }

    /** The set's blueprint, with the fitted fire-control set. */
    public get Set(): RadarBlueprint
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
    public get Sweep(): RadarSweep | null
    {
        return this._sweep;
    }

    public set Sweep(value: RadarSweep | null)
    {
        this._sweep = value;
    }

    public SetOn(on: boolean): void
    {
        if (!on && this._on) this._images.Clear();
        this._on = on;
    }

    /** RANGE: clamp the instrumented range to what the set can do. */
    public SetRange(km: number): void
    {
        this._range_km = Math.min(this._set.maxRange_km, Math.max(MIN_RADAR_RANGE_KM, km));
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
    public Refit(set: RadarBlueprint): void
    {
        if (set !== this._set) this._images.Clear();
        this._set = set;
        this.SetRange(this._range_km);
    }

    /** This tick's search looks: the frame's echoes, false alarms, clutter, interference and strobes. */
    public Observe(context: SenseContext, _time: number, dt: number, log: LookLog): void
    {
        const radar = context.Ship.sensors.radar;
        log.Configure(eObservationChannel.Search, searchCell(radar),
            (plot) => 'pos' in plot ? falseDensity(radar, context.Own, context.Others, context.Environment, plot.pos) : 0);
        this._firstEcho = log.Looks.length;
        const ghostRandom = context.Random(eStreamPurpose.Ghost);
        stepRadar(radar, context.Own, context.Others, context.Environment, context.SearchEffectiveness, dt,
            context.Random(eStreamPurpose.Radar), log, ghostRandom);
        const sweep = radar.sweep;
        this._endEcho = log.Looks.length;
        if (!sweep)
        {
            this._images.Clear();
            this._laws = [];
            this._ghosts.Clear();
            return;
        }
        // Ghosts are drawn from the false-plot laws; the false plots themselves stay off the picture.
        const laws = searchFalseLaws(radar, context.Own, context.Others, context.Environment, dt, ghostRandom);
        this._laws = laws;
        this._ghosts.Sample(log, context.Own, laws, (bearing) => inArc(bearing, sweep.from, sweep.swept), ghostRandom, sweep);
    }

    /** Complete the same pass after the other receivers report. No additional draws. */
    public ResolveImages(context: SenseContext, log: LookLog): void
    {
        if (!this._sweep) return;
        this._images.Resolve(log, this._firstEcho, this._endEcho, context.Own.pos, this._sweep, this._set.searchPattern,
            context.Environment.activity?.Cloud?.id);
        this._ghosts.KeyEchoes(log, this._firstEcho, this._endEcho, context.Own);
    }

    /**
     * Put this pass's raw returns on the radar's own display (`rawReturns`): the search looks in
     * `looks` around their contacts' estimates, and the false returns of this pass's laws. Only a
     * watched display draws them, from its own stream.
     */
    public RecordReturns(context: SenseContext, looks: readonly Look[], time: number, estimateOf: (look: Look) => Vec2 | null): void
    {
        const radar = context.Ship.sensors.radar;
        if (!radar.display) return;
        recordAfterglow(radar, rawReturns(radar.spec, looks, estimateOf, this._laws, context.Random(eStreamPurpose.Display)), time);
    }

    public override copy(): SearchRadar
    {
        return this.copyStateTo(new SearchRadar(this.spec));
    }
}
