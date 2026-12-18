import type { Vec2 } from '../../vec';
import type { RadarState, RadarSweep } from '../radar';
import type { RadarBlueprint } from '../radarBlueprints';
import type { FireControlRadar } from './FireControlRadar';
import type { SearchRadar } from './SearchRadar';

/**
 * Migration seam: the `RadarState` record the radar functions and the ship's consumers still read
 * (`ship.sensors.radar`), over the search and fire-control units that own the state. It reads the
 * units from the ship's avionics each time, so a refitted unit is the one it shows. It goes when
 * the radar functions and their consumers move into the units.
 */
export class RadarControls implements RadarState
{
    private readonly _avionics: { readonly radar: SearchRadar; readonly fireControl: FireControlRadar };

    public constructor(avionics: { readonly radar: SearchRadar; readonly fireControl: FireControlRadar })
    {
        this._avionics = avionics;
    }

    /* eslint-disable @typescript-eslint/naming-convention -- RadarState's record fields, until its consumers move. */
    public get spec(): RadarBlueprint
    {
        return this._avionics.radar.Set;
    }

    public set spec(value: RadarBlueprint)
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

    public get sweep(): RadarSweep | null
    {
        return this._avionics.radar.Sweep;
    }

    public set sweep(value: RadarSweep | null | undefined)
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
}
