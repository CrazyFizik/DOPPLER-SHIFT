import { formatPlotDistance, gridSpacingKm } from '../../render/plot';
import { maxKmPerPx, MIN_KM_PER_PX, type Camera } from '../../render/camera';
import type { ShipView } from '../../sim/ship/view';
import { Dom } from '../Dom';
import { Key, type IKeyState } from '../Key';
import { ContactRows } from '../models/ContactRows';
import { EmitterReadout } from '../models/EmitterReadout';
import type { IPanel } from './IPanel';

export interface IPlotToolsModel
{
    readonly View: ShipView;
    readonly Camera: Camera;
    /** Guide lines to the task marks and the base (OBJ). */
    readonly Guides: boolean;
    /** Background lines: trade lanes, orbits, berth rings. */
    readonly Lanes: boolean;
    /** The developer's truth overlay, or `null` where it is not offered. */
    readonly Truth: boolean | null;
    /** Speed limit of an order plotted on this view, km/s. */
    readonly ViewLimit_kms: number;
    readonly Dark: boolean;
}

/** The keys and readouts over the NAV chart. */
export class PlotTools implements IPanel<IPlotToolsModel>
{
    public readonly Box: HTMLElement;
    private readonly _center: Key;
    private readonly _zoomOut: Key;
    private readonly _zoomIn: Key;
    private readonly _guides: Key;
    private readonly _lanes: Key;
    private readonly _truth: Key;
    private readonly _clear: Key;
    private readonly _width: HTMLElement;
    private readonly _grid: HTMLElement;
    private readonly _limit: HTMLElement;
    private readonly _radar: HTMLElement;

    public constructor(box: HTMLElement, toggleLanes: () => void)
    {
        this.Box = box;
        this._center = Key.Create({ Id: 'hud-center', Shortcut: 'v', Label: 'CENTER SHIP', Tip: 'Lit: the plot follows your ship. Press to center on the ship and follow it; press again, or pan, to stop following.' });
        this._zoomOut = Key.Create({ Id: 'hud-zoom-out', Shortcut: '-', Tip: 'Zoom out' });
        this._zoomIn = Key.Create({ Id: 'hud-zoom-in', Shortcut: '+', Tip: 'Zoom in' });
        this._guides = Key.Create({ Id: 'hud-guides', Shortcut: 'o', Label: 'OBJ', Tip: 'Objective lines from your ship to every task mark and to the base, with bearing and range' });
        const lanes = Dom.Make('button', '', 'LANES');
        lanes.type = 'button';
        lanes.id = 'hud-lanes';
        lanes.title = 'Show background trade lanes, station orbits and unselected berth rings';
        lanes.addEventListener('click', toggleLanes);
        this._lanes = new Key(lanes);
        this._truth = Key.Create({ Id: 'hud-truth', Shortcut: 'y', Label: 'TRUTH', Tip: 'Developer view: every object at its true place with its id, and each track tied to the object it follows' });
        this._clear = PlotTools.ClearKey();
        const zoom = PlotTools.Group(Dom.Make('span', 'tool-label', 'ZOOM'), this._zoomOut.Button, this._zoomIn.Button);
        zoom.setAttribute('role', 'group');
        zoom.setAttribute('aria-label', 'Zoom');
        const scale = Dom.Make('div', 'plot-scale');
        const readout = (label: string, tip = ''): HTMLElement =>
        {
            const item = Dom.Make('span', '', label + ' ');
            const value = Dom.Make('b');
            if (tip) item.title = tip;
            item.append(value);
            scale.append(item);
            return value;
        };
        this._width = readout('WIDTH');
        this._grid = readout('GRID');
        this._limit = readout('VMAX', 'Speed limit of an order plotted on this view: accelerate and stop within the inscribed circle or the 1,800 km cruise distance, whichever is shorter');
        this._radar = readout('RDR', 'Search radar instrumented range (coupled to NAV zoom) and full-sky revisit frame time');
        box.append(PlotTools.Group(this._center.Button), zoom, PlotTools.Group(this._guides.Button, lanes, this._truth.Button),
            PlotTools.Group(this._clear.Button), scale);
    }

    /** CLR stands on both displays. */
    public static ClearKey(): Key
    {
        return Key.Create({ Shortcut: 'e', Label: 'CLR', State: true, Tip: 'Forget every contact no sensor holds (DR, DATUM) and every KIA wreck' });
    }

    /** It counts the contacts it would forget and is off when there are none. */
    public static ShowClear(key: Key, view: ShipView): void
    {
        const ghosts = ContactRows.Ghosts(view);
        key.Show({ Enabled: ghosts > 0, Lit: null, Lamp: null, State: ghosts > 0 ? String(ghosts) : '' });
    }

    public Update(model: IPlotToolsModel): void
    {
        const { View: view, Camera: camera } = model;
        if (this.Box.inert !== model.Dark) this.Box.inert = model.Dark;
        const on = (lit: boolean): IKeyState => ({ Enabled: true, Lit: lit, Lamp: null });
        this._center.Show(on(camera.followOffset !== null));
        this._zoomIn.Show({ Enabled: camera.kmPerPx > MIN_KM_PER_PX, Lit: null, Lamp: null });
        this._zoomOut.Show({ Enabled: camera.kmPerPx < maxKmPerPx(camera) * 0.999, Lit: null, Lamp: null });
        this._guides.Show(on(model.Guides));
        this._lanes.Show(on(model.Lanes));
        Dom.Hidden(this._truth.Button, model.Truth === null);
        this._truth.Show(on(model.Truth === true));
        PlotTools.ShowClear(this._clear, view);
        const width = camera.widthPx * camera.kmPerPx;
        Dom.Text(this._width, formatPlotDistance(width >= 10 ? Math.round(width) : width));
        Dom.Text(this._grid, formatPlotDistance(gridSpacingKm(camera)));
        Dom.Text(this._limit, `${model.ViewLimit_kms.toFixed(1)} KM/S`);
        const radar = view.radar;
        Dom.Text(this._radar, view.cmsAvailable && radar.available && radar.on
            ? `${formatPlotDistance(Math.round(radar.range_km))} / ${EmitterReadout.Frame(view).replace(' ', '')}` : EmitterReadout.Frame(view));
    }

    private static Group(...items: HTMLElement[]): HTMLElement
    {
        const group = Dom.Make('div', 'tool-group');
        group.append(...items);
        return group;
    }
}
