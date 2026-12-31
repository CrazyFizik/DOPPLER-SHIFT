import { KESTREL_BLUEPRINT } from '../../sim/blueprints';
import type { ShipView } from '../../sim/ship/view';
import { Dom } from '../Dom';
import { Key } from '../Key';
import { EmitterReadout } from '../models/EmitterReadout';
import type { IPanel } from './IPanel';
import { PanelBox } from './PanelBox';

/** EW/ECM: at the left our radars and the transponder, at the right the countermeasures. */
export class EmitterPanel implements IPanel<ShipView>
{
    public readonly Box: HTMLElement;
    private readonly _radar: Key;
    private readonly _mti: Key;
    private readonly _transponder: Key;
    private readonly _jammer: Key;
    private readonly _chaff: Key;
    private readonly _drfm: Key;

    public constructor()
    {
        const { drfmActive_s: active, drfmReload_s: reload } = KESTREL_BLUEPRINT.ew;
        this.Box = PanelBox.Create('sensors', 'EW/ECM').Box;
        this._radar = Key.Create({ Id: 'hud-radar-button', Shortcut: 'r', Label: 'RADAR', State: true,
            Tip: 'Toggle both radars. NSR ON means only the search radar is on. Fire control locks the selected ranged track. Transmitting reveals you to listening ships.' });
        this._mti = Key.Create({ Id: 'hud-mti', Shortcut: 'n', Label: 'MTI', State: true, Tip: 'Toggle moving-target filtering of clutter' });
        this._transponder = Key.Create({ Id: 'hud-xpdr-button', Shortcut: 'x', Label: 'XPDR', State: true, Tip: 'Toggle your transponder reply to IFF interrogations' });
        this._jammer = Key.Create({ Id: 'hud-jam-button', Shortcut: 'j', Label: 'JAM', State: true, Tip: 'Toggle noise jamming' });
        this._chaff = Key.Create({ Id: 'hud-chaff-button', Shortcut: 'z', Label: 'CHAFF', State: true, Tip: 'Release a pack of paired radar and infrared decoys from both sides' });
        this._drfm = Key.Create({ Id: 'hud-drfm-button', Shortcut: 'g', Label: 'DRFM', State: true, Tip: `Transmit false radar contacts for ${active} s. Reload takes ${reload} s.` });
        const keys = Dom.Make('div', 'deck-keys ew-keys');
        keys.append(...[this._radar, this._jammer, this._mti, this._chaff, this._transponder, this._drfm].map(key => key.Button));
        this.Box.append(keys);
    }

    public Update(view: ShipView): void
    {
        this._radar.Show(EmitterReadout.Radar(view));
        this._mti.Show(EmitterReadout.MovingTargets(view));
        this._transponder.Show(EmitterReadout.Transponder(view));
        this._jammer.Show(EmitterReadout.Jammer(view));
        this._chaff.Show(EmitterReadout.Chaff(view));
        this._drfm.Show(EmitterReadout.FalseTargets(view));
    }
}
