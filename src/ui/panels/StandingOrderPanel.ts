import { Dom } from '../Dom';
import { Key } from '../Key';
import type { IStandingOrder } from '../models/StandingOrderReadout';
import type { IPanel } from './IPanel';
import { PanelBox } from './PanelBox';

/** The order in force on COM: what to do, how far it is and the way to the chart. It never leaves the screen. */
export class StandingOrderPanel implements IPanel<IStandingOrder>
{
    public readonly Box: HTMLElement;
    private readonly _serial: HTMLElement;
    private readonly _link = Dom.Make('span', 'box-state');
    private readonly _title = Dom.Make('h3');
    private readonly _purpose = Dom.Make('p');
    private readonly _instruction = Dom.Make('p', 'order-instruction');
    private readonly _alert = Dom.Make('p', 'order-alert');
    private readonly _range = Dom.Make('span');
    private readonly _progress = Dom.Make('span', 'order-progress');
    private readonly _bar = Dom.Make('progress');

    public constructor(plot: () => void, chart: () => void)
    {
        const { Box: box, Heading: heading } = PanelBox.Create('standing-order', '');
        this.Box = box;
        this._serial = Dom.Make('span');
        heading.append(this._serial, this._link);
        const toNav = Key.Create({ Id: 'comm-plot', Label: 'PLOT ON NAV', Tip: 'Open NAV with the course to this order as a draft to confirm' });
        const toMap = Key.Create({ Id: 'comm-chart', Label: 'SHOW ON MAP', Tip: 'Open MAP on this order' });
        toNav.Button.addEventListener('click', plot);
        toMap.Button.addEventListener('click', chart);
        const keys = Dom.Make('div', 'order-actions');
        keys.append(toNav.Button, toMap.Button);
        const head = Dom.Make('div', 'order-head');
        head.append(this._title, keys);
        const status = Dom.Make('div', 'order-status');
        status.append(this._range, this._progress);
        box.append(head, this._purpose, this._instruction, this._alert, status, this._bar);
    }

    public Update(order: IStandingOrder): void
    {
        Dom.Text(this._serial, order.Serial);
        Dom.Text(this._link, order.Link);
        Dom.Text(this._title, order.Title);
        Dom.Text(this._purpose, order.Purpose);
        Dom.Text(this._instruction, order.Instruction);
        Dom.Hidden(this._alert, order.Alert === null);
        Dom.Text(this._alert, order.Alert ?? '');
        Dom.Text(this._range, order.Range);
        Dom.Text(this._progress, order.Progress);
        Dom.Hidden(this._bar, order.Bar === null);
        if (!order.Bar) return;
        Dom.Attribute(this._bar, 'aria-label', order.Bar.Label);
        if (this._bar.max !== order.Bar.Max) this._bar.max = order.Bar.Max;
        if (this._bar.value !== order.Bar.Value) this._bar.value = order.Bar.Value;
    }
}
