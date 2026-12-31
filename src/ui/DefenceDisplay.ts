import type { ShipView } from '../sim/ship/view';
import { trackCall } from '../game/reports';
import { clockText } from './clockText';

/** The PDS box, one parameter to a line. It cannot tell whether the rounds hit anything. */
interface IDefenceReading
{
    readonly State: string;
    readonly Mounts: string;
    /** Seconds of fire in the feeds and in the magazine. */
    readonly Loaded: string;
    readonly Reserve: string;
    /** The defence cannot fire until something is repaired or restocked. */
    readonly Out: boolean;
    /** The last engagement, for the tip. */
    readonly Title: string;
}

export class DefenceDisplay
{
    private static Seconds(value: number): string
    {
        return String(Number(value.toFixed(2)));
    }

    /** `firing`: the bridge still holds the sight of a burst (DefenceLamp). */
    public static Read(view: Pick<ShipView, 'weapons' | 'shipStatus' | 'cmsAvailable'>, firing = view.weapons.pds.firing): IDefenceReading
    {
        const pds = view.weapons.pds;
        const last = pds.engagement;
        let out: string | null = null;
        if (view.shipStatus.destroyed || pds.effectiveness <= 0) out = 'OFFLINE';
        else if (!view.cmsAvailable) out = 'BLIND';
        else if (pds.loaded_s + pds.reserve_s <= 0) out = 'EMPTY';
        const state = firing && out !== 'OFFLINE' ? 'FIRING' : out ?? (pds.ready === 0 ? 'RELOADING' : 'READY');

        const details = ['Automatic point defence. Mounts ready / installed, then seconds of fire loaded and in reserve.'];
        if (!view.cmsAvailable) details.push('CMS unavailable. Fire inhibited.');
        if (last)
        {
            const plot = last.Nearest;
            const reference = plot.number === null ? 'PRELIMINARY' : trackCall(plot.number);
            details.push(clockText(last.Last) + ' / INBOUND / ' + reference + ' / ' + Math.round(plot.range) + ' km / ' + plot.closure);
            details.push(DefenceDisplay.Seconds(last.Paid_s) + ' s of fire across mounts.');
        }
        if (pds.reloading) details.push('Reloading ' + pds.reloading + ' of ' + pds.mounts + ' mounts.');
        return {
            State: state, Mounts: pds.ready + ' / ' + pds.mounts,
            Loaded: Math.ceil(pds.loaded_s) + ' S', Reserve: Math.ceil(pds.reserve_s) + ' S',
            Out: out !== null, Title: details.join('\n'),
        };
    }
}
