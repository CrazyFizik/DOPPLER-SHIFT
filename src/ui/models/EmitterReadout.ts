import { eFireControlMode } from '../../sim/sensors/enums';
import { RadarControls } from '../../sim/sensors/units/RadarControls';
import type { ShipView } from '../../sim/ship/view';
import { ContactReadout } from '../ContactReadout';
import { eKeyLamp } from '../enums';
import type { IKeyState } from '../Key';

/** The keys of EW/ECM: our radars, our emitters and the countermeasures. */
export class EmitterReadout
{
    private constructor() {}

    /**
     * One key drives both radars. It shows the lock when there is one, else what transmits. Amber: only one of the
     * two answers, or fire control has given up on its target.
     */
    public static Radar(view: ShipView): IKeyState
    {
        const radar = view.radar;
        const fails = !radar.available && !radar.fireControlAvailable;
        const mixed = radar.on !== radar.fireControlOn;
        return {
            Enabled: !view.shipStatus.destroyed && (!fails || radar.on || radar.fireControlOn),
            Lit: mixed ? 'mixed' : radar.on,
            Lamp: !view.cmsAvailable || fails ? eKeyLamp.Fail : mixed || EmitterReadout.NoAcquisition(view) ? eKeyLamp.Busy : null,
            State: EmitterReadout.RadarWord(view),
        };
    }

    public static MovingTargets(view: ShipView): IKeyState
    {
        return { ...EmitterReadout.SearchKey(view), Lit: view.radar.mti, State: view.radar.mti ? 'ON' : 'OFF' };
    }

    public static Channel(view: ShipView): IKeyState
    {
        return { ...EmitterReadout.SearchKey(view), State: RadarControls.ChannelNames[view.radar.channel] };
    }

    public static Transponder(view: ShipView): IKeyState
    {
        // It has a battery of its own, so a dead plant does not take the key.
        return { Enabled: !view.shipStatus.destroyed, Lit: view.transponderOn, Lamp: null, State: view.transponderOn ? 'ON' : 'OFF' };
    }

    public static Jammer(view: ShipView): IKeyState
    {
        const out = !view.ew.available;
        return { Enabled: !view.shipStatus.destroyed && !out, Lit: view.ew.jammer, Lamp: out ? eKeyLamp.Fail : null, State: out ? 'OFFLINE' : view.ew.jammer ? 'ON' : 'OFF' };
    }

    public static FalseTargets(view: ShipView): IKeyState
    {
        const { available, drfmActive: active, drfmReadyIn: wait } = view.ew;
        return {
            Enabled: !view.shipStatus.destroyed && available && !active && wait <= 0,
            Lit: available && active,
            Lamp: !available ? eKeyLamp.Fail : !active && wait > 0 ? eKeyLamp.Busy : null,
            State: !available ? 'OFFLINE' : active ? 'ACTIVE' : wait > 0 ? ContactReadout.Duration(Math.ceil(wait)) : 'READY',
        };
    }

    public static Chaff(view: ShipView): IKeyState
    {
        const { available, busy, packs, readyIn_s: wait } = view.cmee;
        return {
            Enabled: !view.shipStatus.destroyed && available && !busy && packs > 0, Lit: null,
            Lamp: !available ? eKeyLamp.Fail : busy ? eKeyLamp.Busy : null,
            State: !available ? 'OFFLINE' : busy ? `${Math.ceil(wait)}s` : `×${packs}`,
        };
    }

    /** The search frame: every direction is looked at once per frame. */
    public static Frame(view: ShipView): string
    {
        if (!view.cmsAvailable) return 'CMS FAIL';
        if (!view.radar.available) return 'OFFLINE';
        const frame = view.radar.frame_s;
        return view.radar.on ? `${frame < 10 ? frame.toFixed(1) : Math.round(frame)} S` : 'OFF';
    }

    private static NoAcquisition(view: ShipView): boolean
    {
        return view.lock !== null && view.radar.fireControlOn && view.radar.acquisitionFailed === true;
    }

    private static SearchKey(view: ShipView): Pick<IKeyState, 'Enabled' | 'Lit' | 'Lamp'>
    {
        const out = !view.radar.available;
        return { Enabled: !view.shipStatus.destroyed && !out, Lit: null, Lamp: out ? eKeyLamp.Fail : null };
    }

    private static RadarWord(view: ShipView): string
    {
        const radar = view.radar;
        const search = !radar.available ? 'OFFLINE' : radar.on ? 'SEARCH' : 'OFF';
        if (!view.cmsAvailable)
        {
            const beam = radar.fireControlMode === eFireControlMode.Fixed;
            if (beam) return radar.on ? 'TX BOTH' : 'TX FCR';
            return radar.on ? 'TX NSR' : radar.fireControlOn ? 'FC STBY' : search;
        }
        if (!radar.available && !radar.fireControlAvailable) return search;
        // The number of the locked track is on the TARGET card.
        if (radar.fireControlOn && view.lock !== null)
        {
            if (EmitterReadout.NoAcquisition(view)) return 'NO ACQ';
            return !radar.fireControlAvailable ? 'OFFLINE' : radar.fireControlMode ?? (radar.illuminating ? 'ILLUM' : 'TRACK');
        }
        if (radar.fireControlOn && !radar.on) return 'FC STBY';
        return radar.on && !radar.fireControlOn ? 'NSR ON' : search;
    }
}
