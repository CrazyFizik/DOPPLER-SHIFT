import type { ContactSelection } from '../../game/contactSelection';
import { drawSpectrum } from '../../render/spectrum';
import type { ShipView } from '../../sim/ship/view';
import { ContactReadout } from '../ContactReadout';
import { Dom } from '../Dom';
import { Key } from '../Key';
import { SpectrumReadout } from '../models/SpectrumReadout';
import { SpectrumHistory } from '../SpectrumHistory';
import type { IPanel } from './IPanel';
import { PanelBox } from './PanelBox';

export interface ISpectrumModel
{
    readonly View: ShipView;
    readonly Selected: ContactSelection;
    /** The wall clock, ms. */
    readonly Now: number;
    readonly Dark: boolean;
}

/** ESM SPECTRUM on WPN: the emitters of the selected contact, a plot over a short list. */
export class SpectrumPanel implements IPanel<ISpectrumModel>
{
    /** Wall-clock milliseconds between sweeps. The noise floor changes every simulated second and would flicker at ×60. */
    private static readonly Sweep_ms = 1000;

    public readonly Box: HTMLElement;
    private readonly _id = Dom.Make('span');
    private readonly _age = Dom.Make('span');
    private readonly _saved: Key;
    private readonly _canvas = Dom.Make('canvas', 'spectrum-plot');
    private readonly _lines = Dom.Make('ol', 'spectrum-lines');
    private readonly _history = new SpectrumHistory();
    private _showSaved = false;
    private _capturedAt: number | undefined;
    private _html: string | null = null;
    private _drawnAt = -Infinity;
    private _drawnFor = '';

    public constructor()
    {
        const { Box: box, Heading: heading } = PanelBox.Create('spectrum', 'ESM SPECTRUM', 'spectrum-box');
        this.Box = box;
        this._id.id = 'hud-spectrum-id';
        this._age.id = 'hud-spectrum-age';
        this._age.title = 'Age of the saved spectrum in ship time';
        this._saved = Key.Create({ Id: 'hud-spectrum-history', Shortcut: '0', Label: 'HIST', Tip: 'Show the snapshot with the strongest recorded peak and its age. Press again for live readings.' });
        const header = Dom.Make('header');
        header.append(heading, this._id, this._age, this._saved.Button);
        this._canvas.setAttribute('role', 'img');
        this._canvas.setAttribute('aria-label', 'Emissions intercepted from the selected contact, by frequency');
        this._canvas.title = 'Frequency across, level up. Dashes mark old readings. Short bars hold peak EQ levels. Hover an EQ row for possible equipment. HIST shows one saved frame.';
        this._lines.setAttribute('aria-label', 'Intercepted emitters, lowest frequency first');
        box.append(header, this._canvas, this._lines);
    }

    public ToggleHistory(): void
    {
        this._showSaved = !this._showSaved;
        this._drawnAt = -Infinity;
    }

    /** Every frame, on every station: a saved spectrum must not depend on the station that the captain looks at. */
    public Observe(view: ShipView): void
    {
        this._history.Observe(view);
    }

    public Update({ View: view, Selected: selected, Now: now, Dark: dark }: ISpectrumModel): void
    {
        this._saved.Show({ Enabled: !dark, Lit: this._showSaved, Lamp: null });
        const track = selected?.kind === 'track' ? view.tracks.find(candidate => candidate.number === selected.number) : undefined;
        // Clear a private frame at once on a merge, even when the visible number stays the same.
        const subject = `${selected?.kind}:${selected?.number}:${selected?.reference}:${track?.reference}:${track?.unresolvedBearing}:${view.power}:${view.esmAvailable}`;
        if (subject !== this._drawnFor || now - this._drawnAt >= SpectrumPanel.Sweep_ms)
        {
            const spectrum = SpectrumReadout.Read(view, selected, this._showSaved ? this._history : undefined);
            this._capturedAt = spectrum.capturedAt;
            drawSpectrum(this._canvas, spectrum.peaks, spectrum.capturedAt ?? view.time, spectrum.message, spectrum.listening, spectrum.peakSnr);
            Dom.Text(this._id, spectrum.id);
            if (this._html !== spectrum.html)
            {
                this._lines.innerHTML = spectrum.html;
                this._html = spectrum.html;
            }
            this._drawnFor = subject;
            this._drawnAt = now;
        }
        Dom.Text(this._age, this._capturedAt === undefined ? '' : ContactReadout.Duration(view.time - this._capturedAt));
    }
}
