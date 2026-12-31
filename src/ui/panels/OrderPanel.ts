import { ePowerState } from '../../sim/ship/enums';
import type { ShipView } from '../../sim/ship/view';
import { Dom } from '../Dom';
import { eKeyLamp } from '../enums';
import { Key } from '../Key';
import type { OrderLine } from '../models/OrderLine';
import type { IPanel } from './IPanel';
import { PanelBox } from './PanelBox';

export interface IOrderModel
{
    readonly View: ShipView;
    readonly Line: OrderLine;
    /** Fly on past the last waypoint instead of stopping there. */
    readonly KeepCourse: boolean;
    readonly Pursuing: boolean;
    /** The selected contact has a position to pursue. */
    readonly CanPursue: boolean;
    readonly Tool: 'plot' | 'course' | null;
}

/** ORDER on NAV: the order in force stands in the heading, and the rest of the box belongs to the keys. */
export class OrderPanel implements IPanel<IOrderModel>
{
    public readonly Box: HTMLElement;
    public readonly Pursue: Key;
    private readonly _line = Dom.Make('span', 'order-line');
    private readonly _plot: Key;
    private readonly _course: Key;
    private readonly _keep: Key;
    private readonly _stop: Key;
    private readonly _coast: Key;

    public constructor()
    {
        const { Box: box, Heading: heading } = PanelBox.Create('order', 'ORDER', 'keyboard');
        this.Box = box;
        this._line.id = 'hud-order';
        this._line.setAttribute('role', 'status');
        heading.append(this._line);
        this._plot = Key.Create({ Id: 'hud-plot', Shortcut: 't', Label: 'PLOT', Order: 'plot', Tip: 'Click the plot to add waypoints while PLOT is on; any other key or button ends it' });
        this._course = Key.Create({ Id: 'hud-course-tool', Shortcut: 'c', Label: 'COURSE', Order: 'course-tool', Tip: 'Click the plot once to set the destination' });
        this._keep = Key.Create({ Id: 'hud-course', Shortcut: 'k', Label: 'KEEP', Order: 'course', Tip: 'Lit: fly on past the last waypoint. Dark: stop on it. A course without waypoints has no end, so the key waits for the next route' });
        this._stop = Key.Create({ Shortcut: 'h', Label: 'STOP', Order: 'stop', Tip: 'Brake to a stop' });
        this._coast = Key.Create({ Shortcut: 'q', Label: 'COAST', Order: 'coast', Tip: 'Cut the drive and stop the rotation: drift on the present course' });
        this.Pursue = Key.Create({ Id: 'hud-pursue', Shortcut: ';', Label: 'PURSUE', Order: 'pursue', Tip: 'Set the hold range in kilometres. Right-click a ranged contact to pursue immediately.' });
        // The route keys over the drive keys.
        const keys = Dom.Make('div', 'deck-keys order-keys');
        keys.append(...[this._plot, this._course, this._keep, this._stop, this._coast, this.Pursue].map(key => key.Button));
        box.append(keys);
    }

    public Update({ View: view, Line: line, KeepCourse: keep, Pursuing: pursuing, CanPursue: canPursue, Tool: tool }: IOrderModel): void
    {
        Dom.Text(this._line, line.Text);
        Dom.Title(this._line, line.Detail);
        Dom.Attribute(this._line, 'data-level', line.Level);

        const closed = view.shipStatus.destroyed;
        const computer = view.navigationEffectiveness;
        // A damaged flight computer refuses every order that needs a plan, a dead one refuses STOP too.
        const planned = { Enabled: !closed && computer === 1, Lamp: !closed && computer < 1 ? eKeyLamp.Fail : null };
        this._plot.Show({ ...planned, Lit: tool === 'plot' });
        this._course.Show({ ...planned, Lit: tool === 'course' });
        this._keep.Show({ ...planned, Lit: keep });
        this.Pursue.Show({ ...planned, Enabled: planned.Enabled && canPursue, Lit: pursuing });
        this._stop.Show({ Enabled: !closed && computer > 0, Lit: null, Lamp: !closed && computer === 0 ? eKeyLamp.Fail : null });
        const dark = view.power === ePowerState.Scram || view.power === ePowerState.Down;
        this._coast.Show({ Enabled: !closed && !dark, Lit: null, Lamp: !closed && dark ? eKeyLamp.Fail : null });
    }
}
