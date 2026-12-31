import type { ShipView } from '../../sim/ship/view';
import type { TorpedoType } from '../../sim/weapons/catalog/TorpedoBlueprint';
import { TORPEDO_TYPES, TorpedoCatalogue, TORPEDOES } from '../../sim/weapons/catalog/TorpedoCatalogue';
import { Dom } from '../Dom';
import { Key } from '../Key';
import { TubeReadout } from '../models/TubeReadout';

/** One tube: its firing key and, on WPN, the selector of the type that its loader feeds. */
export class TubeKey
{
    public readonly Root: HTMLElement;
    private readonly _key: Key;
    private readonly _legend = Dom.Make('span');
    private readonly _status = Dom.Make('b');
    private readonly _loader: HTMLSelectElement | null = null;

    /** `load`: the captain chose another type for this tube. Without it the tube has a key and no selector. */
    public constructor(private readonly _tube: number, fire: () => void, load?: (type: TorpedoType) => void)
    {
        const digit = String(_tube + 1);
        const button = Dom.Make('button', 'tube-key');
        button.type = 'button';
        // Tube keys answer the digit keys: 1 fires tube 1, and so on.
        button.dataset.key = digit;
        button.setAttribute('aria-keyshortcuts', digit);
        button.addEventListener('click', fire);
        const face = Dom.Make('kbd', '', digit);
        face.setAttribute('aria-hidden', 'true');
        const head = Dom.Make('span', 'tube-head');
        head.append(face, this._legend);
        button.append(head, this._status);
        this._key = new Key(button);
        this.Root = button;
        if (!load) return;
        const list = Dom.Make('select', 'loader-select');
        list.setAttribute('aria-label', `Tube ${digit} loader`);
        for (const type of TORPEDO_TYPES) list.append(new Option(TORPEDOES[type].code, type));
        list.addEventListener('change', () => load(list.value as TorpedoType));
        this._loader = list;
        this.Root = Dom.Make('div', 'tube-row');
        this.Root.append(button, list);
    }

    public Update(view: ShipView, tube: TubeReadout): void
    {
        this._key.Show(tube.Key);
        this._key.Tip = tube.Tip;
        // The type stands in the selector beside the key, else on the key.
        Dom.Text(this._legend, this._loader ? 'TUBE' : tube.Code);
        Dom.Text(this._status, tube.Status);
        if (this._loader) this.UpdateLoader(this._loader, view, tube);
    }

    private UpdateLoader(list: HTMLSelectElement, view: ShipView, tube: TubeReadout): void
    {
        const weapons = view.weapons;
        const disabled = TubeReadout.BayOut(view) || weapons.families.length === 0;
        if (list.disabled !== disabled) list.disabled = disabled;
        if (list.value !== tube.Loader && document.activeElement !== list) list.value = tube.Loader;
        for (const option of list.options)
        {
            const type = option.value as TorpedoType;
            const absent = !weapons.families.includes(type);
            if (option.hidden !== absent) option.hidden = option.disabled = absent;
            if (absent) continue;
            const text = `${TorpedoCatalogue.Get(type, weapons.tubeSize).code} ${weapons.stores[type]}`;
            if (option.text !== text) option.text = text;
        }
        Dom.Attribute(list, 'data-changing', String(tube.Changing));
        Dom.Title(list, `Tube ${this._tube + 1} loader: ${TorpedoCatalogue.Get(tube.Loader, weapons.tubeSize).name}. A different type in the tube goes back to the magazine and the tube reloads.`);
    }
}
