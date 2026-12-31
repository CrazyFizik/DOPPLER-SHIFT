import { clockText } from '../clockText';
import { Dom } from '../Dom';
import { ComMessages, type IComMessage } from '../models/ComMessages';
import type { IPanel } from './IPanel';
import { PanelBox } from './PanelBox';

/** MESSAGES on COM: orders that are closed, letters and the briefing. A click opens a message under its own line. */
export class MessagePanel implements IPanel<readonly IComMessage[]>
{
    public readonly Box: HTMLElement;
    private readonly _unread = Dom.Make('span', 'box-state unread');
    private readonly _list = Dom.Make('ol', 'mail');
    private readonly _seen = new Set<string>([ComMessages.Brief]);
    private _open: string | null = ComMessages.Brief;
    private _shown = '';

    public constructor()
    {
        const { Box: box, Heading: heading } = PanelBox.Create('messages', 'MESSAGES');
        this.Box = box;
        heading.append(this._unread);
        box.append(this._list);
    }

    /** What the captain has opened or seen on the card of the standing order. */
    public get Seen(): ReadonlySet<string>
    {
        return this._seen;
    }

    public MarkSeen(id: string): void
    {
        this._seen.add(id);
    }

    public Update(messages: readonly IComMessage[]): void
    {
        const unread = messages.filter(message => message.State === 'NEW').length;
        Dom.Text(this._unread, unread > 0 ? `${unread} NEW` : '');
        const shown = messages.map(message => message.Id + message.State + (message.Id === this._open ? message.Note : '')).join('|') + '#' + this._open;
        if (shown === this._shown) return;
        this._shown = shown;
        this._list.replaceChildren(...messages.map(message => this.Entry(message)));
    }

    private Entry(message: IComMessage): HTMLElement
    {
        const open = message.Id === this._open;
        const line = Dom.Make('button');
        line.type = 'button';
        line.setAttribute('aria-expanded', String(open));
        line.append(Dom.Make('span', 'report-time', clockText(message.Time).slice(0, -3)), Dom.Make('span', 'mail-state', message.State),
            Dom.Make('span', 'mail-title', message.Title), Dom.Make('span', 'mail-reward', message.Reward));
        line.addEventListener('click', () =>
        {
            this._open = open ? null : message.Id;
            this._seen.add(message.Id);
        });
        const entry = Dom.Make('li');
        entry.dataset.state = message.State.toLowerCase();
        entry.append(line);
        if (!open) return entry;
        const body = Dom.Make('article');
        body.append(...message.Body.map(text => Dom.Make('p', '', text)));
        if (message.Note) body.append(Dom.Make('p', 'mail-note', message.Note));
        entry.append(body);
        return entry;
    }
}
