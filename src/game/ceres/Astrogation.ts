import { encounterTime } from '../../sim/ship/encounter';
import { createRoute, routeGoal } from '../../sim/flight/route';
import { routeAcceleration } from '../../sim/flight/installed';
import { powerAvailable } from '../../sim/ship/units';
import type { Vec2 } from '../../sim/vec';
import type { SectorRun } from '../sector';
import type { CeresSector } from './CeresSector';
import { Passage } from './Passage';
import { CERES } from './tuning';
import { eDuty } from './enums';

interface Mark
{
    readonly Label: string;
    readonly Point: Vec2;
    readonly Port: number | null;
    readonly Order: number | null;
    readonly Post?: number;
    readonly Bill?: number;
}

export interface CoursePreview extends Mark
{
    readonly Seconds: number;
    readonly Distance: number;
    readonly Lead: boolean;
    readonly DeltaV: number;
    readonly Short: boolean;
    readonly Stale: boolean;
}

export interface RoutePreview extends CoursePreview
{
    readonly Points: readonly CoursePreview[];
}

/** Selection, a plotted route, its NAV copy and the accepted pilot order are independent. */
export class Astrogation
{
    private _selected: Mark;
    private readonly _plan: Mark[] = [];
    private _pending: readonly Mark[] | null = null;
    private readonly _closed = new WeakSet<Mark>();

    public constructor(private readonly _run: SectorRun & { ceres: CeresSector })
    {
        this._selected = this.OrderMark();
    }

    public get Selected(): CoursePreview
    {
        if (this._selected.Order !== null && this._selected.Order !== this._run.ceres.Current.Id) this.SelectOrder();
        return this.Preview([this._selected]).Points[0];
    }

    public get Plotted(): RoutePreview | null { return this._plan.length ? this.Preview(this._plan) : null; }
    public get Pending(): RoutePreview | null { return this._pending && this.Preview(this._pending); }

    public get CanConfirm(): boolean
    {
        const ship = this._run.duel.player;
        return !!this._pending && !this._pending.some(mark => this.Stale(mark)) && !this._run.over && !ship.weapons.destroyed
            && powerAvailable(ship.units) && ship.units.flight.computer.effectiveness() >= 1;
    }

    private OrderMark(): Mark
    {
        const order = this._run.ceres.Current;
        return { Point: order.Offer.Point, Label: order.Title, Order: order.Id,
            Port: order.Duty === eDuty.Return ? order.Offer.Port : null };
    }

    public SelectOrder(): void { this._selected = this.OrderMark(); }

    /** An allied posting gives a destination, never a live ship position or a new commission. */
    public SelectPost(id: number): boolean
    {
        const post = this._run.ceres.AlliedOrders.find(o => o.Id === id);
        if (!post) return false;
        const unit = post.Unit ? post.Unit.Call + ' · ' + post.Unit.Roster + ' / ' : '';
        this._selected = { Point: { ...post.Offer.Point }, Label: '№' + id + ' ' + unit + post.Title, Order: null,
            Port: post.Duty === eDuty.Return ? post.Offer.Port : null, Post: id };
        return true;
    }

    public SelectSailing(id: number): boolean
    {
        const trip = this._run.ceres.Sailings.find(s => s.Id === id);
        if (!trip) return false;
        this._selected = { Point: { ...trip.Crossing }, Label: 'BILL ' + id + ' / CROSSING',
            Port: null, Order: null, Bill: id };
        return true;
    }

    public SelectPoint(point: Vec2, label = 'CHART FIX'): void
    {
        this._selected = { Point: { ...point }, Label: label, Port: null, Order: null };
    }

    public SelectPort(port: number): void
    {
        const base = this._run.map.bases[port];
        this._selected = { Point: base.pos, Label: base.name.toUpperCase(), Port: port, Order: null };
    }

    private Same(a: Mark, b: Mark): boolean
    {
        return a.Point.x === b.Point.x && a.Point.y === b.Point.y;
    }

    /** RMB starts a route. Shift+RMB appends, including a first point on an empty chart. */
    public Plot(append: boolean): boolean
    {
        const mark = this._selected;
        if (this.Stale(mark)) return false;
        const previous = this._plan.at(-1);
        if (append && previous && this.Same(mark, previous)) return false;
        if (!append) this.Clear();
        this._plan.push(mark);
        return true;
    }

    public SelectWaypoint(index: number): void
    {
        const mark = this._plan[index];
        if (mark) this._selected = mark;
    }

    public Remove(index: number): void
    {
        if (index < 0 || index >= this._plan.length) return;
        this._plan.splice(index, 1);
        if (index > 0 && index < this._plan.length && this.Same(this._plan[index - 1], this._plan[index]))
        {
            this._plan.splice(index, 1);
        }
    }

    public Undo(): void { this._plan.pop(); }
    public Clear(): void { this._plan.length = 0; }

    /** A direct COMM handoff must neither include nor erase a separate ASTRO plan. */
    /** The order's checkpoints come first, then its destination. */
    public TransferOrder(): void
    {
        const order = this._run.ceres.Current;
        const via = (order.Offer.Via ?? []).slice(order.Passed).map((point, i): Mark => ({
            Point: point, Label: order.Title + ' / CP ' + (order.Passed + i + 1), Order: order.Id, Port: null }));
        this._pending = [...via, this.OrderMark()];
    }

    public Transfer(): boolean
    {
        const marks = this._plan.length ? this._plan.slice() : [this._selected];
        if (marks.some(mark => this.Stale(mark))) return false;
        this._pending = marks;
        return true;
    }

    public Cancel(): void { this._pending = null; }

    /** `viewRadius_km`: the inscribed radius of the plot that confirms the draft (speedLimit.ts). */
    public Confirm(viewRadius_km?: number): boolean
    {
        if (!this.CanConfirm) return false;
        const target = this.Pending!;
        const duel = this._run.duel;
        if (duel.player.helm.keepCourse) duel.playerHelm.push({ kind: 'toggleCourse' });
        for (const [i, mark] of target.Points.entries())
        {
            duel.playerHelm.push({ kind: i === 0 ? 'goTo' : 'addPoint', point: { ...mark.Point }, viewRadius_km });
        }
        if (this._plan.length === this._pending!.length && this._plan.every((mark, i) => mark === this._pending![i]))
        {
            this.Clear();
        }
        this.Cancel();
        return true;
    }

    private Stale(mark: Mark): boolean
    {
        const sector = this._run.ceres;
        if (mark.Order !== null) return mark.Order !== sector.Current.Id;
        if (this._closed.has(mark)) return true;
        if (mark.Post === undefined && mark.Bill === undefined || !sector.Connected) return false;
        if (mark.Post !== undefined && sector.AlliedOrders.some(o => o.Id === mark.Post)) return false;
        if (mark.Bill !== undefined && sector.Sailings.some(s => s.Id === mark.Bill)) return false;
        this._closed.add(mark);
        return true;
    }

    /** Price a copy with the installed pilot's own fly-through velocities. Iterate the orbital
     * points at cumulative arrival times. A missing pilot estimate leaves the chart advisory. */
    private Preview(marks: readonly Mark[]): RoutePreview
    {
        const helm = this._run.duel.player.helm;
        const chart = this._run.ceres.Chart;
        const time = encounterTime(this._run.duel.encounter);
        const flight = helm.flight;
        const bp = this._run.duel.player.blueprint;
        const reserve = CERES.reserveMargin * flight.propulsion.deltaVLeft(helm.s.propellant);
        const orbits = marks.map(mark => chart.Orbits.find(o => o.Base === mark.Port));
        let points = marks.map(mark => mark.Point);
        const legs: CoursePreview[] = [];
        let seconds = 0;
        let distance = 0;
        let delta = 0;
        for (let pass = 0; pass < 6; pass++)
        {
            const route = createRoute(helm.s.pos, points);
            let state = { ...helm.s };
            seconds = distance = delta = 0;
            let settled = true;
            for (const [i, mark] of marks.entries())
            {
                route.index = i;
                const view = flight.view(state);
                const goal = routeGoal(route, routeAcceleration(flight, state), true, flight.pilot, view);
                const estimate = flight.estimate(state, goal, helm.dt);
                const d = Math.hypot(goal.pos.x - state.pos.x, goal.pos.y - state.pos.y);
                const speed = Math.hypot(state.vel.x, state.vel.y);
                const fuel = state.propellant / bp.propellant.capacity_t;
                const certified = Number.isFinite(estimate.ticks) && Number.isFinite(estimate.deltaV);
                // A leg the fastest transfer would fly above the level ceiling is flown at it (speedLimit.ts).
                const ceiling = Passage.Ceiling;
                const capped = view.accel > 0 && Math.sqrt(view.accel * d) > ceiling;
                seconds += capped ? Math.ceil(d / ceiling + (ceiling + speed) / view.accel)
                    : certified ? estimate.ticks * helm.dt
                        : view.accel > 0 ? Math.ceil(2 * Math.sqrt(d / view.accel) + speed / view.accel) : Infinity;
                const cost = capped ? 2 * ceiling + speed
                    : certified ? estimate.deltaV : Passage.Cost(bp, fuel, d, Infinity) + speed;
                delta += cost;
                distance += d;
                const orbit = orbits[i];
                const point = orbit && Number.isFinite(seconds) ? chart.Position(orbit, time + seconds) : goal.pos;
                if (Math.hypot(point.x - goal.pos.x, point.y - goal.pos.y) > 0.01) settled = false;
                legs[i] = { ...mark, Point: point, Seconds: seconds, Lead: !!orbit, Distance: d, DeltaV: cost,
                    Short: delta > reserve, Stale: this.Stale(mark) };
                const arrive = goal.arrive ?? { x: 0, y: 0 };
                const spent = flight.propulsion.burnFuel(flight.propulsion.massOf(state.propellant), cost);
                state = { ...state, pos: point, vel: arrive, angVel: 0, propellant: Math.max(0, state.propellant - spent),
                    heading: arrive.x || arrive.y ? Math.atan2(arrive.y, arrive.x) : state.heading };
            }
            if (settled) break;
            points = legs.map(leg => leg.Point);
        }
        const last = legs[legs.length - 1];
        return { ...last, Points: legs, Seconds: seconds, Distance: distance, DeltaV: delta,
            Short: delta > reserve, Stale: legs.some(leg => leg.Stale) };
    }
}
