import { Astrogation, type CoursePreview, type RoutePreview } from '../game/ceres/Astrogation';
import type { CeresSector } from '../game/ceres/CeresSector';
import type { SectorRun } from '../game/sector';
import { eDuty } from '../game/ceres/enums';
import { CERES } from '../game/ceres/tuning';
import { AstroPlot } from '../render/AstroPlot';
import { createWheelSteps, type ZoomDirection } from '../render/camera';
import { eSide } from '../sim/ship/enums';
import { powerAvailable } from '../sim/ship/units';
import type { Vec2 } from '../sim/vec';

/** Strategic chart and the NAV confirmation strip. Neither owns a simulation clock. */
export class AstroStation
{
    private readonly _plot: AstroPlot;
    private readonly _nav: Astrogation;
    private readonly _strip: HTMLElement;
    private readonly _root: HTMLElement;
    private readonly _canvas: HTMLCanvasElement;
    private readonly _ports: HTMLButtonElement[] = [];
    private readonly _confirm: HTMLButtonElement;
    private readonly _transfer: HTMLButtonElement;
    private readonly _summary: HTMLElement;
    private _board = '';

    private _draft: readonly Vec2[] = [];
    private _gate: Vec2 | null = null;

    public get Draft(): readonly Vec2[] { return this._draft; }

    public constructor(private readonly _run: SectorRun & { ceres: CeresSector }, private readonly _show: (id: string) => void,
        private readonly _viewRadius: () => number)
    {
        this._nav = new Astrogation(_run);
        this._root = document.getElementById('station-astrogation')!;
        this._root.innerHTML = `
            <section class="astro-chart">
                <header>
                    <h2>1 CERES <small> / ASTROGATION</small></h2>
                    <span class="astro-width"><small>WIDTH</small> <span id="astro-scale"></span></span>
                    <button type="button" id="astro-fit">SECTOR</button>
                    <button type="button" id="astro-orbits">ORBITS</button>
                    <button type="button" id="astro-out" data-key="-" aria-label="Zoom chart out" aria-keyshortcuts="-">−</button>
                    <button type="button" id="astro-in" data-key="+" aria-label="Zoom chart in" aria-keyshortcuts="Plus =">+</button>
                </header>
                <canvas id="astro-map" aria-label="Ceres, station orbits and public shipping routes"
                    aria-description="Select with the left button. Plot with the right button. Hold Shift and right-click to append. Drag to pan. Scroll to zoom."></canvas>
                <footer><span>◯ ORDER</span><span>◇ DRAFT</span><span>┄ LANE</span><span>━ BOOKED</span><span>◌ ALLIED</span></footer>
            </section>
            <aside class="astro-rail">
                <section class="instrument">
                    <h2 class="section">SELECTION <small>FROM F11</small></h2>
                    <h3 id="astro-name"></h3>
                    <p id="astro-xy"></p>
                    <p id="astro-eta"></p>
                    <p id="astro-budget"></p>
                    <div id="astro-actions">
                        <button type="button" id="astro-set" title="Start a new course at the selected mark">SET <small>RMB</small></button>
                        <button type="button" id="astro-add" title="Append the selected mark to the route">ADD <small>SHIFT + RMB</small></button>
                    </div>
                    <div id="astro-route" hidden>
                        <div class="astro-edit">
                            <strong id="astro-count"></strong>
                            <button type="button" id="astro-undo">UNDO</button>
                            <button type="button" id="astro-clear">CLEAR</button>
                        </div>
                        <ol id="astro-waypoints" aria-label="Route waypoints"></ol>
                        <p id="astro-total"></p>
                    </div>
                    <button type="button" class="astro-primary" id="astro-transfer">SEND TO NAV →</button>
                </section>
                <div class="astro-directory">
                    <section class="instrument">
                        <h2 class="section">STANDING ORDER</h2>
                        <button type="button" id="astro-duty"></button>
                        <p id="astro-reason"></p>
                    </section>
                    <section class="instrument">
                        <h2 class="section">STATIONS <small>SUPPLY LOTS</small></h2>
                        <div id="astro-ports"></div>
                        <p id="astro-net"></p>
                    </section>
                    <section class="instrument">
                        <h2 class="section">CROSSINGS <small>SHIP TIME</small></h2>
                        <div id="astro-board"></div>
                    </section>
                </div>
            </aside>`;
        this._canvas = this.Find<HTMLCanvasElement>('astro-map');
        this._plot = new AstroPlot(this._canvas, _run.ceres);
        this._transfer = this.Find<HTMLButtonElement>('astro-transfer');
        this._transfer.onclick = () =>
        {
            if (!this._nav.Transfer()) return;
            this._show('station-navigation');
            this.UpdateDraft();
        };
        this.Find('astro-set').onclick = () => this._nav.Plot(false);
        this.Find('astro-add').onclick = () => this._nav.Plot(true);
        this.Find('astro-undo').onclick = () => this._nav.Undo();
        this.Find('astro-clear').onclick = () => this._nav.Clear();
        this.Find('astro-duty').onclick = () => this._nav.SelectOrder();
        this.Find('astro-fit').onclick = () => this._plot.View.Reset(false);
        this.Find('astro-orbits').onclick = () => this._plot.View.Reset(true);
        this.Find('astro-out').onclick = () => this.Zoom('out');
        this.Find('astro-in').onclick = () => this.Zoom('in');
        for (const base of _run.map.bases)
        {
            const key = document.createElement('button');
            key.type = 'button';
            key.dataset.flag = base.side;
            key.onclick = () => this._nav.SelectPort(base.id);
            const name = document.createElement('span');
            name.textContent = base.name.toUpperCase();
            key.append(name, document.createElement('small'), document.createElement('strong'));
            this._ports.push(key);
            this.Find('astro-ports').append(key);
        }
        this._strip = document.createElement('section');
        this._strip.hidden = true;
        this._strip.id = 'nav-draft';
        this._strip.innerHTML = `<span></span>
            <div class="ceres-actions">
                <button type="button" id="nav-accept">CONFIRM GO TO</button>
                <button type="button" id="nav-cancel">CANCEL</button>
            </div>`;
        this._summary = this._strip.querySelector('span')!;
        document.getElementById('plot-tools')!.after(this._strip);
        this._confirm = this._strip.querySelector<HTMLButtonElement>('#nav-accept')!;
        this._confirm.onclick = () =>
        {
            this._nav.Confirm(this._viewRadius());
            this.UpdateDraft();
        };
        this._strip.querySelector<HTMLButtonElement>('#nav-cancel')!.onclick = () => this.Cancel();
        this.AttachChart();
    }

    private Find<T extends HTMLElement = HTMLElement>(id: string): T
    {
        return this._root.querySelector<T>('#' + id)!;
    }

    private AttachChart(): void
    {
        const canvas = this._canvas;
        let pointer: Vec2 | null = null;
        let moved = false;
        let append = false;
        canvas.oncontextmenu = e => e.preventDefault();
        canvas.onpointerdown = e =>
        {
            if (!e.isPrimary || e.button < 0 || e.button > 2) return;
            append = e.shiftKey;
            canvas.setPointerCapture(e.pointerId);
            pointer = { x: e.offsetX, y: e.offsetY };
            moved = false;
        };
        canvas.onpointermove = e =>
        {
            if (!pointer || !e.isPrimary) return;
            const dx = e.offsetX - pointer.x;
            const dy = e.offsetY - pointer.y;
            if (!moved && Math.hypot(dx, dy) < 4) return;
            moved = true;
            this._plot.View.Pan(dx, dy);
            pointer = { x: e.offsetX, y: e.offsetY };
        };
        canvas.onpointercancel = () => { pointer = null; };
        canvas.onpointerup = e =>
        {
            if (!pointer || !e.isPrimary) return;
            pointer = null;
            if (moved || e.button === 1) return;
            const p = { x: e.offsetX, y: e.offsetY };
            const mark = this._plot.Pick(p);
            if (mark?.Port !== undefined) this._nav.SelectPort(mark.Port);
            else if (mark?.Order === this._run.ceres.Current.Id) this._nav.SelectOrder();
            else if (mark?.Order !== undefined)
            {
                if (!this._nav.SelectPost(mark.Order)) return;
            }
            else if (mark?.Bill !== undefined)
            {
                if (!this._nav.SelectSailing(mark.Bill)) return;
            }
            else if (mark?.Fix) this._nav.SelectPoint(mark.Fix, 'REPORTED FIX');
            else this._nav.SelectPoint(this._plot.View.World(p));
            if (e.button === 2) this._nav.Plot(append || e.shiftKey);
        };
        const wheel = createWheelSteps();
        canvas.onwheel = e =>
        {
            e.preventDefault();
            const step = wheel(e);
            if (step) this._plot.View.Zoom(step < 0 ? 'in' : 'out', { x: e.offsetX, y: e.offsetY });
        };
    }

    public Zoom(direction: ZoomDirection): void { this._plot.View.Zoom(direction); }

    public PlotOrder(): void
    {
        this._nav.TransferOrder();
        this._show('station-navigation');
        this.UpdateDraft();
    }

    public ShowOrder(): void
    {
        this._nav.SelectOrder();
        this._root.querySelector('.astro-rail')!.scrollTop = 0;
        this._root.querySelector('.astro-directory')!.scrollTop = 0;
        this._show('station-astrogation');
        this._plot.View.Reset(false);
    }

    public Cancel(): void
    {
        this._nav.Cancel();
        this._draft = [];
        this._strip.hidden = true;
    }

    private Distance(mark: CoursePreview): string
    {
        const range = Math.round(mark.Distance).toLocaleString('en-US') + ' km';
        if (!Number.isFinite(mark.Seconds)) return range + ' / DRIVE OFFLINE';
        const duration = Math.floor(mark.Seconds / 3600) + 'h ' + Math.floor(mark.Seconds % 3600 / 60) + 'm';
        return range + ' / ~' + duration + (mark.Lead ? ' / LEAD' : '');
    }

    public UpdateDraft(): void
    {
        const own = this._run.duel.player;
        const current = this._run.ceres.Current;
        if (current.Duty === eDuty.Depart) this._gate = current.Offer.Point;
        else if (this._gate)
        {
            // Offer the next leg only to a captain flying the single outbound mark.
            // Other drafts, manual legs and multi-point routes stay untouched.
            const route = own.helm.route;
            const target = route?.points.length === 1 ? route.points[0] : null;
            if (current.Offer.From && target && target.x === this._gate.x && target.y === this._gate.y
                && !this._nav.Pending && !this._nav.Plotted) this._nav.TransferOrder();
            this._gate = null;
        }
        const mark = this._nav.Pending;
        this._strip.hidden = !mark || this._run.over || own.weapons.destroyed || !powerAvailable(own.units);
        this._draft = mark && !mark.Stale ? mark.Points.map(p => p.Point) : [];
        if (!mark) return;
        this._confirm.disabled = !this._nav.CanConfirm;
        const many = mark.Points.length > 1;
        const action = many ? 'CONFIRM ROUTE' : 'CONFIRM GO TO';
        if (this._confirm.textContent !== action) this._confirm.textContent = action;
        const issue = mark.Points.findIndex(p => p.Stale);
        const blocked = issue < 0 ? 'NAV OFFLINE' : (many ? 'POINT ' + (issue + 1) + ' / ' : '')
            + (mark.Points[issue].Bill ? 'SAILING CLOSED' : 'ORDER SUPERSEDED');
        const status = this._confirm.disabled ? blocked : this.Distance(mark) + (mark.Short ? ' / LOW RESERVE' : '');
        const route = many ? mark.Points.length + ' PTS → ' : '';
        const line = 'DRAFT  /  ' + route + mark.Label + '  ·  ' + status;
        if (this._summary.textContent !== line) this._summary.textContent = line;
    }

    private UpdateRoute(plan: RoutePreview | null): void
    {
        this.Find('astro-route').hidden = !plan;
        const label = plan ? 'SEND ROUTE TO NAV →' : 'SEND TO NAV →';
        if (this._transfer.textContent !== label) this._transfer.textContent = label;
        if (!plan) return;
        const points = this.Find('astro-waypoints');
        while (points.childElementCount > plan.Points.length) points.lastElementChild!.remove();
        const grow = points.childElementCount < plan.Points.length;
        for (const [i, mark] of plan.Points.entries())
        {
            let row = points.children[i] as HTMLLIElement | undefined;
            if (!row)
            {
                row = document.createElement('li');
                const select = document.createElement('button');
                select.type = 'button';
                select.onclick = () => this._nav.SelectWaypoint(i);
                const remove = document.createElement('button');
                remove.type = 'button';
                remove.setAttribute('aria-label', 'Remove waypoint ' + (i + 1));
                remove.title = 'Remove waypoint ' + (i + 1);
                remove.textContent = '×';
                remove.onclick = () => this._nav.Remove(i);
                row.append(select, remove);
                points.append(row);
            }
            const location = Math.round(mark.Point.x) + ', ' + Math.round(mark.Point.y);
            const name = mark.Label === 'CHART FIX' ? location : mark.Label;
            const title = (i + 1) + '  ' + (mark.Stale ? 'CLOSED / ' : '') + name;
            const key = row.children[0] as HTMLButtonElement;
            if (key.textContent !== title) key.textContent = title;
            key.title = name + ' / ' + this.Distance(mark);
            row.classList.toggle('caution', mark.Stale);
        }
        if (grow) points.scrollTop = points.scrollHeight;
        const head = this.Find('astro-count');
        const count = 'ROUTE / ' + plan.Points.length;
        if (head.textContent !== count) head.textContent = count;
        const total = this.Find('astro-total');
        const message = plan.Stale ? 'REMOVE CLOSED WAYPOINT' : this.Distance(plan) + ' · ' + plan.DeltaV.toFixed(1)
            + ' km/s Δv' + (plan.Short ? ' / LOW RESERVE' : '');
        if (total.textContent !== message) total.textContent = message;
        total.classList.toggle('caution', plan.Short || plan.Stale);
    }

    public Update(time: number): void
    {
        const sector = this._run.ceres;
        const ship = this._run.duel.player;
        const powered = powerAvailable(ship.units);
        this._canvas.style.visibility = powered ? 'visible' : 'hidden';
        const preview = this._nav.Selected;
        const plan = this._nav.Plotted;
        const offline = !powered || this._run.over || ship.weapons.destroyed;
        this._transfer.disabled = offline || (plan ?? preview).Stale;
        this.Find<HTMLButtonElement>('astro-set').disabled = offline || preview.Stale;
        this.Find<HTMLButtonElement>('astro-add').disabled = offline || preview.Stale;
        this.UpdateRoute(plan);
        const live = ship.helm.route;
        if (powered) this._plot.Draw(ship.helm.s.pos, preview, time, plan, live && !live.finished ? live.points.slice(live.index) : []);
        const label = (id: string, value: string): void =>
        {
            const cell = this.Find(id);
            if (cell.textContent !== value) cell.textContent = value;
        };
        const view = this._plot.View;
        label('astro-scale', view.WidthKm.toLocaleString('en-US') + ' km');
        this.Find<HTMLButtonElement>('astro-in').disabled = !view.CanZoomIn;
        this.Find<HTMLButtonElement>('astro-out').disabled = !view.CanZoomOut;
        label('astro-name', preview.Label);
        label('astro-xy', 'X ' + Math.round(preview.Point.x).toLocaleString('en-US') + '   Y '
            + Math.round(preview.Point.y).toLocaleString('en-US') + ' km');
        label('astro-eta', preview.Stale ? 'POST OR SAILING CLOSED' : powered ? this.Distance(preview) : 'POWER LOST');
        label('astro-budget', powered ? '~' + preview.DeltaV.toFixed(1) + ' km/s Δv'
            + (preview.Short ? ' / LOW RESERVE' : ' / DIRECT') : '');
        this.Find('astro-budget').classList.toggle('caution', preview.Short);
        label('astro-duty', '№' + sector.Current.Id + '  ' + sector.Current.Title);
        label('astro-reason', sector.Current.Offer.Reason);
        const linked = sector.Connected;
        label('astro-net', linked ? 'PORT NET  /  ' + CERES.serviceCost + ' CR PER REFIT' : 'PORT NET  /  OFFLINE');
        for (const port of this._run.map.bases)
        {
            const key = this._ports[port.id];
            const orbit = sector.Chart.Orbits.find(o => o.Base === port.id);
            const option = linked ? sector.Market.Option(port.id, time) : eSide.Neutral;
            const free = option === eSide.Blue ? 'FREE · IMP BID' : option === eSide.Red ? 'FREE · ROY BID' : 'FREE PORT';
            const zone = orbit ? orbit.Radius_km.toLocaleString('en-US') + ' km'
                : port.side === eSide.Blue ? 'IMPERIAL' : port.side === eSide.Red ? 'ROYAL' : free;
            key.title = zone === free && option !== eSide.Neutral ? 'The last watch has first refusal on new cargo.' : port.name;
            const count = linked && port.side !== eSide.Red ? String(sector.Market.Stock(port.id)) : '—';
            key.setAttribute('aria-pressed', String(preview.Port === port.id));
            if (key.children[1].textContent !== zone) key.children[1].textContent = zone;
            if (key.children[2].textContent !== count) key.children[2].textContent = count;
        }
        const sailings = sector.Sailings;
        const index = linked + '/' + sailings.map(s => s.Id).join();
        const board = this.Find('astro-board');
        if (this._board !== index)
        {
            this._board = index;
            board.replaceChildren();
            if (!sailings.length) board.textContent = linked ? 'NO DEPARTURES' : 'NO LINK';
            for (const trip of sailings)
            {
                const key = document.createElement('button');
                key.type = 'button';
                const route = this._run.map.bases[trip.From].name + ' → ' + this._run.map.bases[trip.To].name;
                key.textContent = '#' + trip.Id + '  ' + route.toUpperCase();
                key.append(document.createElement('small'));
                key.title = trip.Name + ' / Planned crossing from port records';
                key.onclick = () => this._nav.SelectSailing(trip.Id);
                board.append(key);
            }
        }
        for (const [i, trip] of sailings.entries())
        {
            const cell = board.children[i].querySelector('small')!;
            board.children[i].setAttribute('aria-pressed', String(trip.Id === preview.Bill));
            const mins = Math.ceil((trip.Crosses - time) / 60);
            const due = mins < 0 ? 'PAST' : 'IN ' + Math.floor(mins / 60) + 'h ' + mins % 60 + 'm';
            if (cell.textContent !== due) cell.textContent = due;
        }
    }
}
