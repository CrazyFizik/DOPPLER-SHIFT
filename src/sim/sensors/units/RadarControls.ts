import type { Vec2 } from '../../vec';
import { type IRadarBlueprint, RadarBlueprints } from '../catalog/RadarBlueprints';
import { FireControlRadar } from './FireControlRadar';
import { SearchRadar } from './SearchRadar';
import { Waveform } from '../Waveform';

export interface IRadarState
{
    /** The installed set's blueprint. */
    spec: IRadarBlueprint;
    /** The range scale of the search display, km. The frame scales with it. */
    range_km: number;
    /** Search sweep enabled. */
    on: boolean;
    /** The independent fire-control set is armed; it transmits only while holding a track. */
    fireControlOn: boolean;
    /** Channel 0–3 (A–D). */
    channel: number;
    /** Both receivers use one MTI switch to reject radial drift against the local background. */
    mti: boolean;
    /** Where the frame's dwell sequence is, radians: directions are served in bearing order. */
    phase: number;
    /** Public number of the track being held. A newly acquired contact needs a new lock. */
    lock: number | null;
    lockPhase: number;
    /**
     * The object the LOCK's beam lies on this tick (see `FireControlBeam.IlluminatedObject`), null with no LOCK or
     * nothing in the beam. It is physics, not knowledge: the object that hears the LOCK and answers it.
     */
    illuminated: number | null;
    /**
     * Someone watches this radar's own display (the player's ship): only then does it keep its raw
     * plots. No crew acts on the afterglow; an unwatched one would only fill memory.
     */
    display: boolean;
    /** The radar's own display: its raw plots within the afterglow, true and false alike, oldest first. */
    afterglow: { pos: Vec2; time: number }[];
    /** The arc the search swept on its last tick, null while it is off: the tracker's missed looks. */
    sweep?: IRadarSweep | null;
}

/** The arc a search frame swept on one tick, with the geometry the tracker needs for its missed looks. */
export interface IRadarSweep
{
    from: number;
    swept: number;
    blind_km: number;
    range_km: number;
    frame_s: number;
    beam: number;
}

/**
 * Where the LOCK dwell looks: the held track's estimate, its uncertainty, km, and the part of that
 * along the line of sight, and its RV and that RV's one-sigma error, km/s, when the track has one: the
 * velocity gate is centred on it.
 */
export interface ILockAim
{
    pos: Vec2;
    uncertainty: number;
    along?: number;
    /** The part across it, where the two are not at right angles to each other: a last known place is a circle. */
    across?: number;
    radial?: number;
    radialSigma?: number;
}

/** One view over the ship's refittable radar units. Each unit owns its own clock. */
export class RadarControls implements IRadarState
{
    private readonly _avionics: { readonly radar: SearchRadar; readonly fireControl: FireControlRadar };

    public constructor(avionics: { readonly radar: SearchRadar; readonly fireControl: FireControlRadar })
    {
        this._avionics = avionics;
    }

    /* eslint-disable @typescript-eslint/naming-convention -- Match the radar data fields shared with ship and display consumers. */
    public get spec(): IRadarBlueprint
    {
        return this._avionics.radar.Set;
    }

    public set spec(value: IRadarBlueprint)
    {
        this._avionics.radar.Refit(value);
    }

    public get range_km(): number
    {
        return this._avionics.radar.Range_km;
    }

    public set range_km(value: number)
    {
        this._avionics.radar.SetRange(value);
    }

    public get on(): boolean
    {
        return this._avionics.radar.On;
    }

    public set on(value: boolean)
    {
        this._avionics.radar.SetOn(value);
    }

    public get channel(): number
    {
        return this._avionics.radar.Channel;
    }

    public set channel(value: number)
    {
        this._avionics.radar.SetChannel(value);
    }

    public get mti(): boolean
    {
        return this._avionics.radar.Mti;
    }

    public set mti(value: boolean)
    {
        this._avionics.radar.SetMti(value);
    }

    public get phase(): number
    {
        return this._avionics.radar.Phase;
    }

    public set phase(value: number)
    {
        this._avionics.radar.Phase = value;
    }

    public get display(): boolean
    {
        return this._avionics.radar.Display;
    }

    public set display(value: boolean)
    {
        this._avionics.radar.SetDisplay(value);
    }

    public get afterglow(): { pos: Vec2; time: number }[]
    {
        return this._avionics.radar.Afterglow;
    }

    public get sweep(): IRadarSweep | null
    {
        return this._avionics.radar.Sweep;
    }

    public set sweep(value: IRadarSweep | null | undefined)
    {
        this._avionics.radar.Sweep = value ?? null;
    }

    public get fireControlOn(): boolean
    {
        return this._avionics.fireControl.Armed;
    }

    public set fireControlOn(value: boolean)
    {
        this._avionics.fireControl.Arm(value);
    }

    public get lock(): number | null
    {
        return this._avionics.fireControl.LockedTrack;
    }

    public set lock(value: number | null)
    {
        this._avionics.fireControl.Lock(value);
    }

    public get lockPhase(): number
    {
        return this._avionics.fireControl.LockPhase;
    }

    public set lockPhase(value: number)
    {
        this._avionics.fireControl.LockPhase = value;
    }

    public get illuminated(): number | null
    {
        return this._avionics.fireControl.Illuminated;
    }

    public set illuminated(value: number | null)
    {
        this._avionics.fireControl.Illuminated = value;
    }
    /* eslint-enable @typescript-eslint/naming-convention */

    public static Create(channel = 0, spec: IRadarBlueprint = RadarBlueprints.Fit(RadarBlueprints.Search.nsr400L, RadarBlueprints.FireControl.fcr200Ku), display = false): IRadarState
    {
        return { spec, range_km: spec.maxRange_km, on: false, fireControlOn: false, channel, mti: false, phase: 0, lock: null, lockPhase: 0, illuminated: null, display, afterglow: [] };
    }

    /** The shortest instrumented range RANGE can set, km. */
    public static readonly MinimumRange_km = 500;

    /** RANGE: clamp the instrumented range to what the set can do. */
    public static SetRange(radar: IRadarState, km: number): void
    {
        radar.range_km = Math.min(radar.spec.maxRange_km, Math.max(RadarControls.MinimumRange_km, km));
    }

    /** Search frame now, s: beam positions × pulses in a beam × 2R/c at the instrumented range R. */
    public static Frame_s(radar: IRadarState): number
    {
        return Waveform.SearchFrame_s(radar.spec.beamWidth_deg, radar.spec.pulsesPerBeam, radar.range_km);
    }

    /** LOCK dwell interval, s: the set's fire-control revisit. */
    public static LockInterval_s(radar: IRadarState): number
    {
        return radar.spec.fireControl.lockInterval_s;
    }

    public static SetLock(radar: IRadarState, number: number | null): void
    {
        if (radar.lock === number) return;
        radar.lock = number;
        radar.lockPhase = 0;
    }

    public static readonly ChannelNames = ['A', 'B', 'C', 'D'] as const;
}
