import type { CombatFeedbackEntry } from '../game/combatFeedback';
import type { Bulletin } from '../game/sector';
import { Dom } from './Dom';
import { ComMessages } from './models/ComMessages';
import type { IComRun } from './models/IComRun';
import { StandingOrderReadout } from './models/StandingOrderReadout';
import { CombatLogPanel } from './panels/CombatLogPanel';
import { CommandPanel, type ICommandOrders } from './panels/CommandPanel';
import { DistressPanel } from './panels/DistressPanel';
import { MessagePanel } from './panels/MessagePanel';
import { RadioPanel } from './panels/RadioPanel';
import { RegistryPanel } from './panels/RegistryPanel';
import { StandingOrderPanel } from './panels/StandingOrderPanel';

export interface IComOrders extends ICommandOrders
{
    Distress(): void;
    /** Open MAP on the order in force. */
    Chart(): void;
    /** Draft the course to it on NAV. */
    Plot(): void;
}

export interface IComModel
{
    readonly Run: IComRun;
    readonly Time: number;
    readonly Reports: readonly CombatFeedbackEntry[];
    readonly Track: number | null;
}

/**
 * COM, the radio room. The wide side is for reading: the order in force, the mail and the registry. Beside it stand
 * the keys to answer with and our own reports, and at the edge the traffic on the net. Score and kills belong to the
 * referee: only the end screen shows them.
 */
export class ComStation
{
    private readonly _order: StandingOrderPanel;
    private readonly _messages = new MessagePanel();
    private readonly _registry = new RegistryPanel();
    private readonly _command: CommandPanel;
    private readonly _distress: DistressPanel;
    private readonly _log = new CombatLogPanel();
    private readonly _radio = new RadioPanel();
    /** The tab carries a dot for news that came while another station was open. */
    private readonly _tab = Dom.Find(document, '#tab-communication');
    private _heard: Bulletin | undefined;

    public constructor(private readonly _root: HTMLElement, orders: IComOrders)
    {
        this._order = new StandingOrderPanel(() => orders.Plot(), () => orders.Chart());
        this._command = new CommandPanel(orders);
        this._distress = new DistressPanel(() => orders.Distress());
        const main = Dom.Make('div', 'console-main');
        main.append(this._order.Box, this._messages.Box, this._registry.Box);
        const keys = Dom.Make('div', 'console-col col-inner');
        keys.append(this._command.Box, this._distress.Box, this._log.Box);
        const net = Dom.Make('div', 'console-col col-outer');
        net.append(this._radio.Box);
        const console = Dom.Make('div', 'console comm-console');
        console.append(main, keys, net);
        _root.append(console);
    }

    public Update(model: IComModel): void
    {
        const { Run: run, Time: time } = model;
        const last = run.bulletins.at(-1);
        const open = !this._root.hidden;
        if (open) this._heard = last;
        this.ShowNews(!open && last !== this._heard);
        if (!open) return;
        this._messages.MarkSeen('m' + run.ceres.Current.Id);
        this._order.Update(StandingOrderReadout.Read(run, time));
        this._messages.Update(ComMessages.Read(run, time, this._messages.Seen));
        this._registry.Update(model);
        this._command.Update(model);
        this._distress.Update(run);
        this._log.Update(model.Reports);
        this._radio.Update(model);
    }

    private ShowNews(news: boolean): void
    {
        Dom.Attribute(this._tab, 'data-unread', news ? '' : null);
        Dom.Attribute(this._tab, 'aria-label', news ? 'Communications, new bulletin' : 'Communications');
    }
}
