import { Dom } from './Dom';
import type { eKeyLamp } from './enums';

export interface IKeySpec
{
    readonly Id?: string;
    /** The key of the keyboard: a letter, a digit, a sign or `space`. It is printed on the key. COM has none. */
    readonly Shortcut?: string;
    /** Without a label the key shows its shortcut alone, and the tip names it for a screen reader. */
    readonly Label?: string;
    /** The key carries a state after its label. */
    readonly State?: boolean;
    readonly Tip: string;
    /** The flight order that the key gives. */
    readonly Order?: string;
}

/** What a key shows: may it be pressed, is it on, its colour and the word after its label. */
export interface IKeyState
{
    readonly Enabled: boolean;
    /** `mixed`: one of the two units behind the key is on. `null`: the key has no on and off. */
    readonly Lit: boolean | 'mixed' | null;
    readonly Lamp: eKeyLamp | null;
    readonly State?: string;
}

/** One key of the bridge: a legend, a state and the four colours. It writes to the page only what has changed. */
export class Key
{
    public readonly Button: HTMLButtonElement;
    private readonly _state: HTMLElement | null;

    public constructor(button: HTMLButtonElement)
    {
        this.Button = button;
        this._state = button.querySelector('b');
    }

    public static Create(spec: IKeySpec): Key
    {
        const button = Dom.Make('button');
        const shortcut = spec.Shortcut ?? '';
        button.type = 'button';
        if (spec.Id) button.id = spec.Id;
        if (spec.Order) button.dataset.order = spec.Order;
        button.title = spec.Tip;
        if (spec.Label) button.append(spec.Label + ' ');
        if (spec.State) button.append(Dom.Make('b'), ' ');
        if (!shortcut) return new Key(button);
        button.dataset.key = shortcut;
        button.setAttribute('aria-keyshortcuts', shortcut === '+' ? 'Plus =' : shortcut === 'space' ? 'Space' : shortcut.toUpperCase());
        const face = shortcut === '-' ? '−' : shortcut.toUpperCase();
        if (!spec.Label)
        {
            button.setAttribute('aria-label', spec.Tip);
            button.textContent = face;
            return new Key(button);
        }
        const legend = Dom.Make('kbd', '', face);
        legend.setAttribute('aria-hidden', 'true');
        button.append(legend);
        return new Key(button);
    }

    public Show(state: IKeyState): void
    {
        if (this.Button.disabled === state.Enabled) this.Button.disabled = !state.Enabled;
        Dom.Attribute(this.Button, 'aria-pressed', state.Lit === null ? null : String(state.Lit));
        Dom.Attribute(this.Button, 'data-lamp', state.Lamp);
        if (this._state && state.State !== undefined) Dom.Text(this._state, state.State);
    }

    public set Tip(text: string)
    {
        Dom.Title(this.Button, text);
    }
}
