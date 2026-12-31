import { DefenceDisplay } from '../DefenceDisplay';
import { Dom } from '../Dom';
import type { ILampModel } from './LampPanel';
import type { IPanel } from './IPanel';
import { PanelBox } from './PanelBox';

/** PDS on WPN: the mounts that can fire and their seconds of fire. */
export class DefencePanel implements IPanel<ILampModel>
{
    public readonly Box: HTMLElement;
    private readonly _state = Dom.Make('span', 'box-state');
    private readonly _mounts: HTMLElement;
    private readonly _loaded: HTMLElement;
    private readonly _reserve: HTMLElement;

    public constructor()
    {
        const { Box: box, Heading: heading } = PanelBox.Create('pds', 'PDS');
        this.Box = box;
        heading.append(this._state);
        this._mounts = PanelBox.Row(box, 'MOUNTS');
        this._loaded = PanelBox.Row(box, 'LOADED');
        this._reserve = PanelBox.Row(box, 'RESERVE');
    }

    public Update({ View: view, Defending: defending }: ILampModel): void
    {
        const defence = DefenceDisplay.Read(view, defending);
        Dom.Text(this._state, defence.State);
        Dom.Class(this._state, 'alarm', defence.Out);
        Dom.Text(this._mounts, defence.Mounts);
        Dom.Text(this._loaded, defence.Loaded);
        Dom.Text(this._reserve, defence.Reserve);
        Dom.Title(this.Box, defence.Title);
    }
}
