import { receiverLamps } from '../../game/bridgeWarnings';
import { SensorTuning } from '../../sim/sensors/SensorTuning';
import type { ShipView } from '../../sim/ship/view';
import { DefenceDisplay } from '../DefenceDisplay';
import { Dom } from '../Dom';
import type { IPanel } from './IPanel';
import { PanelBox } from './PanelBox';

export interface ILampModel
{
    readonly View: ShipView;
    /** The point defence fires, or did a moment ago (DefenceLamp). */
    readonly Defending: boolean;
}

/** RWR: a traffic light of the warning receiver, and our own point defence. The plot shows from where. */
export class LampPanel implements IPanel<ILampModel>
{
    public readonly Box: HTMLElement;
    private readonly _signal: HTMLElement;
    private readonly _lock: HTMLElement;
    private readonly _launch: HTMLElement;
    private readonly _defence: HTMLElement;

    public constructor()
    {
        this.Box = PanelBox.Create('rwr', 'RWR').Box;
        const list = Dom.Make('ul', 'rwr-list');
        list.id = 'hud-rwr-list';
        const lamp = (kind: string, tip: string): HTMLElement =>
        {
            const item = Dom.Make('li', '', kind.toUpperCase());
            item.dataset.kind = kind;
            item.title = tip;
            list.append(item);
            return item;
        };
        this._signal = lamp('signal', `A radar lights us, or did in the last ${SensorTuning.esm.signalHold_s} s`);
        this._lock = lamp('lock', 'A fire-control radar holds us');
        this._launch = lamp('launch', 'A round is guided at us, by a ship that illuminates us or by its own radar');
        this._defence = lamp('pds', 'Our point defence is firing');
        this.Box.append(list);
    }

    public Update({ View: view, Defending: defending }: ILampModel): void
    {
        const deaf = !view.esmAvailable;
        const { signal, lock, launch } = receiverLamps(view);
        LampPanel.Show(this._signal, signal && !deaf, deaf);
        LampPanel.Show(this._lock, lock && !deaf, deaf);
        LampPanel.Show(this._launch, launch && !deaf, deaf);
        LampPanel.Show(this._defence, defending, DefenceDisplay.Read(view, defending).Out);
    }

    private static Show(lamp: HTMLElement, lit: boolean, out: boolean): void
    {
        Dom.Attribute(lamp, 'data-state', lit ? 'on' : out ? 'fail' : 'off');
    }
}
