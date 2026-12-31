import { ContactReadout, type IContactField } from '../ContactReadout';
import { Dom } from '../Dom';

export interface IContactCard
{
    readonly id: string;
    readonly description: string;
    readonly color: string;
    readonly fields: readonly IContactField[];
}

/** The rows of TARGET: as many as a contact has, written once. A selection fills them, the rest stay blank, so the box never jumps. */
export class ContactCard
{
    public readonly Body = Dom.Make('div');
    private readonly _lines: readonly { readonly Row: HTMLElement; readonly Label: HTMLElement; readonly Value: HTMLElement }[];
    private _ink = '';

    /** `badge`: the number of the contact in the heading of the box. */
    public constructor(className: string, private readonly _blank: readonly IContactField[], private readonly _badge: HTMLElement)
    {
        const list = Dom.Make('dl', className);
        this.Body.append(list);
        this._lines = _blank.map(() =>
        {
            const row = Dom.Make('div'), label = Dom.Make('dt'), value = Dom.Make('dd');
            row.append(label, value);
            list.append(row);
            return { Row: row, Label: label, Value: value };
        });
    }

    public Update(card: IContactCard | null): void
    {
        Dom.Hidden(this._badge, !card);
        Dom.Class(this.Body, 'contact-blank', !card);
        if (card)
        {
            Dom.Text(this._badge, card.id);
            Dom.Attribute(this._badge, 'aria-label', card.description);
            Dom.Attribute(this._badge, 'style', 'color: ' + card.color);
            if (this._ink !== card.color) this.Body.style.setProperty('--contact-ink', card.color);
            this._ink = card.color;
        }
        const fields = card?.fields ?? this._blank;
        for (const [i, line] of this._lines.entries())
        {
            const field: IContactField = fields[i] ?? { label: '', value: '' };
            // A remembered value is dim. Two hairlines part who it is, how it moves and how it is held.
            Dom.Class(line.Row, 'contact-stale', !!field.stale);
            Dom.Class(line.Row, 'contact-name', field.label === 'NAME');
            Dom.Attribute(line.Row, 'data-band', field.label === 'BRG' ? 'kinematics' : field.label === 'LCD' ? 'state' : null);
            Dom.Text(line.Label, field.label);
            Dom.Title(line.Label, ContactReadout.FieldDescriptions[field.label] ?? '');
            Dom.Title(line.Value, field.title ?? '');
            ContactCard.Write(line.Value, field);
        }
    }

    private static Write(value: HTMLElement, field: IContactField): void
    {
        Dom.Class(value, 'source-lamps', !!field.lamps);
        if (!field.lamps)
        {
            Dom.Text(value, field.value);
            return;
        }
        if (value.childElementCount === 0) value.textContent = '';
        Dom.Count(value, field.lamps.length, () => Dom.Make('span'));
        for (const [i, lamp] of field.lamps.entries())
        {
            Dom.Text(value.children[i], lamp.letter);
            Dom.Attribute(value.children[i], 'data-on', String(lamp.on));
        }
    }
}
