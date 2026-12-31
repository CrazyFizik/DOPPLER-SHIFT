import { radioTimers, type Bulletin, type SectorRun } from '../../game/sector';
import { clockText } from '../clockText';
import { Dom } from '../Dom';
import type { IPanel } from './IPanel';
import { PanelBox } from './PanelBox';

export interface IRadioModel
{
    readonly Run: SectorRun;
    readonly Time: number;
}

/** RADIO: the services on their way with the time left, then all the traffic that the set still holds, the newest first. */
export class RadioPanel implements IPanel<IRadioModel>
{
    public readonly Box: HTMLElement;
    private readonly _timers = Dom.Make('ol', 'traffic radio-timers');
    private readonly _traffic = Dom.Make('ol', 'traffic');
    private _last: Bulletin | undefined;

    public constructor()
    {
        this.Box = PanelBox.Create('radio', 'RADIO').Box;
        this._timers.setAttribute('aria-label', 'Fleet Command services under way, with the ship time left');
        this._traffic.setAttribute('aria-label', 'Radio traffic and sector bulletins, newest first');
        this.Box.append(this._timers, this._traffic);
    }

    public Update({ Run: run, Time: time }: IRadioModel): void
    {
        const timers = radioTimers(run);
        Dom.Count(this._timers, timers.length, () => RadioPanel.Line('', ''));
        for (const [i, timer] of timers.entries())
        {
            const [left, text] = this._timers.children[i].children;
            Dom.Text(left, timer.until_s === null ? '' : clockText(Math.max(0, timer.until_s - time)));
            Dom.Text(text, `${timer.label} ${timer.state}`);
        }
        Dom.Hidden(this._timers, timers.length === 0);
        const last = run.bulletins.at(-1);
        if (last === this._last) return;
        this._last = last;
        this._traffic.replaceChildren(...[...run.bulletins].reverse().map(entry =>
        {
            const line = RadioPanel.Line(clockText(entry.time), entry.text);
            if (entry.kind) line.dataset.kind = entry.kind;
            line.dataset.level = entry.level;
            return line;
        }));
    }

    private static Line(time: string, text: string): HTMLElement
    {
        const line = Dom.Make('li');
        line.append(Dom.Make('span', 'report-time', time), Dom.Make('span', '', text));
        return line;
    }
}
