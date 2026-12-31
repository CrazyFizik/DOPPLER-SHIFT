import type { ContactSelection } from '../../game/contactSelection';
import { ContactSymbol } from '../../game/ContactSymbol';
import type { ShipView } from '../../sim/ship/view';
import { Dom } from '../Dom';
import { eBridgeStation } from '../enums';
import { Key } from '../Key';
import { ContactRows, type IContactRow } from '../models/ContactRows';
import type { IPanel } from './IPanel';
import { PanelBox } from './PanelBox';

export interface IContactModel
{
    readonly View: ShipView;
    readonly Selected: ContactSelection;
    readonly Station: eBridgeStation;
    /** No electrical power: the display is dark and VE does not answer. */
    readonly Dark: boolean;
}

/** CONTACTS: the list to pick from. NAV and WPN show other columns of the same rows. */
export class ContactPanel implements IPanel<IContactModel>
{
    private static readonly Identity = '<span title="○ friendly, △ neutral, ◇ enemy, □ unknown. ! marks an attributed ICW warning. * marks a remembered callsign.">ID</span>';
    private static readonly NavHead = `<span>TRK</span>${ContactPanel.Identity}<span title="True bearing">BRG</span><span title="Range in kilometres">RNG KM</span>`;
    private static readonly WeaponHead = '<span>TRK</span><span title="True bearing">BRG</span><span title="Range in kilometres">RNG KM</span>'
        + '<span title="Radial velocity in km/s: minus closes, plus opens. ~ estimated from tracked motion; — unavailable.">RV</span>' + ContactPanel.Identity;

    public readonly Box: HTMLElement;
    private readonly _count = Dom.Make('span');
    private readonly _vessels: Key;
    private readonly _head = Dom.Make('div', 'contact head');
    private readonly _list = Dom.Make('div', 'contacts');
    private readonly _empty = Dom.Make('div', 'contact empty', 'NO CONTACTS');
    private readonly _rows = new Map<string, HTMLElement>();
    private _station: eBridgeStation | null = null;
    private _vesselsOnly = true;

    public constructor(private readonly _select: (contact: NonNullable<ContactSelection>) => void)
    {
        const { Box: box, Heading: heading } = PanelBox.Create('contacts', 'CONTACTS ', 'contacts-section');
        this.Box = box;
        heading.append(this._count);
        this._vessels = Key.Create({ Id: 'hud-vessels-button', Shortcut: 'l', Label: 'VE', State: true,
            Tip: 'Vessels only. Hide known rocks, debris, decoys and lost contacts, except the one selected or tracked by fire control.' });
        const header = Dom.Make('header');
        header.append(heading, this._vessels.Button);
        this._list.id = 'hud-contacts';
        this._list.tabIndex = 0;
        this._list.title = 'Click a contact or use the up and down arrows to select';
        this._list.setAttribute('role', 'listbox');
        this._list.setAttribute('aria-label', 'Contacts');
        box.append(header, this._head, this._list);
        this._list.addEventListener('click', event =>
        {
            const row = (event.target as HTMLElement).closest<HTMLElement>('[role="option"]');
            if (row) this.Pick(row);
        });
        this._list.addEventListener('keydown', event => this.Step(event));
    }

    public ToggleVesselFilter(): void
    {
        this._vesselsOnly = !this._vesselsOnly;
    }

    public Update({ View: view, Selected: selected, Station: station, Dark: dark }: IContactModel): void
    {
        if (this._station !== station)
        {
            this._head.innerHTML = station === eBridgeStation.Navigation ? ContactPanel.NavHead : ContactPanel.WeaponHead;
            this._station = station;
        }
        this._vessels.Show({ Enabled: !dark, Lit: this._vesselsOnly, Lamp: null, State: this._vesselsOnly ? 'ON' : 'OFF' });
        const rows = ContactRows.Read(view, station, this._vesselsOnly, selected);
        Dom.Text(this._count, ContactRows.Count(view, rows));
        if (rows.length > 0 && this._empty.parentNode) this._empty.remove();
        const seen = new Set<string>();
        let active: string | null = null;
        for (const [index, row] of rows.entries())
        {
            const node = this.Row(row, station, selected);
            seen.add(node.id);
            if (node.classList.contains('selected')) active = node.id;
            if (this._list.children[index] !== node) this._list.insertBefore(node, this._list.children[index] ?? null);
        }
        for (const [id, node] of this._rows)
        {
            if (seen.has(id)) continue;
            node.remove();
            this._rows.delete(id);
        }
        if (this._rows.size === 0 && !this._empty.parentNode) this._list.append(this._empty);
        Dom.Attribute(this._list, 'aria-activedescendant', active);
    }

    private Row(row: IContactRow, station: eBridgeStation, selected: ContactSelection): HTMLElement
    {
        const { kind, number } = row.selection;
        const id = kind === 'track' ? `contact-${number}` : `own-torpedo-${number}`;
        let node = this._rows.get(id);
        if (!node)
        {
            node = Dom.Make('div', 'contact');
            node.id = id;
            node.setAttribute('role', 'option');
            node.dataset[kind === 'track' ? 'track' : 'ownTorpedo'] = String(number);
            this._rows.set(id, node);
        }
        if (node.children.length !== row.cells.length) node.replaceChildren(...row.cells.map(() => Dom.Make('span')));
        const current = selected?.kind === kind && selected.number === number;
        Dom.Class(node, 'selected', current);
        Dom.Attribute(node, 'aria-selected', String(current));
        const alpha = ContactSymbol.Opacity(row.mode);
        const style = `color: ${row.color};${alpha === 1 ? '' : ` opacity: ${alpha};`}`;
        Dom.Attribute(node, 'style', style);
        for (const [i, value] of row.cells.entries()) Dom.Text(node.children[i], value);
        const identity = node.children[station === eBridgeStation.Navigation ? 1 : 4] as HTMLElement;
        Dom.Title(identity, row.identification);
        Dom.Class(identity, 'contact-identity-conflict', !!row.identityConflict);
        return node;
    }

    private Pick(row: HTMLElement): void
    {
        if (row.dataset.ownTorpedo !== undefined) this._select({ kind: 'ownTorpedo', number: Number(row.dataset.ownTorpedo) });
        else this._select({ kind: 'track', number: Number(row.dataset.track) });
    }

    private Step(event: KeyboardEvent): void
    {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        event.preventDefault();
        const rows = [...this._list.querySelectorAll<HTMLElement>('[role="option"]')];
        if (rows.length === 0) return;
        const current = rows.findIndex(row => row.getAttribute('aria-selected') === 'true');
        const next = event.key === 'ArrowDown' ? Math.min(current + 1, rows.length - 1) : Math.max(current - 1, 0);
        this.Pick(rows[next]);
        rows[next].scrollIntoView({ block: 'nearest' });
    }
}
