import type { ShipView } from '../../sim/ship/view';
import { Dom } from '../Dom';
import { Key } from '../Key';
import { EmitterReadout } from '../models/EmitterReadout';
import type { IPanel } from './IPanel';
import { PanelBox } from './PanelBox';
import { PlotTools } from './PlotTools';

export interface IScopeToolsModel
{
    readonly View: ShipView;
    readonly Dark: boolean;
}

/** The keys and readouts over the WPN scope. The scope itself reads RANGE and the two layers. */
export class ScopeTools implements IPanel<IScopeToolsModel>
{
    public readonly Box: HTMLElement;
    public readonly Range = Dom.Make('select');
    public readonly ZoomIn: HTMLButtonElement;
    public readonly ZoomOut: HTMLButtonElement;
    public readonly Echoes: HTMLButtonElement;
    public readonly Vectors: HTMLButtonElement;
    private readonly _frame: HTMLElement;
    private readonly _channel: Key;
    private readonly _clear: Key;

    public constructor(box: HTMLElement)
    {
        this.Box = box;
        this.Echoes = ScopeTools.Layer('scope-echoes', 'ECHOES', 'Show raw radar echoes and afterglow');
        this.Vectors = ScopeTools.Layer('scope-vectors', 'VECTORS', 'Show motion vectors for mature tracks');
        this.Range.id = 'scope-range';
        for (const km of [500, 1000, 2000, 5000, 10_000, 20_000]) this.Range.append(new Option(`${km.toLocaleString('en-US')} KM`, String(km)));
        this.Range.value = '5000';
        const range = Dom.Make('label', '', 'RANGE ');
        range.append(this.Range);
        box.append(Dom.Make('h2', '', 'RADAR'), this.Echoes, this.Vectors, range);
        this._frame = PanelBox.Row(box, 'PPI', "Search radar frame time at the scope's RANGE: every direction is revisited once per frame");
        this._channel = Key.Create({ Id: 'hud-channel-button', Shortcut: 'f', Label: 'CH', State: true, Tip: 'Shift the radar to the next channel, away from interference' });
        this._clear = PlotTools.ClearKey();
        this.ZoomOut = Key.Create({ Id: 'scope-zoom-out', Shortcut: '-', Tip: 'Zoom radar out' }).Button;
        this.ZoomIn = Key.Create({ Id: 'scope-zoom-in', Shortcut: '+', Tip: 'Zoom radar in' }).Button;
        box.append(this._channel.Button, this._clear.Button, this.ZoomOut, this.ZoomIn);
    }

    public Update({ View: view, Dark: dark }: IScopeToolsModel): void
    {
        if (this.Box.inert !== dark) this.Box.inert = dark;
        Dom.Text(this._frame, EmitterReadout.Frame(view));
        this._channel.Show(EmitterReadout.Channel(view));
        PlotTools.ShowClear(this._clear, view);
    }

    private static Layer(id: string, label: string, tip: string): HTMLButtonElement
    {
        const key = Dom.Make('button', 'scope-layer', label);
        key.type = 'button';
        key.id = id;
        key.title = tip;
        return key;
    }
}
