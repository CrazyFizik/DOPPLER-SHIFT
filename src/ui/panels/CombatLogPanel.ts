import type { CombatFeedbackEntry } from '../../game/combatFeedback';
import { clockText } from '../clockText';
import { Dom } from '../Dom';
import type { IPanel } from './IPanel';
import { PanelBox } from './PanelBox';

/** COMBAT LOG on COM: every report of our own ship in full. LOG on NAV and WPN shortens the same lines. */
export class CombatLogPanel implements IPanel<readonly CombatFeedbackEntry[]>
{
    public readonly Box: HTMLElement;
    private readonly _list = Dom.Make('ol', 'traffic');
    private _lastId = -1;

    public constructor()
    {
        this.Box = PanelBox.Create('combat-log', 'COMBAT LOG').Box;
        this._list.setAttribute('aria-label', 'Combat reports, newest first');
        this.Box.append(this._list);
    }

    public Update(entries: readonly CombatFeedbackEntry[]): void
    {
        const last = entries.at(-1);
        if (!last || last.id <= this._lastId) return;
        for (const entry of entries)
        {
            if (entry.id <= this._lastId) continue;
            const line = Dom.Make('li');
            line.dataset.kind = entry.kind;
            line.dataset.level = entry.level;
            line.append(Dom.Make('span', 'report-time', clockText(entry.time)), Dom.Make('span', '', entry.text));
            this._list.prepend(line);
        }
        while (this._list.childElementCount > entries.length) this._list.lastElementChild!.remove();
        this._lastId = last.id;
    }
}
