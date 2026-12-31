import { eGroupTemplate } from '../../sim/ai/enums';
import { SHIPS, type ShipBlueprint } from '../../sim/blueprints';
import { eSide } from '../../sim/ship/enums';
import type { Vec2 } from '../../sim/vec';
import { Assignment, type DutyOffer, type OrderUnit } from './Assignment';
import type { CeresChart } from './CeresChart';
import type { CeresMarket } from './CeresMarket';
import { eCeresPort, eDuty } from './enums';
import type { KhivaApproach } from './KhivaApproach';
import { Passage } from './Passage';
import { CERES } from './tuning';

export interface GroupBrief
{
    readonly Id: number;
    readonly Template?: eGroupTemplate;
    readonly Pos: Vec2;
    readonly Project: ShipBlueprint;
    readonly Rating: number;
    readonly Fuel: number;
    readonly Speed: number;
    readonly DeltaV?: number;
    readonly Moving?: number;
    readonly Count?: number;
    readonly Members?: readonly number[];
    readonly Direct?: boolean;
    readonly Detached: boolean;
    readonly Recovering: boolean;
    /** A member carries damage that only a yard can undo. */
    readonly Worn?: boolean;
}

export interface Observation
{
    readonly Cause: number;
    readonly Source: number;
    /** The number that the source itself gave the contact. */
    readonly Track: number;
    readonly Point: Vec2;
    readonly Strength: number;
    readonly Time: number;
    readonly Lost: boolean;
    /** The pennant of the ship that reported on the net. Empty for a place that no call gave. */
    readonly Call: string;
    /** One deviation of the reported place, km. */
    readonly Error: number;
    /** The speed that no order of the reported ship exceeds, km/s (Passage.Ceiling). */
    readonly Cruise_kms: number;
}

/** One command picture. Only reports, the common chart, port bulletins and own returns enter it. */
export class CeresCommand
{
    private readonly _orders = new Map<number, Assignment>();
    private readonly _strength = new Map<number, number>();
    private readonly _observations = new Map<string, Observation>();
    private readonly _certificates = new Set<number>();
    private readonly _covered = new Map<number, number>();
    private readonly _nextApproach = new Map<number, number>();
    private _number = 0;
    private _disruptedUntil = 0;

    public constructor(public readonly Side: eSide, private readonly _chart: CeresChart, private readonly _market: CeresMarket,
        private readonly _road?: Pick<KhivaApproach, 'Gate' | 'SurveyStart' | 'Crossing' | 'Depot' | 'Bill'>) {}

    public get Orders(): readonly Assignment[] { return Array.from(this._orders.values()); }
    public get Home(): number { return this.Side === eSide.Blue ? eCeresPort.Khiva : eCeresPort.Crown; }
    public Order(id: number): Assignment | null { return this._orders.get(id) ?? null; }

    public static Pressure(time: number, disruption: number): number
    {
        const age = Math.max(0, time);
        const base = CERES.initialPressure + (1 - CERES.initialPressure) * age / (age + CERES.rise);
        return Math.min(1, base + CERES.disruption * Math.max(0, Math.min(1, disruption)));
    }

    public Commitment(time: number): number
    {
        return CeresCommand.Pressure(time, (this._disruptedUntil - time) / CERES.response);
    }

    public Disruption(time: number): void
    {
        this._disruptedUntil = time + CERES.response;
    }

    public Sighting(signal: number, source: number, track: number, point: Vec2, strength: number, time: number, lost = false,
        detail: Partial<Pick<Observation, 'Call' | 'Error' | 'Cruise_kms'>> = {}): void
    {
        const key = source + '/' + track;
        const last = this._observations.get(key);
        if (last && last.Time > time) return;
        this._observations.set(key, { Cause: signal, Source: source, Track: track, Point: { ...point }, Time: time,
            Strength: lost && last ? last.Strength : strength, Lost: lost,
            Call: detail.Call ?? '', Error: detail.Error ?? 0, Cruise_kms: detail.Cruise_kms ?? 0 });
        if (!lost) this.Disruption(time);
    }

    public Fixes(time: number): readonly Observation[]
    {
        return Array.from(this._observations.values()).filter(o => o.Time <= time && time - o.Time <= CERES.threatLife)
            .sort((a, b) => a.Time - b.Time);
    }

    public Confirm(id: number): void
    {
        if (this._market.Voyages.some(v => v.Id === id)) this._certificates.add(id);
    }

    public Certificate(id: number): eSide | null
    {
        if (!this._certificates.has(id)) return null;
        return this._market.Voyages.find(v => v.Id === id)?.Customer ?? null;
    }

    public Strength(id: number, rating: number): void
    {
        this._strength.set(id, rating);
    }

    public Issue(id: number, offer: DutyOffer, time: number, rating: number = CERES.observedStrength, range = 0,
        unit?: OrderUnit): Assignment
    {
        const order = new Assignment(++this._number, this.Side, id, time, offer, range, unit);
        this._orders.set(id, order);
        this.Strength(id, rating);
        return order;
    }

    public Close(id: number, time: number, earned: boolean): void
    {
        const order = this.Order(id);
        if (!order) return;
        if (earned && order.Duty !== eDuty.Depart && order.Duty !== eDuty.Return && order.Duty !== eDuty.Interdict)
        {
            this._covered.set(order.Offer.Port, time);
            this._market.Cover(order.Offer.Port, this.Side, time);
            if (order.Watch === CERES.approachWatch) this._nextApproach.set(id, time + CERES.approachCooldown);
        }
        this._orders.delete(id);
        this._strength.delete(id);
    }

    /** A completed and reported watch gives temporary influence over a corridor. */
    public Control(port: number, time: number): number
    {
        const last = this._covered.get(port) ?? -Infinity;
        return Math.max(0, 1 - (time - last) / CERES.coverageLife);
    }

    /** A stationary rendezvous covers the middle of the service interval on the moving chart. */
    public Arrival(brief: GroupBrief, port: number, time: number): Vec2
    {
        let aim = this._chart.Map.bases[port].pos;
        const orbit = this._chart.Orbits.find(o => o.Base === port);
        if (!orbit) return aim;
        for (let i = 0; i < 4; i++)
        {
            const leg = Math.hypot(brief.Pos.x - aim.x, brief.Pos.y - aim.y);
            const travel = Passage.Seconds(leg, brief.Project, brief.Speed);
            aim = this._chart.Position(orbit, time + travel + CERES.serviceSeconds / 2);
        }
        return aim;
    }

    public Return(group: GroupBrief): DutyOffer
    {
        const stations = this._chart.Map.bases;
        const range = (point: Vec2): number => Math.hypot(group.Pos.x - point.x, group.Pos.y - point.y);
        const ports = stations.filter(b => b.side === this.Side || b.side === eSide.Neutral)
            .sort((a, b) => range(a.pos) - range(b.pos));
        const berth = ports.find(b => this._market.Stock(b.id) >= (group.Count ?? 1))
            ?? ports.find(b => this._market.Stock(b.id) > 0)
            ?? ports.find(b => b.id >= eCeresPort.Occator)!;
        return { Duty: eDuty.Return, Port: berth.id, Point: berth.pos, Label: berth.name.toUpperCase(),
            Reason: group.Recovering ? 'Formation needs relief.' : group.Worn ? 'Repair battle damage.'
                : 'Recover the ship and renew stores.',
            Weight: Infinity, Radius: CERES.stationRadius, Voyage: null, Cause: null };
    }

    /** A post is charted at commissioning. A response leg preserves the original rendezvous. */
    private Post(group: GroupBrief, previous?: DutyOffer): DutyOffer
    {
        const guard = group.Template === eGroupTemplate.Garrison;
        if (!guard && previous?.Resume) return previous.Resume;
        if (!guard && previous?.Duty === eDuty.Ambush) return previous;
        const home = this._chart.Map.bases[this.Home];
        return {
            Duty: guard ? eDuty.Guard : eDuty.Ambush, Port: home.id, Point: { ...group.Pos },
            Label: guard ? home.name.toUpperCase() : 'SUPPORT POST',
            Reason: guard ? 'Maintain the station watch.' : 'Hold the assigned position in reserve.',
            Standing: true, Weight: 1, Radius: guard ? CERES.stationRadius : CERES.area,
            Voyage: null, Cause: null,
        };
    }

    /** Evaluate attainable duties. Only a newly delivered report can call a dedicated response group. */
    public Choose(group: GroupBrief, time: number, skip: DutyOffer | null = null, relief: readonly GroupBrief[] = [],
        nearbyOnly = false, alarm?: number): DutyOffer
    {
        if (group.Template === eGroupTemplate.Garrison) return this.Post(group);
        const strike = group.Template === eGroupTemplate.StrikeGroup;
        const standby = group.Template === eGroupTemplate.TacticalGroup
            ? this.Post(group, this.Order(group.Id)?.Offer ?? skip ?? undefined) : null;
        const budget = (group.DeltaV ?? Passage.Budget(group.Project, group.Fuel)) * CERES.reserveMargin;
        const manoeuvre = budget - (group.Moving ?? 0);
        if (group.Recovering || group.Fuel < CERES.lowReserve || manoeuvre < 4 * group.Speed) return this.Return(group);
        // The player decides alone when to break off. Every other captain takes a damaged ship home.
        if (group.Worn && !group.Direct) return this.Return(group);
        if (time === 0 && group.Direct && this._road && !skip) return this._road.Gate;
        const pressure = this.Commitment(time);
        const bases = this._chart.Map.bases;
        const home = bases[this.Home];
        const range = (p: Vec2): number => Math.hypot(p.x - group.Pos.x, p.y - group.Pos.y);
        const options: DutyOffer[] = [];
        const berths = bases.filter(b => (b.side === this.Side || b.side === eSide.Neutral)
            && (b.id >= eCeresPort.Occator || this._market.Stock(b.id) >= (group.Count ?? 1)));
        const active = this.Orders.filter(o => o.Group !== group.Id);
        for (const [id, until] of this._nextApproach) if (time >= until) this._nextApproach.delete(id);
        const [inner, outer] = CERES.localRange;
        const nearby = (d: number): boolean => d >= inner && d <= outer;
        const offer = (duty: eDuty, port: number, point: Vec2, label: string, reason: string,
            value: number, voyage: number | null = null, cause: number | null = null, demand: number = CERES.observedStrength,
            meetAt?: number, from?: Vec2): void =>
        {
            if (strike && duty !== eDuty.Patrol && duty !== eDuty.Search) return;
            if (skip && skip.Port === port && skip.Duty === duty && skip.Voyage === voyage) return;
            // More groups can cover the same approach. The value of the next one falls as
            // expected strength approaches demand. Adjacent crossings share part of the cover.
            let cover = 0;
            for (const order of active)
            {
                if (order.Duty === eDuty.Return) continue;
                const apart = Math.hypot(order.Offer.Point.x - point.x, order.Offer.Point.y - point.y);
                const common = order.Offer.Port === port && cause === null && order.Duty !== eDuty.Guard;
                // A permanent watch cannot replace a mobile group outside its own post.
                // A survey road that passes the point covers it wholly.
                const share = order.Offer.Standing ? Math.max(0, 1 - apart / order.Offer.Radius)
                    : order.Covers(point) ? 1 : Math.max(common ? 0.6 : 0, 1 - apart / CERES.area);
                cover += share * (this._strength.get(order.Group) ?? 0);
            }
            const leg = range(point);
            if (nearbyOnly && !nearby(leg)) return;
            if (group.Detached && leg < inner && (time === 0 || duty === eDuty.Survey)) return;
            const short = group.Detached && nearby(leg) && duty !== eDuty.Interdict;
            if (short && duty === eDuty.Survey && this._nextApproach.has(group.Id) && !nearbyOnly) return;
            const speed = group.Direct ? Infinity : Passage.Dispatch(group.Project, group.Fuel, leg, group.Speed,
                group.Detached && (duty === eDuty.Search || duty === eDuty.Interdict));
            const homeLeg = Math.min(...berths.map(b => Math.hypot(point.x - b.pos.x, point.y - b.pos.y)));
            const onward = Passage.Cost(group.Project, group.Fuel, leg, speed);
            const back = Passage.Cost(group.Project, group.Fuel, homeLeg, group.Direct ? Infinity : group.Speed);
            if (onward + back > manoeuvre) return;
            const eta = Passage.Seconds(leg, group.Project, speed);
            if (duty === eDuty.Search)
            {
                const support = relief.reduce((total, g) =>
                {
                    if (g.Template === eGroupTemplate.Garrison || g.Template === eGroupTemplate.TacticalGroup
                        || g.Template === eGroupTemplate.StrikeGroup) return total;
                    const dist = Math.hypot(g.Pos.x - point.x, g.Pos.y - point.y);
                    const speed = Passage.Dispatch(g.Project, g.Fuel, dist, g.Speed, g.Detached);
                    return !g.Recovering && !g.Worn && g.Fuel >= CERES.lowReserve && Passage.Seconds(dist, g.Project, speed) < CERES.threatLife
                        ? total + g.Rating : total;
                }, 0);
                if ((cover + support + group.Rating) * (1 + pressure) < demand) return;
            }
            if (demand <= 0 || group.Rating <= 0) return;
            const gain = Math.min(1, (cover + group.Rating) / demand) - Math.min(1, cover / demand);
            // A recently cleared departure already has a group on this road. Coverage
            // of the same harbour by another force does not stand in for its first sweep.
            const marginal = from ? 1 : 0.04 + 0.96 * gain;
            // F11's staff weighs flight time at the bridge's pace, routine work hardest. A report, a
            // booked crossing or a confirmed cargo is worth a longer flight. Other groups weigh it by the day.
            const routine = duty === eDuty.Survey || duty === eDuty.Patrol || duty === eDuty.Guard || duty === eDuty.Ambush;
            const pace = group.Direct ? CERES.pace * (routine ? 1 : CERES.eventPace) : CERES.creditPeriod;
            const weight = value * marginal / (1 + eta / pace);
            options.push({ Duty: duty, Port: port, Point: point, Label: label.toUpperCase(),
                Reason: reason, Weight: weight, Radius: short ? CERES.approachRadius : CERES.area, Voyage: voyage,
                Cause: cause, Watch: short ? CERES.approachWatch : CERES.watch, MeetAt: meetAt, From: from });
        };

        if (this._road && skip?.Duty === eDuty.Depart && !this.Order(group.Id) && time < CERES.forwardWatch)
        {
            const { SurveyStart, Crossing, Depot, Bill } = this._road;
            const label = bases[Depot].name + ' ROAD';
            const passage = this._market.Voyages.find(v => v.Id === Bill);
            const reason = passage ? 'Check the approach for inbound bill ' + passage.Id + '.'
                : 'Check the supply road from ' + bases[Depot].name + '.';
            offer(eDuty.Survey, this.Home, Crossing, label, reason, 5.5,
                null, null, CERES.observedStrength, undefined, SurveyStart);
            // The first passage after departure is always this road: it holds the opening ambush.
            if (options.length) return options[0];
        }

        for (const [key, obs] of this._observations)
        {
            const age = time - obs.Time;
            if (age > CERES.threatLife)
            {
                this._observations.delete(key);
                continue;
            }
            // A group already tracking a contact cannot earn another search for its own fix.
            if (age < 0 || !obs.Lost && group.Members?.includes(obs.Source)) continue;
            if ((strike || standby || alarm !== undefined) && (obs.Lost || obs.Cause !== alarm)) continue;
            if (standby && Math.hypot(standby.Point.x - obs.Point.x, standby.Point.y - obs.Point.y) > standby.Radius) continue;
            const speed = group.Direct ? Infinity : Passage.Dispatch(group.Project, group.Fuel, range(obs.Point), group.Speed, group.Detached);
            if (age + Passage.Seconds(range(obs.Point), group.Project, speed) > CERES.threatLife) continue;
            const near = bases.slice().sort((a, b) =>
                Math.hypot(a.pos.x - obs.Point.x, a.pos.y - obs.Point.y)
                - Math.hypot(b.pos.x - obs.Point.x, b.pos.y - obs.Point.y))[0];
            offer(eDuty.Search, near.id, obs.Point, near.name + ' / FIX ' + obs.Cause,
                obs.Lost ? 'Recheck the last reported position.' : 'A captain reports opposing traffic.',
                (obs.Lost ? 5 : 8) * (1 - age / CERES.threatLife), null, obs.Cause, obs.Strength);
        }
        if (standby) return options.length ? { ...options[0], Resume: standby } : standby;
        if ((strike || alarm !== undefined) && options.length) return options[0];

        for (const id of this._certificates)
        {
            if (this.Certificate(id) === null) this._certificates.delete(id);
        }
        for (const trip of this._market.Voyages)
        {
            const own = trip.Customer === this.Side;
            if (!own && (trip.Customer === eSide.Neutral || !this._certificates.has(trip.Id)
                || pressure < CERES.offensiveThreshold || !group.Detached)) continue;
            const to = bases[trip.To];
            const crossing = trip.Crossing;
            const leg = range(crossing);
            const speed = group.Direct ? Infinity : Passage.Dispatch(group.Project, group.Fuel, leg, group.Speed, !own && group.Detached);
            const arrival = time + Passage.Seconds(leg, group.Project, speed);
            if (arrival > trip.Crosses + CERES.crossingGrace / 2 || arrival + CERES.maxWait < trip.Crosses) continue;
            offer(own ? eDuty.Escort : eDuty.Interdict, trip.To, crossing, 'BILL ' + trip.Id + ' / ' + to.name,
                own ? 'The quartermaster needs this supply lot.' : 'Port registry confirms opposing military freight.',
                own ? (trip.Insured ? 4 : 2.8) : 3 + 3 * pressure, trip.Id, null,
                CERES.observedStrength * (trip.Insured ? 2.5 : 1.1));
        }
        if (!group.Detached)
        {
            offer(eDuty.Guard, this.Home, home.pos, home.name, 'Protect our source of supply.',
                1.9 + 0.2 * (CERES.stockCap - this._market.Stock(this.Home)) - 2 * this.Control(this.Home, time));
        }
        for (const lane of this._chart.Map.lanes)
        {
            const depot = bases[lane.from];
            const terminal = bases[lane.to];
            const local = terminal.id === this.Home;
            const foreign = !local && terminal.side !== eSide.Neutral;
            if (foreign && pressure < CERES.offensiveThreshold) continue;
            const point = this.Crossing(terminal.pos, depot.pos, CERES.laneShare);
            const value = local ? 1.65 - pressure : foreign ? 0.85 + pressure * 2 : 1.4 + pressure;
            const need = foreign ? 0.5 : (CERES.stockCap - this._market.Stock(terminal.id)) / CERES.stockCap;
            const duty = strike ? eDuty.Patrol : group.Detached ? eDuty.Survey : foreign ? eDuty.Ambush : eDuty.Patrol;
            offer(duty, lane.to, point,
                terminal.name + ' – ' + depot.name, local ? 'Keep our supply approach open.'
                    : duty === eDuty.Ambush ? 'Contest opposing fleet traffic on this approach.'
                        : foreign ? 'Locate opposing traffic on the outer approaches.' : 'Establish a presence on a free-port route.',
                value + 0.45 * need - 1.25 * this.Control(terminal.id, time), null, null,
                CERES.observedStrength * (this._market.Danger(lane.to, time) ? 2 + need : 1));

            // A public sailing, shortage or local incident makes a check at either end worthwhile.
            // Its coordinates belong to the trade road, even when no player is nearby.
            if (!group.Detached || foreign) continue;
            const trip = this._market.Voyages.find(v => v.From === lane.from && v.To === lane.to);
            const danger = this._market.Danger(terminal.id, time);
            // Intermediate reporting posts are fixed to a route, never to the captain.
            // A ship finishing a deep patrol can cover a departure while traffic is still
            // beyond the rendezvous window. Quiet roads are available on request only.
            if (time > 0 && (trip || danger || nearbyOnly))
            {
                const origin = trip?.Origin ?? depot.pos;
                for (const share of CERES.reportingShares)
                {
                    const reporting = this.Crossing(origin, terminal.pos, share);
                    if (!nearby(range(reporting))) continue;
                    const name = share < 0.5 ? depot.name + ' outbound' : terminal.name + ' inbound';
                    const active = trip && time < trip.Due && time > trip.Departure;
                    const purpose = active ? 'Check the supply road for bill ' + trip.Id + '.'
                        : danger ? 'Recheck the road after a reported incident.' : 'Check the road from ' + depot.name + ' to ' + terminal.name + '.';
                    const value = (danger ? 2.8 : active ? 2.05 : 1.1) + 0.35 * need - pressure * 0.45;
                    offer(eDuty.Survey, depot.id, reporting, name, purpose,
                        value - 1.25 * this.Control(depot.id, time));
                }
            }
            if (!trip && !danger && this._market.Stock(terminal.id) > CERES.insureAt) continue;
            const speed = group.Direct ? Infinity : group.Speed;
            const travel = (from: Vec2, to: Vec2): number =>
                Passage.Seconds(Math.hypot(from.x - to.x, from.y - to.y), group.Project, speed);
            for (const outbound of [false, true])
            {
                const gate = this._chart.Approach(terminal.id, trip?.Origin ?? depot.pos, outbound);
                if (!nearby(range(gate))) continue;
                const eta = time + travel(group.Pos, gate);
                const name = outbound ? depot.name + ' departures' : terminal.name + ' arrivals';
                if (trip && trip.Customer === this.Side && !outbound && time > trip.Crosses)
                {
                    // A late passage may still be met on the port approach. Project from the
                    // published midpoint and coasting speed, never from the live ship.
                    const coast = Math.hypot(gate.x - trip.Crossing.x, gate.y - trip.Crossing.y);
                    const meet = trip.Crosses + Math.round(coast / Passage.Speed(SHIPS.trader));
                    if (eta <= meet && meet - eta <= CERES.maxWait)
                    {
                        offer(eDuty.Escort, lane.to, gate, 'Bill ' + trip.Id + ' / ' + name,
                            'Meet our inbound supply ship on the port approach.', trip.Insured ? 4 : 3,
                            trip.Id, null, CERES.observedStrength, meet);
                        continue;
                    }
                }
                const gap = trip && eta + CERES.approachWatch + travel(gate, trip.Crossing) < trip.Crosses;
                const reason = gap ? 'Bill ' + trip.Id + ' is hours from the crossing. Check the approach.'
                    : danger ? 'Check traffic after a reported incident on this route.'
                        : trip ? 'Check the route used by bill ' + trip.Id + ' from ' + depot.name + '.'
                            : terminal.name + ' is short of stores. Check the supply route.';
                const priority = 1.45 + 0.5 * need + (gap ? 0.59 : 0.28) + (danger ? 0.8 : 0)
                    - pressure * 0.52 - 1.25 * this.Control(terminal.id, time);
                offer(eDuty.Survey, lane.to, gate, name, reason, priority);
            }
        }
        return options.sort((a, b) => b.Weight - a.Weight)[0] ?? this.Return(group);
    }

    private Crossing(a: Vec2, b: Vec2, share: number): Vec2
    {
        return { x: a.x + (b.x - a.x) * share, y: a.y + (b.y - a.y) * share };
    }
}
