import './pursuitRange.css';

/** The NAV plot can read the draft while the existing order remains in force. */
export class PursuitRange
{
    private readonly _dialog = document.createElement('dialog');
    private readonly _title = document.createElement('h2');
    private readonly _input = document.createElement('input');
    private readonly _hint = document.createElement('p');
    private readonly _accept = document.createElement('button');
    private readonly _cancel = document.createElement('button');
    private _track: number | null = null;
    private _reference?: number;
    private _minimum = 0;
    private _confirm?: (km: number) => void;

    public constructor(private readonly _button: HTMLButtonElement)
    {
        _button.setAttribute('aria-haspopup', 'dialog');
        this._dialog.className = 'pursuit-range';
        this._title.id = 'pursuit-range-title';
        this._dialog.setAttribute('aria-labelledby', this._title.id);
        const label = document.createElement('label');
        this._input.inputMode = 'numeric';
        this._input.autocomplete = 'off';
        this._hint.id = 'pursuit-range-hint';
        this._input.setAttribute('aria-describedby', this._hint.id);
        label.append('RANGE (km)', this._input);
        this._accept.innerHTML = 'CONFIRM <kbd aria-hidden="true">Enter</kbd>';
        this._accept.setAttribute('aria-keyshortcuts', 'Enter');
        this._cancel.innerHTML = 'CANCEL <kbd aria-hidden="true">Esc</kbd>';
        this._cancel.setAttribute('aria-keyshortcuts', 'Escape');
        const actions = document.createElement('footer');
        actions.append(this._accept, this._cancel);
        this._dialog.append(this._title, label, this._hint, actions);
        document.body.append(this._dialog);
        this._input.addEventListener('input', () => this.Validate());
        this._accept.addEventListener('click', () => this.Commit());
        this._cancel.addEventListener('click', () => this.Close());
        this._dialog.addEventListener('keydown', event => this.OnKey(event));
        this._dialog.addEventListener('cancel', event =>
        {
            event.preventDefault();
            this.Close();
        });
    }

    public get Track(): number | null { return this._track; }

    public Matches(number: number, reference?: number): boolean
    {
        return this._track === number && this._reference === reference;
    }

    public get Preview(): number | null
    {
        if (this._track === null || !/^\d+$/.test(this._input.value)) return null;
        const km = Number(this._input.value);
        return Number.isSafeInteger(km) && km >= this._minimum ? km : null;
    }

    public Open(track: number, initial_km: number, min_km: number, confirm: (km: number) => void, reference?: number): void
    {
        this._track = track;
        this._reference = reference;
        this._confirm = confirm;
        this._minimum = Math.ceil(min_km);
        this._title.textContent = 'PURSUE T' + String(track).padStart(2, '0');
        this._input.value = String(Math.max(this._minimum, Math.round(initial_km)));
        this._hint.textContent = 'Minimum ' + this._minimum + ' km · whole numbers only';
        this.Validate();
        if (!this._dialog.open) this._dialog.showModal();
        this.Place();
        window.addEventListener('resize', this.Place);
        this._input.focus();
        this._input.select();
    }

    public Close(): void
    {
        if (this._track === null) return;
        this._track = null;
        this._reference = undefined;
        this._confirm = undefined;
        window.removeEventListener('resize', this.Place);
        this._dialog.close();
        // Return keyboard commands to NAV. Space on the launcher would reopen the editor.
        this._button.closest<HTMLElement>('[role="tabpanel"]')?.focus({ preventScroll: true });
    }

    private Validate(): void
    {
        this._accept.disabled = this.Preview === null;
        this._input.setAttribute('aria-invalid', String(this._accept.disabled));
    }

    private Commit(): void
    {
        const km = this.Preview;
        if (km === null) return;
        const confirm = this._confirm;
        this.Close();
        confirm?.(km);
    }

    private OnKey(event: KeyboardEvent): void
    {
        event.stopPropagation();
        if (event.isComposing || event.ctrlKey || event.altKey || event.metaKey) return;
        if (event.key === 'Escape')
        {
            event.preventDefault();
            this.Close();
        }
        else if (event.key === 'Enter' && event.target === this._input)
        {
            event.preventDefault();
            if (!event.repeat) this.Commit();
        }
        else if (event.key === 'Tab')
        {
            const edge = event.shiftKey ? this._input : this._cancel;
            if (event.target !== edge) return;
            event.preventDefault();
            (event.shiftKey ? this._cancel : this._input).focus();
        }
    }

    private readonly Place = (): void =>
    {
        const anchor = this._button.getBoundingClientRect();
        const { width, height } = this._dialog.getBoundingClientRect();
        const gap = 8;
        const top = anchor.bottom + gap + height <= window.innerHeight - gap ? anchor.bottom + gap : anchor.top - gap - height;
        this._dialog.style.left = Math.max(gap, Math.min(anchor.left, window.innerWidth - width - gap)) + 'px';
        this._dialog.style.top = Math.max(gap, Math.min(top, window.innerHeight - height - gap)) + 'px';
    };
}
