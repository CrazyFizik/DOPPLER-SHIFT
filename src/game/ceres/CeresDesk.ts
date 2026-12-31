import { eGroupTemplate } from '../../sim/ai/enums';
import { AiCaptain, type Report } from '../../sim/ai/hunter';
import type { Group } from '../../sim/ai/fleetCommand';
import { SHIPS } from '../../sim/blueprints';
import { ShipRating } from '../../sim/ai/ShipRating';
import { RANK_VALUE } from '../../sim/ship/registry';
import type { SpaceShip } from '../../sim/ship/spaceShip';
import { eService, eSide } from '../../sim/ship/enums';
import { needsRepair } from '../../sim/ship/damage';
import type { SectorRun } from '../sector';
import { eMissionStatus } from '../enums';
import { Passage } from './Passage';
import type { Assignment, DutyOffer } from './Assignment';
import type { CeresFleet } from './CeresFleet';
import type { CeresMarket } from './CeresMarket';
import type { CeresRadio, Dispatch } from './CeresRadio';
import type { CeresTraffic, Settlement } from './CeresTraffic';
import { CeresYard } from './CeresYard';
import { eCeresPort, eCeresRequest, eDispatch, eDuty } from './enums';
import { CERES } from './tuning';

interface Petition
{
    readonly Request: eCeresRequest;
    readonly Voyage: number | null;
}

type Message = Report | Petition;

/** Both fleets use the same review loop. Only the Martian player's order has a bridge projection. */
export class CeresDesk
{
    private readonly _mail: Dispatch<Message>[] = [];
    private readonly _reports = new Map<string, number>();
    private readonly _serviced = new Set<number>();
    private readonly _results = new Map<number, Settlement>();
    private _lastChange = -Infinity;
    private _completed = 0;

    public constructor(private readonly _run: SectorRun, public readonly Fleet: CeresFleet,
        private readonly _radio: CeresRadio, private readonly _market: CeresMarket,
        private readonly _traffic: CeresTraffic, private readonly _yard: CeresYard) {}

    public get Completed(): number { return this._completed; }

    public Send(ship: SpaceShip, body: Message, time: number): boolean
    {
        const group = this.Fleet.Net.groupOf(ship.id);
        if (!group || ship.identity.side !== this.Fleet.Staff.Side) return false;
        const serial = this.Fleet.Staff.Order(group.id)?.Id ?? 0;
        const kind = 'Request' in body ? eDispatch.Request : eDispatch.Report;
        const signal = this._radio.Send(ship, time, serial, kind, body);
        if (!signal) return false;
        this._mail.push(signal);
        return true;
    }

    private Reply(ship: SpaceShip, signal: Dispatch, time: number, text: string): void
    {
        const answer = this._radio.Send(ship, time, signal.Order, eDispatch.Reply, text, signal.Id);
        if (answer && ship === this._run.duel.player) this._radio.Display(time, 'HQ', text);
    }

    /** F11 flies a deep duty as a chain of checkpoints, each no farther than the far tier. */
    private Chain(group: Group, offer: DutyOffer): DutyOffer
    {
        const from = this.Fleet.Leader(group)?.helm.s.pos;
        if (!from || offer.Via || offer.Duty === eDuty.Depart) return offer;
        const dx = offer.Point.x - from.x;
        const dy = offer.Point.y - from.y;
        const legs = Math.ceil(Math.hypot(dx, dy) / CERES.far[1]);
        if (legs < 2) return offer;
        const via: { x: number; y: number }[] = [];
        for (let i = 1; i < legs; i++) via.push({ x: from.x + dx * i / legs, y: from.y + dy * i / legs });
        return { ...offer, Via: via };
    }

    private Issue(group: Group, offer: DutyOffer, time: number): void
    {
        if (group === this._run.playerGroup) offer = this.Chain(group, offer);
        const order = this.Fleet.Issue(group, offer, time);
        if (!order) return;
        if (group === this._run.playerGroup)
        {
            const missions = this._run.missions;
            missions.push({
                id: order.Id, kind: order.MissionKind, title: order.Title, posted_s: time, net: true,
                status: eMissionStatus.Open, reward: order.Duty === eDuty.Return || order.Duty === eDuty.Depart ? 0
                    : order.Watch === CERES.approachWatch ? CERES.approachScore : CERES.scorePerWatch,
                point: offer.Point, radius_km: offer.Radius, marker: order.Duty.toUpperCase(),
                route: offer.Duty === eDuty.Survey && offer.From ? [offer.From, offer.Point]
                    : offer.Via ? [...offer.Via, offer.Point] : undefined,
                detail: offer.Reason + ' ' + order.Detail, held_s: 0,
            });
            this._run.nextMissionId = order.Id + 1;
            if (missions.length > CERES.historyLimit) missions.shift();
            this._radio.Display(time, 'HQ', 'ORDER ' + order.Id + ' / ' + order.Title);
        }
        else if (order.Unit && this.Fleet.Staff.Side === eSide.Blue && this._radio.Connected(this._run.duel.player))
        {
            this._radio.Display(time, 'NET', order.Unit.Call + ' / ' + order.Title);
        }
    }

    private Close(group: Group, order: Assignment, time: number, status: eMissionStatus, replacement?: DutyOffer): void
    {
        const leader = this.Fleet.Leader(group);
        if (!leader || !this._radio.Connected(leader)) return;
        const earned = status === eMissionStatus.Done;
        this.Fleet.Staff.Close(group.id, time, earned);
        this._results.delete(order.Id);
        this._radio.Send(leader, time, order.Id, eDispatch.Result, status);
        for (const id of group.members) this._serviced.delete(id);
        if (group === this._run.playerGroup)
        {
            const mission = this._run.missions.find(m => m.id === order.Id)!;
            mission.status = status;
            mission.closed_s = time;
            if (earned && order.Duty !== eDuty.Return)
            {
                this._completed++;
                this._run.score += mission.reward;
            }
            this._radio.Display(time, 'HQ', 'ORDER ' + order.Id + ' / ' + status.toUpperCase());
        }
        const brief = this.Fleet.Brief(group);
        if (group !== this._run.playerGroup && order.Duty === eDuty.Return && earned
            && (this.Fleet.OnCharter(group) || !this.Fleet.Intact(group)))
        {
            this.Fleet.Moor(group, order.Offer.Port);
            return;
        }
        const next = replacement ?? (this.Fleet.OnCharter(group)
            ? this.Fleet.Staff.Return(brief) : this.Fleet.Staff.Choose(brief, time, order.Offer));
        this.Issue(group, next, time);
    }

    private Answer(group: Group, ship: SpaceShip, order: Assignment, signal: Dispatch<Message>, time: number): void
    {
        const body = signal.Body;
        const staff = this.Fleet.Staff;
        const player = ship === this._run.duel.player;
        const reply = (text: string): void => this.Reply(ship, signal, time, text);
        if (group.template === eGroupTemplate.Garrison && 'Request' in body) return reply('MAINTAIN STATION WATCH');
        if ('Request' in body && body.Request === eCeresRequest.Verify)
        {
            const bill = this._market.Voyages.find(v => v.Id === body.Voyage);
            const carrier = bill && this._traffic.Carrier(bill);
            if (!bill || !carrier?.transponder.On || !this._radio.Connected(carrier)) return reply('REGISTRY / NO CURRENT MATCH');
            staff.Confirm(bill.Id);
            const result = bill.Customer === eSide.Neutral ? 'CIVIL' : bill.Customer === staff.Side ? 'FRIENDLY' : 'OPPOSING MILITARY';
            const line = 'BILL ' + bill.Id + ' / ' + carrier.identity.pennant + ' / ' + result;
            if (!player && staff.Side === eSide.Blue && this._radio.Connected(this._run.duel.player))
            {
                this._radio.Display(time, ship.identity.pennant, line);
            }
            return reply(line);
        }
        if (signal.Order !== order.Id) return reply('SUPERSEDED / HOLD CURRENT ORDER');
        if ('Request' in body)
        {
            const brief = this.Fleet.Brief(group);
            if (body.Request === eCeresRequest.Support)
            {
                if (!this.Reinforce(group, time)) return reply('NO SUPPORT AVAILABLE');
                return reply('SUPPORT ASSIGNED');
            }
            if (order.Duty === eDuty.Return) return reply('NEGATIVE / RETURN STANDS');
            if (body.Request === eCeresRequest.Withdraw)
            {
                const safe = this._run.map.bases.some(b => b.side === staff.Side && CeresYard.Alongside(ship, b));
                const sound = !brief.Recovering && !brief.Worn && brief.Fuel >= CERES.lowReserve && !needsRepair(ship)
                    && ship.Bay.Total > 0;
                if (sound && (safe || time - order.Issued < CERES.minimumTenure)) return reply('NEGATIVE / MAINTAIN ASSIGNMENT');
                reply('WITHDRAWAL GRANTED');
                this.Close(group, order, time, eMissionStatus.Relieved, staff.Return(brief));
                return;
            }
            if (player && time - this._lastChange < CERES.minimumTenure) return reply('NEGATIVE / HOLD NEW ORDER');
            const nearby = body.Request === eCeresRequest.Nearby;
            const candidate = staff.Choose(brief, time, order.Offer, [], nearby);
            if (candidate.Duty === eDuty.Return) return reply(nearby ? 'NO NEARBY DUTY / CURRENT ORDER STANDS'
                : 'NEGATIVE / REQUEST WITHDRAWAL');
            if (player) this._lastChange = time;
            reply('RETASK GRANTED');
            this.Close(group, order, time, eMissionStatus.Relieved, candidate);
            return;
        }
        switch (body.kind)
        {
            case 'contact':
            case 'lost':
            {
                const lost = body.kind === 'lost';
                const known = !lost && body.shipClass
                    ? Object.values(SHIPS).find(bp => bp.name === body.shipClass) : null;
                const strength = known ? ShipRating.Design(known)
                    : !lost && body.rank ? CERES.observedStrength * Math.sqrt(RANK_VALUE[body.rank] / 2)
                        : CERES.observedStrength;
                staff.Sighting(signal.Id, ship.id, body.track, body.pos, strength, body.time, lost, {
                    Call: ship.identity.pennant, Error: lost ? 0 : body.uncertainty,
                    Cruise_kms: known ? Passage.Ceiling(known) : Passage.Unidentified_kms,
                });
                if (!lost && body.time >= order.Issued)
                {
                    order.Fix(ship.helm.s.pos, body.pos);
                    this.Alarm(signal.Id, body, time);
                }
                if (player) reply(lost ? 'LAST POSITION LOGGED' : 'FIX LOGGED');
                else if (staff.Side === eSide.Blue && this._radio.Connected(this._run.duel.player))
                {
                    this._radio.Display(time, ship.identity.pennant, (lost ? 'LOST ' : 'CONTACT ') + body.track
                        + ' / ' + Math.round(body.pos.x) + ', ' + Math.round(body.pos.y));
                }
                return;
            }
            case 'complete':
                if (!order.CanComplete || ship.id !== group.leader) return reply('NEGATIVE / INSUFFICIENT EVIDENCE');
                reply(order.Duty === eDuty.Depart ? 'OUTBOUND' : 'WATCH ACCEPTED');
                this.Close(group, order, time, eMissionStatus.Done);
                return;
            case 'ready': return reply('ORDER ' + order.Id + ' STANDS');
            case 'winchester':
            case 'damage':
            case 'sos':
                staff.Disruption(time);
                if (player) reply('STATUS LOGGED');
                return;
        }
    }

    /** Each delivered contact can call the nearest eligible group of each response type. */
    private Alarm(signal: number, report: Extract<Report, { kind: 'contact' }>, time: number): void
    {
        const fleet = this.Fleet;
        for (const type of [eGroupTemplate.StrikeGroup, eGroupTemplate.TacticalGroup])
        {
            const duty = type === eGroupTemplate.StrikeGroup ? eDuty.Patrol : eDuty.Ambush;
            const candidates = fleet.Net.groups.flatMap(group =>
            {
                if (group.template !== type || group.members.includes(report.from)) return [];
                const order = fleet.Staff.Order(group.id);
                const leader = fleet.Leader(group);
                if (order?.Duty !== duty || !leader || !this._radio.Connected(leader) || this.Committed(group, order)) return [];
                const pos = leader.helm.s.pos;
                return [{ group, order, range: Math.hypot(pos.x - report.pos.x, pos.y - report.pos.y) }];
            });
            for (const { group, order } of candidates.sort((a, b) => a.range - b.range))
            {
                const choice = fleet.Staff.Choose(fleet.Brief(group), time, null, [], false, signal);
                if (choice.Duty !== eDuty.Search || choice.Cause !== signal) continue;
                this.Close(group, order, time, eMissionStatus.Relieved, choice);
                break;
            }
        }
    }

    private Reinforce(caller: Group, time: number): boolean
    {
        const staff = this.Fleet.Staff;
        const order = staff.Order(caller.id)!;
        const fix = staff.Fixes(time).find(o => o.Cause && !o.Lost && (order.Covers(o.Point)
            || Math.hypot(o.Point.x - order.Offer.Point.x, o.Point.y - order.Offer.Point.y) <= CERES.area * 2));
        if (!fix) return false;
        const others = this.Fleet.Net.groups.filter(g => g !== caller && g !== this._run.playerGroup);
        for (const group of others)
        {
            const task = staff.Order(group.id);
            const leader = this.Fleet.Leader(group);
            if (!task || !leader || task.Duty === eDuty.Return || this.Fleet.OnCharter(group) || task.Offer.Standing && task.Duty === eDuty.Patrol
                || !this._radio.Connected(leader)) continue;
            const choice = staff.Choose(this.Fleet.Brief(group), time, null, [], false, fix.Cause);
            if (choice.Duty !== eDuty.Search || choice.Cause !== fix.Cause || choice.Cause === task.Offer.Cause) continue;
            this.Close(group, task, time, eMissionStatus.Relieved, choice);
            return true;
        }
        return false;
    }

    /** A short public settlement can retire a job. Hold it while a ship is out of contact. */
    public News(results: readonly Settlement[], time: number): void
    {
        for (const result of results)
        {
            if (!result.Delivered && result.Bill.Customer === this.Fleet.Staff.Side) this.Fleet.Staff.Disruption(time);
            for (const order of this.Fleet.Staff.Orders)
            {
                if (order.Offer.Voyage === result.Bill.Id) this._results.set(order.Id, result);
            }
        }
    }

    private Collect(time: number): void
    {
        const net = this.Fleet.Net;
        for (const report of net.intercepts.splice(0))
        {
            this.Fleet.Staff.Sighting(0, report.from, 0, report.pos, CERES.observedStrength, report.time);
        }
        for (const sos of net.inbox.splice(0))
        {
            if (sos.kind === 'sos') this.Fleet.Staff.Disruption(time);
        }
        for (const ship of this._run.duel.encounter.ships)
        {
            if (ship.identity.side !== this.Fleet.Staff.Side || !(ship.controller instanceof AiCaptain)) continue;
            for (const report of ship.controller.takeReports())
            {
                if (report.kind === 'sos') net.sosCalls.push(report);
                if (report.kind === 'contact' || report.kind === 'lost')
                {
                    const key = ship.id + '/' + report.track + '/' + report.kind;
                    if (time - (this._reports.get(key) ?? -Infinity) < CERES.reportInterval) continue;
                    this._reports.set(key, time);
                }
                this.Send(ship, report, time);
            }
        }
    }

    public Review(time: number): void
    {
        const fleet = this.Fleet;
        // A fixed watch already occupies the yard. It needs no return leg to take replacements.
        for (const group of fleet.Net.groups.slice())
        {
            if (group.template !== eGroupTemplate.Garrison || !fleet.DueForRelief(group, time)) continue;
            fleet.Staff.Close(group.id, time, false);
            fleet.Moor(group, fleet.Staff.Home);
        }
        fleet.Mobilize(time);
        const groups = fleet.Net.groups.filter(g =>
        {
            const ship = fleet.Leader(g);
            return ship && this._radio.Connected(ship);
        });
        // Put assigned watches on the chart before an unassigned captain bids for a road.
        if (time === 0)
        {
            const priority = (g: Group): number => g === this._run.playerGroup ? 0
                : fleet.ForwardOrder(g) || g.template === eGroupTemplate.Garrison ? 1 : 2;
            groups.sort((a, b) => priority(a) - priority(b));
        }
        const briefs = groups.map(g => fleet.Brief(g));
        for (const brief of briefs) fleet.Staff.Strength(brief.Id, brief.Rating);
        for (const [i, group] of groups.entries())
        {
            const order = fleet.Staff.Order(group.id);
            const leader = fleet.Leader(group)!;
            const player = group === this._run.playerGroup;
            const brief = briefs[i];
            if (group.template === eGroupTemplate.Garrison)
            {
                if (order) fleet.Sail(group, order, time, brief);
                else this.Issue(group, fleet.Staff.Choose(brief, time), time);
                continue;
            }
            if (order && this._results.has(order.Id)) continue;
            if (!player && brief.Detached && order && order.Duty !== eDuty.Return)
            {
                const relevant = (p: typeof brief.Pos, q: typeof brief.Pos): boolean =>
                    Math.hypot(p.x - q.x, p.y - q.y) <= CERES.area;
                const trip = this._market.Voyages.find(v => fleet.Staff.Certificate(v.Id) === null
                    && (relevant(brief.Pos, v.Crossing) || relevant(order.Offer.Point, v.Crossing)));
                if (trip) this.Send(leader, { Request: eCeresRequest.Verify, Voyage: trip.Id }, time);
            }
            if (order)
            {
                if (!player) fleet.Sail(group, order, time, brief);
                if (order.Duty === eDuty.Return)
                {
                    const berth = this._run.map.bases[order.Offer.Port];
                    if (berth.id < eCeresPort.Occator && !this._market.Stock(berth.id))
                    {
                        const alternative = fleet.Staff.Return(brief);
                        if (alternative.Port !== berth.id) this.Close(group, order, time, eMissionStatus.Relieved, alternative);
                    }
                    continue;
                }
                if (player) continue;
                if (fleet.DueForRelief(group, time) && !this.Committed(group, order))
                {
                    this.Close(group, order, time, eMissionStatus.Relieved, fleet.Staff.Return(brief));
                    continue;
                }
                const low = brief.Fuel < CERES.minReserve
                    || brief.Fuel < CERES.lowReserve && (brief.Moving ?? 0) <= CERES.stationSpeed;
                // Finish the encounter first, then ask to take the damage home.
                if (brief.Recovering || low || !leader.Bay.Total || brief.Worn && !this.Engaged(group))
                {
                    this.Send(leader, { Request: eCeresRequest.Withdraw, Voyage: null }, time);
                    continue;
                }
                if (fleet.OnCharter(group) || order.Offer.Standing && order.Duty === eDuty.Patrol || time - order.Issued < CERES.minimumTenure
                    || this.Committed(group, order)) continue;
            }
            const available = briefs.slice(i + 1).filter(b =>
            {
                if (b.Id === this._run.playerGroup.id && fleet.Staff.Side === eSide.Blue) return false;
                const assigned = fleet.Staff.Order(b.Id);
                if (!assigned) return true;
                return assigned.Duty !== eDuty.Return && assigned.Duty !== eDuty.Search
                    && time - assigned.Issued >= CERES.minimumTenure && !this._results.has(assigned.Id);
            });
            const ahead = !order && (time === 0 || fleet.OnCharter(group) || fleet.ForwardOrder(group)?.Standing
                || group.template === eGroupTemplate.TacticalGroup)
                ? fleet.ForwardOrder(group) : null;
            const choice = ahead ?? fleet.Staff.Choose(brief, time, null, available);
            if (!order) this.Issue(group, choice, time);
            else if (choice.Duty === eDuty.Search && order.Duty !== eDuty.Search
                || choice.Duty === eDuty.Interdict && order.Offer.Voyage === null
                || order.Duty === eDuty.Search && time - order.Issued > CERES.threatLife)
            {
                this.Close(group, order, time, eMissionStatus.Relieved, choice);
            }
        }
        for (const [key, last] of this._reports) if (time - last > CERES.reportInterval) this._reports.delete(key);
    }

    /** A watch may mature while a member is still engaged. Keep its assignment through the contact. */
    private Committed(group: Group, order: Assignment): boolean
    {
        return order.Duty === eDuty.Ambush && this.Engaged(group);
    }

    private Engaged(group: Group): boolean
    {
        return this.Fleet.Members(group).some(ship => ship.controller instanceof AiCaptain && ship.controller.engaged);
    }

    public Update(time: number, review: boolean): void
    {
        const fleet = this.Fleet;
        fleet.Reconcile(time);
        this.Collect(time);
        if (review) this.Review(time);
        for (const group of fleet.Net.groups.slice())
        {
            const order = fleet.Staff.Order(group.id);
            const ship = fleet.Leader(group);
            if (!order || !ship || group.template === eGroupTemplate.Garrison) continue;
            const player = group === this._run.playerGroup;
            if (group.members.length === 1 && ship.blueprint.service === eService.Formation && order.Duty !== eDuty.Return)
            {
                this.Close(group, order, time, eMissionStatus.Relieved, fleet.Staff.Return(fleet.Brief(group)));
                continue;
            }
            const point = order.Offer.Point;
            const pos = ship.helm.s.pos;
            const inside = Math.hypot(point.x - pos.x, point.y - pos.y) <= order.Offer.Radius;
            const checkpoint = order.Pass(pos);
            if (player && checkpoint && this._radio.Connected(ship))
            {
                this._radio.Display(time, 'HQ', 'ORDER ' + order.Id + ' / CHECKPOINT ' + checkpoint + ' OF ' + order.Checkpoints);
            }
            if (order.Duty === eDuty.Depart)
            {
                order.Depart(pos, ship.helm.s.vel);
                if (order.CanComplete && !this._mail.some(s => s.Ship === ship.id && 'kind' in s.Body && s.Body.kind === 'complete'))
                {
                    this.Send(ship, { kind: 'complete', from: ship.id, time, pos: { ...pos }, order: 'recon' }, time);
                }
                continue;
            }
            const escort = fleet.OnCharter(group) && order.Duty === eDuty.Escort;
            if (!escort) order.Attend(time, inside);
            if (player) this._run.missions[this._run.missions.length - 1].held_s = order.Seconds;
            const result = this._results.get(order.Id);
            if (result)
            {
                const interdict = order.Duty === eDuty.Interdict;
                const involved = result.Actor !== null && group.members.includes(result.Actor);
                const done = interdict ? !result.Delivered && involved : result.Delivered && order.CanComplete;
                this.Close(group, order, time, done ? eMissionStatus.Done : eMissionStatus.Relieved);
                continue;
            }
            if (order.Duty === eDuty.Return)
            {
                const port = this._run.map.bases[order.Offer.Port];
                for (const member of fleet.Members(group))
                {
                    if (!this._serviced.has(member.id) && this._yard.Visit(member, port, time, true)) this._serviced.add(member.id);
                }
                if (group.members.every(id => this._serviced.has(id))) this.Close(group, order, time, eMissionStatus.Done);
                continue;
            }
            if (order.Offer.Voyage !== null)
            {
                const bill = this._market.Voyages.find(v => v.Id === order.Offer.Voyage);
                // A diversion by the other desk reaches this net as public news on the next tick.
                if (!bill) continue;
                if ((inside || escort) && order.Duty === eDuty.Escort)
                {
                    const carrier = this._traffic.Carrier(bill);
                    if (carrier)
                    {
                        const target = carrier.helm.s.pos;
                        order.Meet(bill.Id, pos, target);
                        if (escort && order.Met)
                        {
                            fleet.Screen(group, ship, carrier, bill, order);
                            order.Attend(time, Math.hypot(pos.x - target.x, pos.y - target.y) <= CERES.rendezvous);
                        }
                    }
                }
                if (!player && order.Duty === eDuty.Interdict && inside)
                {
                    this._traffic.Divert(bill, ship, time, fleet.Staff.Certificate(bill.Id));
                }
                if (!order.Met && time > (order.Offer.MeetAt ?? bill.Crosses) + CERES.crossingGrace && this._market.Voyages.includes(bill))
                {
                    this.Close(group, order, time, eMissionStatus.Relieved);
                    continue;
                }
            }
            if (escort || player || !order.CanComplete || this.Committed(group, order)) continue;
            // A watch can mature on the inbound coast. Finish braking before volunteering
            // for another post, or a sideways turn can cost the wing its entire return reserve.
            const ready = fleet.Members(group).every(member => !this._radio.Connected(member)
                || Math.hypot(member.helm.s.vel.x, member.helm.s.vel.y) <= CERES.stationSpeed);
            if (ready)
            {
                this.Send(ship, { kind: 'complete', from: ship.id, time, pos: { ...pos }, order: 'recon' }, time);
            }
        }
        for (const signal of this._mail.splice(0))
        {
            const ship = this._run.duel.encounter.ships.find(s => s.id === signal.Ship);
            const group = fleet.Net.groupOf(signal.Ship);
            if (!ship || !group || signal.Group !== group.id || !this._radio.Connected(ship)) continue;
            const order = fleet.Staff.Order(group.id);
            if (order) this.Answer(group, ship, order, signal, time);
        }
    }
}
