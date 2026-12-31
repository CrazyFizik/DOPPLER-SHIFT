import { RadarControls } from '../../sim/sensors/units/RadarControls';
import type { ShipView } from '../../sim/ship/view';
import { ContactReadout } from '../ContactReadout';
import { eKeyLamp } from '../enums';
import type { IKeyState } from '../Key';

/** The keys of EW/ECM: our radars, our emitters and the countermeasures. */
export class EmitterReadout
{
    private constructor() {}

    /** One key drives both radars: green on, dark off, red broken. What they hold stands on the card of the target. */
    public static Radar(view: ShipView): IKeyState
    {
        const radar = view.radar;
        const fails = !radar.available && !radar.fireControlAvailable;
        const on = radar.on || radar.fireControlOn;
        return { Enabled: !view.shipStatus.destroyed && (!fails || on), Lit: on, Lamp: !view.cmsAvailable || fails ? eKeyLamp.Fail : null,
            State: fails ? 'OFFLINE' : on ? 'ON' : 'OFF' };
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

    private static SearchKey(view: ShipView): Pick<IKeyState, 'Enabled' | 'Lit' | 'Lamp'>
    {
        const out = !view.radar.available;
        return { Enabled: !view.shipStatus.destroyed && !out, Lit: null, Lamp: out ? eKeyLamp.Fail : null };
    }
}
