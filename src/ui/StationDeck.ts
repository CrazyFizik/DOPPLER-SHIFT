import { Dom } from './Dom';
import { eBridgeStation } from './enums';

/** Two columns beside an instrument, from the top down: the inner one stands next to it, the outer one at the edge. */
export interface IColumns
{
    readonly Host: HTMLElement;
    readonly Inner: readonly HTMLElement[];
    readonly Outer: readonly HTMLElement[];
}

/** The five stations: their tabs, their keys Alt+1 to Alt+5, the boxes of NAV and WPN and the scale of the columns. */
export class StationDeck
{
    /** The columns are drawn for this height and width, px, and scaled as a whole to the window. */
    private static readonly DesignHeight = 860;
    private static readonly DesignWidth = 300 + 290 + 8;
    /** The columns never take more of the window than this. */
    private static readonly WidthShare = 0.4;
    /** Alt with a digit types nothing into a list, so a list is not among these. */
    private static readonly Typing = 'form, dialog, [role="dialog"], input, textarea, [role="textbox"]';

    private readonly _tabs: readonly HTMLButtonElement[];
    private readonly _panels: readonly HTMLElement[];
    private readonly _columns = new Map<eBridgeStation, { layout: IColumns; inner: HTMLElement; outer: HTMLElement }>();
    private _active = eBridgeStation.Navigation;

    /** A box that both layouts name moves to the station that opens. */
    public constructor(layouts: ReadonlyMap<eBridgeStation, IColumns>, private readonly _opened: (station: eBridgeStation) => void)
    {
        this._tabs = [...document.querySelectorAll<HTMLButtonElement>('#station-tabs [role="tab"]')];
        this._panels = this._tabs.map(tab => document.getElementById(tab.getAttribute('aria-controls')!)!);
        for (const [station, layout] of layouts)
        {
            const inner = Dom.Make('div', 'console-col col-inner');
            const outer = Dom.Make('div', 'console-col col-outer');
            layout.Host.append(inner, outer);
            this._columns.set(station, { layout, inner, outer });
            this.Arrange(station);
        }
        this.Arrange(this._active);
        for (const [index, tab] of this._tabs.entries())
        {
            tab.addEventListener('click', () => this.Activate(index));
            tab.addEventListener('keydown', event => this.OnTabKey(event, index));
        }
        window.addEventListener('keydown', event => this.OnShortcut(event));
        window.addEventListener('resize', () => this.Fit());
        this.Fit();
    }

    public get Active(): eBridgeStation
    {
        return this._active;
    }

    public Show(station: eBridgeStation): void
    {
        const index = this._panels.findIndex(panel => panel.id === station);
        if (index >= 0) this.Activate(index);
    }

    /** A shortcut works when its key is on the screen and enabled. `pan` moves the NAV chart. */
    public ShortcutAvailable(key: string): boolean
    {
        if (key === 'pan') return this._active === eBridgeStation.Navigation;
        const buttons = document.querySelectorAll<HTMLButtonElement>(`button[data-key="${key}"]:enabled`);
        return [...buttons].some(button => !button.closest('[hidden], [inert]') && !button.closest('dialog:not([open])'));
    }

    private Arrange(station: eBridgeStation): void
    {
        const columns = this._columns.get(station);
        if (!columns) return;
        columns.inner.append(...columns.layout.Inner);
        columns.outer.append(...columns.layout.Outer);
    }

    private Activate(index: number): void
    {
        const next = this._panels[index].id as eBridgeStation;
        if (next === this._active) return;
        this._opened(next);
        this.Arrange(next);
        this._active = next;
        for (const [i, tab] of this._tabs.entries())
        {
            this._panels[i].hidden = i !== index;
            tab.tabIndex = i === index ? 0 : -1;
            tab.setAttribute('aria-selected', String(i === index));
        }
    }

    private OnTabKey(event: KeyboardEvent, index: number): void
    {
        const count = this._tabs.length;
        const next = event.key === 'ArrowLeft' ? (index + count - 1) % count : event.key === 'ArrowRight' ? (index + 1) % count
            : event.key === 'Home' ? 0 : event.key === 'End' ? count - 1 : null;
        if (next === null) return;
        event.preventDefault();
        this.Activate(next);
        this._tabs[next].focus();
    }

    private OnShortcut(event: KeyboardEvent): void
    {
        if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing || event.defaultPrevented || event.repeat) return;
        const target = event.target as HTMLElement | null;
        if (target?.isContentEditable || target?.closest?.(StationDeck.Typing)) return;
        const digit = /^Digit([1-5])$/.exec(event.code);
        if (!digit) return;
        event.preventDefault();
        this.Activate(Number(digit[1]) - 1);
    }

    /** Every box keeps its place and proportions on any screen, also under the scaling of the system. */
    private Fit(): void
    {
        const header = document.getElementById('topbar')!.getBoundingClientRect().height;
        const byHeight = (window.innerHeight - header) / StationDeck.DesignHeight;
        const byWidth = window.innerWidth * StationDeck.WidthShare / StationDeck.DesignWidth;
        const scale = Math.max(0.6, Math.min(1.6, byHeight, byWidth));
        document.documentElement.style.setProperty('--ui-scale', scale.toFixed(3));
    }
}
