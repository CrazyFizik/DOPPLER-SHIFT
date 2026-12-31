import { eCeresRequest, eDuty } from '../game/ceres/enums';
import { CERES } from '../game/ceres/tuning';
import { ShipRating } from '../sim/ai/ShipRating';
import { eSide } from '../sim/ship/enums';
import { sideNames } from '../sim/factions';
import type { SectorRun } from '../game/sector';
import type { CeresSector } from '../game/ceres/CeresSector';

/** Persistent current orders stay readable when the captain opens an older dispatch. */
export class CeresPanel
{
    private readonly _active: HTMLElement;
    private readonly _registry: HTMLElement;
    private readonly _requests: HTMLButtonElement[] = [];
    private _index = '';
    private _run: SectorRun | null = null;

    public constructor(root: HTMLElement, chart: () => void, plot: () => void)
    {
        this._active = document.createElement('section');
        this._active.className = 'instrument ceres-order';
        this._active.innerHTML = `
            <h2 class="section"><span id="ceres-serial"></span><strong id="ceres-link"></strong></h2>
            <div class="ceres-head">
                <h3 id="ceres-title"></h3>
                <div class="ceres-actions">
                    <button type="button" id="comm-plot">PLOT ON NAV</button>
                    <button type="button" id="comm-chart">SHOW ON MAP</button>
                </div>
            </div>
            <p id="ceres-purpose"></p>
            <p id="ceres-instruction"></p>
            <p id="ceres-alert" hidden></p>
            <div class="ceres-status"><span id="ceres-range"></span><span id="ceres-proof"></span></div>
            <progress id="ceres-watch" max="${CERES.watch}" value="0" aria-label="Time on watch"></progress>`;
        this._active.querySelector<HTMLButtonElement>('#comm-chart')!.onclick = chart;
        this._active.querySelector<HTMLButtonElement>('#comm-plot')!.onclick = plot;
        this._registry = document.createElement('section');
        this._registry.className = 'instrument ceres-registry';
        this._registry.innerHTML = `<h2 class="section">PORT REGISTRY <small>ACTIVE SAILINGS</small></h2>
            <div id="ceres-sailings"></div><p id="ceres-treasury"></p>`;
        const reader = root.querySelector('.comm-reader')!;
        reader.before(this._active);
        reader.after(this._registry);
        const grid = root.querySelector('.comm-requests')!;
        const local = CERES.localRange.map(km => km.toLocaleString('en-US')).join('–');
        const requests = [
            [eCeresRequest.Nearby, 'NEARBY', 'Request a local duty ' + local + ' km away.'],
            [eCeresRequest.Retask, 'RETASK', 'Request a different objective. The current order stands until relieved.'],
            [eCeresRequest.Support, 'SUPPORT', 'Ask for another group on a recent contact.'],
            [eCeresRequest.Withdraw, 'WITHDRAW', 'Request permission to withdraw for service.'],
        ] as const;
        for (const [request, label, tip] of requests)
        {
            const key = document.createElement('button');
            key.type = 'button';
            key.title = tip;
            key.textContent = label;
            key.onclick = () => this._run?.ceres?.Request(request);
            key.hidden = true;
            key.dataset.request = request;
            this._requests.push(key);
        }
        grid.prepend(...this._requests);
        this._active.hidden = this._registry.hidden = true;
    }

    private Label(id: string, value: string): void
    {
        const element = document.getElementById(id)!;
        if (element.textContent !== value) element.textContent = value;
    }

    private Timetable(sector: CeresSector, linked: boolean, time: number): void
    {
        const ships = sector.Sailings;
        const key = linked + '/' + ships.map(s => s.Id + '-' + sector.Certificate(s.Id)
            + '-' + sector.CanDivert(s.Id) + '-' + (time > s.Due)).join();
        if (this._index === key) return;
        this._index = key;
        const board = document.getElementById('ceres-sailings')!;
        board.replaceChildren();
        if (ships.length === 0) board.textContent = linked ? 'NO CURRENT SAILINGS' : 'REGISTRY LINK LOST';
        for (const sailing of ships)
        {
            const from = sector.Chart.Map.bases[sailing.From];
            const to = sector.Chart.Map.bases[sailing.To];
            const row = document.createElement('div');
            const name = document.createElement('span');
            name.title = sailing.Name;
            name.textContent = '#' + sailing.Id + '  ' + sailing.Name.split(' ')[0].toUpperCase();
            const line = document.createElement('span');
            line.textContent = from.name.toUpperCase() + ' → ' + to.name.toUpperCase() + (time > sailing.Due ? ' / LATE' : '');
            const status = document.createElement('strong');
            const side = sector.Certificate(sailing.Id);
            status.textContent = side === null ? 'SEALED' : side === eSide.Neutral ? 'CIVIL' : sideNames(side).label;
            status.dataset.flag = side ?? '';
            const key = document.createElement('button');
            key.type = 'button';
            key.textContent = side === null ? 'VERIFY' : side === eSide.Red ? 'DIVERT' : 'FILED';
            key.disabled = side !== null && !sector.CanDivert(sailing.Id);
            key.title = side === null ? 'Ask port control to verify this cargo.'
                : side === eSide.Red ? 'Confirmed military charter. Divert a nearby unprotected passage.'
                    : 'Protected traffic';
            key.onclick = () =>
            {
                if (side === null) sector.Request(eCeresRequest.Verify, sailing.Id);
                else sector.Divert(sailing.Id);
            };
            row.append(name, line, status, key);
            board.append(row);
        }
    }

    public Update(run: SectorRun, time: number): void
    {
        if (!run.ceres) return;
        const sector = run.ceres;
        const current = sector.Current;
        const offer = current.Offer;
        const ship = run.duel.player;
        const linked = sector.Connected && !run.over;
        const range = current.Range(ship.helm.s.pos);
        const departure = current.Duty === eDuty.Depart;
        const watch = !departure && current.Duty !== eDuty.Return && current.Duty !== eDuty.Interdict;
        this._run = run;
        this._active.hidden = this._registry.hidden = false;
        for (const key of this._requests)
        {
            if (key.hidden) key.hidden = false;
            const retask = key.dataset.request === eCeresRequest.Retask || key.dataset.request === eCeresRequest.Nearby;
            key.disabled = !linked || retask && current.Duty === eDuty.Return;
        }
        this.Label('ceres-link', linked ? sideNames(eSide.Blue).label + ' NET / LINKED' : 'NET OFFLINE');
        this.Label('ceres-serial', 'STANDING ORDER  /  ' + current.Id);
        this.Label('ceres-title', current.Title);
        this.Label('ceres-purpose', offer.Reason);
        this.Label('ceres-instruction', current.Detail);
        const zone = linked ? sector.AlliedFix : null;
        const gap = zone ? Math.hypot(zone.Point.x - ship.helm.s.pos.x, zone.Point.y - ship.helm.s.pos.y) : Infinity;
        const alert = this._active.querySelector<HTMLElement>('#ceres-alert')!;
        alert.hidden = departure || current.Duty === eDuty.Return || current.CanComplete || gap > CERES.localRange[1];
        if (zone && !alert.hidden)
        {
            const km = Math.round(gap).toLocaleString('en-US');
            const age = Math.floor((time - zone.Time) / 60);
            const response = sector.AlliedOrders.some(o => o.Offer.Cause === zone.Cause);
            const relevant = current.Covers(zone.Point)
                || Math.hypot(zone.Point.x - offer.Point.x, zone.Point.y - offer.Point.y) <= CERES.area * 2;
            this.Label('ceres-alert', 'FLEET CONTACT / ' + km + ' KM TO FIX / ' + age
                + ' MIN AGO.' + (response ? ' SUPPORT ASSIGNED.' : relevant ? ' CONTINUE ALONE OR REQUEST SUPPORT.' : ''));
        }
        const waiting = current.Duty === eDuty.Escort && !current.Met;
        const visit = waiting ? sector.Sailings.find(s => s.Id === offer.Voyage) : null;
        const mins = visit ? Math.ceil(((offer.MeetAt ?? visit.Crosses) - time) / 60) : 0;
        const status = visit ? (mins > 0 ? 'MEET IN ' + Math.floor(mins / 60) + 'H ' + mins % 60 + 'M' : 'AWAIT CARRIER') : '';
        const yard = sector.Service(time);
        const funds = sector.Market.Balance(eSide.Blue);
        const refit = yard ? yard.Name.toUpperCase() + ' / ' + (yard.Stock === 0 ? 'AWAITING STORES'
            : linked && funds < CERES.serviceCost ? 'AWAITING CREDIT'
                : Math.floor(yard.Seconds / 60) + ' / ' + (CERES.serviceSeconds / 60) + ' MIN') : '';
        const proof = departure ? current.CanComplete ? 'AWAITING LINK' : 'OUTBOUND' : current.CanComplete ? 'READY TO REPORT' : watch ? (status ? status + ' / ' : 'WATCH  ') + Math.floor(Math.min(current.Watch, current.Seconds) / 60)
            + ' / ' + (current.Watch / 60) + ' MIN' : current.Duty === eDuty.Return ? refit || 'BERTH / 30 MIN' : 'BILL ' + offer.Voyage;
        const enRoute = !current.CanComplete && range > offer.Radius && current.Seconds === 0 && current.RangeAtIssue > offer.Radius;
        const approach = Math.floor(100 * current.Approach(ship.helm.s.pos));
        const underway = current.Covers(ship.helm.s.pos) && !departure ? 'ON SURVEY ROAD' : 'TRANSIT';
        const phase = departure ? 'GATE' : status || underway;
        this.Label('ceres-proof', enRoute ? phase + '  ' + approach + '%' : proof);
        this.Label('ceres-range', (range <= offer.Radius ? 'INSIDE' : Math.round(range).toLocaleString('en-US') + ' KM')
            + '  /  R ' + offer.Radius.toLocaleString('en-US') + ' KM');
        const bar = document.getElementById('ceres-watch') as HTMLProgressElement;
        const servicing = current.Duty === eDuty.Return && !!yard;
        bar.hidden = !enRoute && !watch && !servicing;
        const maximum = enRoute ? 100 : servicing ? CERES.serviceSeconds : current.Watch;
        const description = enRoute ? 'Approach' : servicing ? 'Refit' : 'Time on watch';
        if (bar.getAttribute('aria-label') !== description) bar.setAttribute('aria-label', description);
        if (bar.max !== maximum) bar.max = maximum;
        const value = enRoute ? approach : servicing ? yard.Seconds : current.CanComplete ? current.Watch : Math.min(current.Seconds, current.Watch);
        if (bar.value !== value) bar.value = value;
        const depot = sector.Depot(ship);
        const info = yard ? refit : depot.name.toUpperCase() + ' ' + sector.Market.Stock(depot.id) + ' LOTS';
        const ledger = linked ? 'FLEET ' + funds + ' CR  /  ' + info + '  /  REFIT ' + CERES.serviceCost
            + ' CR + 1 LOT' : refit || 'NO LEDGER LINK';
        this.Label('ceres-treasury', (run.docked ? 'ALONGSIDE  /  ' : '') + 'F11 RATING ' + ShipRating.Available(ship) + ' / ' + ledger);
        this.Timetable(sector, linked, time);
    }
}
