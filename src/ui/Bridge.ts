import type { CombatFeedbackEntry } from '../game/combatFeedback';
import { canPursue, weaponControls, type ContactSelection } from '../game/contactSelection';
import type { eShotWorth } from '../game/enums';
import type { Bulletin, ITugMark } from '../game/sector';
import type { Base } from '../game/sectorMap';
import type { Camera } from '../render/camera';
import type { Warp } from '../sim/clock';
import { ePowerState } from '../sim/ship/enums';
import type { ShipView } from '../sim/ship/view';
import { bindButtons } from './bindButtons';
import { Dom } from './Dom';
import { eBridgeStation } from './enums';
import type { IFlightReadout } from './models/IFlightReadout';
import type { OrderLine } from './models/OrderLine';
import { ContactPanel } from './panels/ContactPanel';
import { DefencePanel } from './panels/DefencePanel';
import { EmitterPanel } from './panels/EmitterPanel';
import { HeaderPanel } from './panels/HeaderPanel';
import { HelmPanel } from './panels/HelmPanel';
import { LampPanel } from './panels/LampPanel';
import { LogPanel } from './panels/LogPanel';
import { OrderPanel } from './panels/OrderPanel';
import { PlotTools } from './panels/PlotTools';
import { ScopeTools } from './panels/ScopeTools';
import { SpectrumPanel } from './panels/SpectrumPanel';
import { TargetPanel } from './panels/TargetPanel';
import { WeaponPanel, type IWeaponOrders } from './panels/WeaponPanel';
import type { IColumns } from './StationDeck';

/** What the bridge shows in one frame. Nothing in it is an order. */
export interface IBridgeModel
{
    readonly View: ShipView;
    readonly Flight: IFlightReadout;
    readonly Order: OrderLine;
    readonly KeepCourse: boolean;
    readonly Pursuing: boolean;
    readonly Tool: 'plot' | 'course' | null;
    readonly Selected: ContactSelection;
    readonly Controls: ReturnType<typeof weaponControls>;
    readonly Worth: eShotWorth | null;
    readonly Defending: boolean;
    readonly Bases: readonly Base[];
    readonly Tug: ITugMark | null;
    readonly Reports: readonly CombatFeedbackEntry[];
    readonly Bulletins: readonly Bulletin[];
    readonly Camera: Camera;
    readonly ViewLimit_kms: number;
    readonly Guides: boolean;
    readonly Lanes: boolean;
    readonly Truth: boolean | null;
    readonly Station: eBridgeStation;
    readonly Rate: Warp;
    /** The wall clock, ms. */
    readonly Now: number;
}

export interface IBridgeOrders extends IWeaponOrders
{
    Select(contact: NonNullable<ContactSelection>): void;
    ToggleLanes(): void;
}

/** The boxes of NAV and WPN and the header. It hands each box its part of the model, and only while the box is on the screen. */
export class Bridge
{
    public readonly Header: HeaderPanel;
    public readonly Order = new OrderPanel();
    public readonly Scope: ScopeTools;
    private readonly _plot: PlotTools;
    private readonly _helm = new HelmPanel();
    private readonly _lamps = new LampPanel();
    private readonly _emitters = new EmitterPanel();
    private readonly _defence = new DefencePanel();
    private readonly _spectrum = new SpectrumPanel();
    private readonly _log = new LogPanel();
    private readonly _target = new TargetPanel();
    private readonly _contacts: ContactPanel;
    private readonly _tubes: WeaponPanel;
    private readonly _weapons: WeaponPanel;

    public constructor(commands: ReadonlyMap<string, () => void>, orders: IBridgeOrders)
    {
        this.Header = new HeaderPanel(Dom.Find(document, '#bridge-readouts'));
        this._plot = new PlotTools(Dom.Find(document, '#plot-tools'), () => orders.ToggleLanes());
        this.Scope = new ScopeTools(Dom.Find(document, '.scope-tools'));
        this._contacts = new ContactPanel(contact => orders.Select(contact));
        this._tubes = new WeaponPanel(false, orders);
        this._weapons = new WeaponPanel(true, orders);
        for (const box of [this._plot, this.Scope, this.Order, this._emitters, this._spectrum, this._contacts, this._tubes, this._weapons])
            bindButtons(box.Box, commands);
    }

    /** SALVO of both stations, for the input: it fires on the press. */
    public get SalvoKeys(): readonly HTMLButtonElement[]
    {
        return [this._tubes.Salvo.Button, this._weapons.Salvo.Button];
    }

    /**
     * The inner column is our own ship: helm, warnings, emitters, point defence and the log. On WPN the scope carries
     * the helm. The outer column is the fight from the top down: weapons, the target and the contacts to pick from.
     */
    public get Layouts(): ReadonlyMap<eBridgeStation, IColumns>
    {
        return new Map([
            [eBridgeStation.Weapon, { Host: Dom.Find(document, '.weapon-layout'),
                Inner: [this._lamps.Box, this._emitters.Box, this._defence.Box, this._spectrum.Box, this._log.Box],
                Outer: [this._weapons.Box, this._target.Box, this._contacts.Box] }],
            [eBridgeStation.Navigation, { Host: Dom.Find(document, '#' + eBridgeStation.Navigation),
                Inner: [this._helm.Box, this.Order.Box, this._lamps.Box, this._emitters.Box, this._log.Box],
                Outer: [this._tubes.Box, this._target.Box, this._contacts.Box] }],
        ]);
    }

    public ToggleSpectrumHistory(): void
    {
        this._spectrum.ToggleHistory();
    }

    public ToggleVesselFilter(): void
    {
        this._contacts.ToggleVesselFilter();
    }

    public Update(model: IBridgeModel): void
    {
        const { View: view, Station: station } = model;
        this.Header.Update(model);
        this._spectrum.Observe(view);
        const nav = station === eBridgeStation.Navigation;
        if (!nav && station !== eBridgeStation.Weapon) return;
        // Without electricity the displays are dark and their keys do not answer.
        const dark = view.power === ePowerState.Scram || view.power === ePowerState.Down;
        const shared = { ...model, Dark: dark };
        this._lamps.Update(model);
        this._emitters.Update(view);
        this._log.Update(model);
        this._target.Update(model);
        this._contacts.Update(shared);
        if (nav)
        {
            this._plot.Update(shared);
            this._helm.Update(model);
            this.Order.Update({ View: view, Line: model.Order, KeepCourse: model.KeepCourse, Pursuing: model.Pursuing, Tool: model.Tool,
                CanPursue: canPursue(view, model.Selected) });
            this._tubes.Update(model);
        }
        else
        {
            this.Scope.Update(shared);
            this._weapons.Update(model);
            this._defence.Update(model);
            this._spectrum.Update(shared);
        }
    }
}
