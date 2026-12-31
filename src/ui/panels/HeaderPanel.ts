import type { CombatFeedbackEntry } from '../../game/combatFeedback';
import { warningText } from '../../game/bridgeWarnings';
import { receiverWarningColor } from '../../render/receiverWarning';
import type { Warp } from '../../sim/clock';
import { identityLabel } from '../../sim/ship/registry';
import type { ShipView } from '../../sim/ship/view';
import { BridgeReportQueue } from '../BridgeReportQueue';
import { clockText } from '../clockText';
import { Dom } from '../Dom';
import type { IPanel } from './IPanel';

export interface IHeaderModel
{
    readonly View: ShipView;
    /** The station sets it: ×60 on NAV and WPN, ×1 at the desks. */
    readonly Rate: Warp;
    readonly Reports: readonly CombatFeedbackEntry[];
    /** The wall clock, ms. */
    readonly Now: number;
}

/**
 * The header beside the stations: the warning, our ship or the last report about it, the clock and its rate, the
 * frame rate. Every readout has a slot of fixed width, so a longer number never moves its neighbours.
 */
export class HeaderPanel implements IPanel<IHeaderModel>
{
    /** A report leaves the place of the ship's name after this time, ms. */
    private static readonly Report_ms = 6000;

    public readonly Box: HTMLElement;
    public readonly Frames: HTMLElement;
    private readonly _warning = Dom.Make('span');
    private readonly _ship = Dom.Make('span', 'callsign');
    private readonly _report = Dom.Make('span');
    private readonly _time = Dom.Make('span');
    private readonly _rate = Dom.Make('span');
    private readonly _queue = new BridgeReportQueue();
    private _shownId = -1;
    private _hideAt = 0;

    public constructor(box: HTMLElement)
    {
        this.Box = box;
        this._warning.id = 'hud-rwr';
        this._warning.setAttribute('role', 'status');
        this._warning.setAttribute('aria-atomic', 'true');
        this._ship.id = 'hud-callsign';
        this._report.id = 'hud-hit';
        this._report.hidden = true;
        this._report.setAttribute('role', 'status');
        const slot = Dom.Make('span', 'callsign-slot');
        slot.append(this._ship, this._report);
        this._time.id = 'hud-time';
        this._rate.id = 'hud-rate';
        this._rate.title = 'Rate of time: ×60 on NAV and WPN, an hour in a minute. ×1 on ENG, COM and MAP';
        this.Frames = Dom.Make('span', 'hud-fps');
        this.Frames.id = 'hud-fps';
        box.append(this._warning, slot, this._time, this._rate, this.Frames);
    }

    public Update({ View: view, Rate: rate, Reports: reports, Now: now }: IHeaderModel): void
    {
        const warning = warningText(view);
        Dom.Text(this._warning, warning);
        if (warning) Dom.Attribute(this._warning, 'style', 'color: ' + receiverWarningColor(view));
        Dom.Text(this._ship, identityLabel(view.identity).toUpperCase());
        Dom.Text(this._time, `T+ ${clockText(view.time)}`);
        Dom.Text(this._rate, `×${rate}`);
        Dom.Attribute(this._rate, 'data-rate', String(rate));

        const report = this._queue.Update(reports, now);
        if (report && report.id !== this._shownId)
        {
            this._shownId = report.id;
            this._hideAt = now + HeaderPanel.Report_ms;
            this._report.hidden = false;
            this._report.dataset.kind = report.kind;
            this._report.dataset.level = report.level;
            this._report.dataset.power = report.power ?? '';
            this._report.textContent = report.text;
            this._report.title = report.text;
        }
        if (!this._report.hidden && now >= this._hideAt) this._report.hidden = true;
    }
}
