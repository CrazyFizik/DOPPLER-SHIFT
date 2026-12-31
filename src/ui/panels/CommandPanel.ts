import { eCeresRequest, eDuty } from '../../game/ceres/enums';
import { CERES } from '../../game/ceres/tuning';
import { eRadioCall, eServiceKind } from '../../game/enums';
import { nearBase, netReport } from '../../game/sector';
import { Dom } from '../Dom';
import { Key } from '../Key';
import type { IComRun } from '../models/IComRun';
import type { IPanel } from './IPanel';
import { PanelBox } from './PanelBox';

export interface ICommandModel
{
    readonly Run: IComRun;
    /** The track selected on the bridge: CONTACT and LOST report this one. */
    readonly Track: number | null;
}

export interface ICommandOrders
{
    Ask(request: eCeresRequest): void;
    Service(kind: eServiceKind): void;
    Report(call: eRadioCall): void;
}

/** FLEET COMMAND: what we can ask of it and what we can tell it. A key without anything to say is grey. */
export class CommandPanel implements IPanel<ICommandModel>
{
    private static readonly Requests: readonly (readonly [eCeresRequest, string, string])[] = [
        [eCeresRequest.Nearby, 'NEARBY', `Request a local duty ${CERES.localRange.map(km => km.toLocaleString('en-US')).join('–')} km away.`],
        [eCeresRequest.Retask, 'RETASK', 'Request a different objective. The current order stands until relieved.'],
        [eCeresRequest.Support, 'SUPPORT', 'Ask for another group on a recent contact.'],
        [eCeresRequest.Withdraw, 'WITHDRAW', 'Request permission to withdraw for service.'],
    ];
    private static readonly Services: readonly (readonly [eServiceKind, string, string])[] = [
        [eServiceKind.Supply, 'SUPPLY', 'Meet a supply tender at the fixed SUPPLY RV on NAV. Hold within 500 km below 0.3 km/s. Costs 2 CR and one supply lot.'],
        [eServiceKind.Repair, 'REPAIR', 'Meet a repair tender at the fixed REPAIR RV on NAV. Hold within 500 km below 0.3 km/s. Costs 2 CR and one supply lot.'],
    ];
    /** The calls that AI captains make to their commander. */
    private static readonly Reports: readonly (readonly [eRadioCall, string, string])[] = [
        [eRadioCall.Contact, 'CONTACT', 'Report the position of the selected contact to Fleet Command.'],
        [eRadioCall.Lost, 'LOST', 'Report the selected contact lost at its last position.'],
        [eRadioCall.Complete, 'COMPLETE', 'Submit evidence of the completed watch to Fleet Command.'],
        [eRadioCall.Ready, 'READY', 'Report ready for tasking: ask Fleet Command for an order.'],
        [eRadioCall.Damage, 'DAMAGE', 'Report hull damage.'],
        [eRadioCall.Winchester, 'WINCHESTER', 'Report no torpedoes left aboard.'],
    ];

    public readonly Box: HTMLElement;
    private readonly _requests = new Map<eCeresRequest, Key>();
    private readonly _services = new Map<eServiceKind, Key>();
    private readonly _reports = new Map<eRadioCall, Key>();

    public constructor(orders: ICommandOrders)
    {
        this.Box = PanelBox.Create('command', 'FLEET COMMAND').Box;
        const requests = this.Group('REQUESTS');
        for (const [request, label, tip] of CommandPanel.Requests) this._requests.set(request, CommandPanel.Add(requests, label, tip, () => orders.Ask(request)));
        for (const [kind, label, tip] of CommandPanel.Services) this._services.set(kind, CommandPanel.Add(requests, label, tip, () => orders.Service(kind)));
        const reports = this.Group('REPORTS');
        for (const [call, label, tip] of CommandPanel.Reports) this._reports.set(call, CommandPanel.Add(reports, label, tip, () => orders.Report(call)));
    }

    public Update({ Run: run, Track: track }: ICommandModel): void
    {
        const linked = run.ceres.Connected && !run.over;
        const closed = run.over || run.duel.player.Destroyed;
        const order = run.ceres.Current;
        for (const [request, key] of this._requests)
        {
            const retask = request === eCeresRequest.Retask || request === eCeresRequest.Nearby;
            key.Show({ Enabled: linked && !(retask && order.Duty === eDuty.Return), Lit: null, Lamp: null, State: '' });
        }
        for (const [kind, key] of this._services)
        {
            const underway = !!run.services[kind];
            key.Show({ Enabled: !closed && !underway && !nearBase(run) && linked, Lit: underway, Lamp: null, State: underway ? 'SENT' : '' });
        }
        const complete = order.CanComplete && order.Duty !== eDuty.Depart;
        const number = track === null ? '' : 'T' + String(track).padStart(2, '0');
        for (const [call, key] of this._reports)
        {
            const about = call === eRadioCall.Contact || call === eRadioCall.Lost;
            const enabled = linked && (call !== eRadioCall.Complete || complete) && netReport(run, call, track) !== null;
            key.Show({ Enabled: enabled, Lit: null, Lamp: null, State: about ? number : '' });
            // The order is done: this is the one key that moves the run on.
            Dom.Class(key.Button, 'can-report', enabled && call === eRadioCall.Complete);
        }
    }

    private Group(title: string): HTMLElement
    {
        const heading = Dom.Make('h3', 'key-group', title);
        heading.id = 'keys-' + title.toLowerCase();
        const keys = Dom.Make('div', 'deck-keys com-keys');
        keys.setAttribute('role', 'group');
        keys.setAttribute('aria-labelledby', heading.id);
        this.Box.append(heading, keys);
        return keys;
    }

    private static Add(group: HTMLElement, label: string, tip: string, press: () => void): Key
    {
        const key = Key.Create({ Label: label, State: true, Tip: tip });
        key.Button.addEventListener('click', press);
        group.append(key.Button);
        return key;
    }
}
