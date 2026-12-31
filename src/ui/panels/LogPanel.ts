import type { CombatFeedbackEntry } from '../../game/combatFeedback';
import type { Bulletin } from '../../game/sector';
import { BridgeLog } from '../BridgeLog';
import { clockText } from '../clockText';
import { Dom } from '../Dom';
import type { IPanel } from './IPanel';
import { PanelBox } from './PanelBox';

export interface ILogModel
{
    readonly Reports: readonly CombatFeedbackEntry[];
    readonly Bulletins: readonly Bulletin[];
}

/** LOG on NAV and WPN: our own reports and the radio traffic in one list, the newest first. */
export class LogPanel implements IPanel<ILogModel>
{
    public readonly Box: HTMLElement;
    private readonly _list = Dom.Make('ol', 'event-lines');
    private _report: CombatFeedbackEntry | undefined;
    private _bulletin: Bulletin | undefined;

    public constructor()
    {
        this.Box = PanelBox.Create('log', 'LOG', 'event-log').Box;
        this._list.setAttribute('aria-label', 'Bridge log, newest first');
        this.Box.append(this._list);
    }

    public Update({ Reports: reports, Bulletins: bulletins }: ILogModel): void
    {
        if (reports.at(-1) === this._report && bulletins.at(-1) === this._bulletin) return;
        this._report = reports.at(-1);
        this._bulletin = bulletins.at(-1);
        this._list.replaceChildren(...BridgeLog.Rows(reports, bulletins).map(line =>
        {
            const item = Dom.Make('li');
            item.dataset.kind = line.kind;
            item.dataset.level = line.level;
            const time = Dom.Make('span', 'report-time', clockText(line.time).slice(0, -3));
            const text = Dom.Make('span', '', line.text);
            if (line.detail)
            {
                text.title = line.detail;
                item.setAttribute('aria-label', `${time.textContent} ${line.detail}`);
            }
            item.append(time, text);
            return item;
        }));
    }
}
