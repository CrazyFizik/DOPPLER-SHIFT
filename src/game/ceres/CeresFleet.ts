import { Formation } from '../../sim/ai/Formation';
import { AiCaptain } from '../../sim/ai/hunter';
import { ShipRating } from '../../sim/ai/ShipRating';
import { eGroupRole, eGroupTemplate } from '../../sim/ai/enums';
import { GROUP_TEMPLATES, rollGroup } from '../../sim/ai/groupTemplates';
import type { FleetCommand, Group } from '../../sim/ai/fleetCommand';
import { SHIPS } from '../../sim/blueprints';
import { FLEET_PROJECTS } from '../../sim/fleetBlueprints';
import { createRng, mix } from '../../sim/rng';
import { eFaction, eService, eSide } from '../../sim/ship/enums';
import { SHIP_TYPES } from '../../sim/ship/registry';
import type { SpaceShip } from '../../sim/ship/spaceShip';
import { add, fromAngle, length, sub, type Vec2 } from '../../sim/vec';
import type { SectorRun } from '../sector';
import type { Assignment, DutyOffer } from './Assignment';
import type { CeresCommand, GroupBrief } from './CeresCommand';
import type { CeresDeployment, FleetSlot } from './CeresDeployment';
import type { CeresEscort } from './CeresEscort';
import type { CeresMarket, Waybill } from './CeresMarket';
import type { CeresRadio } from './CeresRadio';
import { CeresYard } from './CeresYard';
import { eDispatch, eDuty } from './enums';
import { Passage } from './Passage';
import { CERES } from './tuning';

/** Formation membership stays in FleetCommand. This adapter must deliver an order before sailing. */
export class CeresFleet
{
    private readonly _roster: readonly FleetSlot[];
    private readonly _moored = new Map<number, SpaceShip[]>();
    private readonly _active = new Map<number, Group>();
    private readonly _escorts = new Map<number, DutyOffer>();
    private readonly _joined = new Map<number, number>();
    private readonly _delivered = new Map<number, number>();
    private readonly _replacement = new Map<number, number>();
    private readonly _strength = new Map<number, number>();
    private readonly _dock = new Map<number, number>();
    private _hullLimit: number;
    private _ratingLimit = Infinity;

    public constructor(private readonly _run: SectorRun, public readonly Staff: CeresCommand, public readonly Net: FleetCommand,
        private readonly _yard: CeresYard, private readonly _market: CeresMarket, private readonly _radio: CeresRadio,
        private readonly _deployment: CeresDeployment, private readonly _escort: CeresEscort, private _forward: DutyOffer | null)
    {
        const { sentinel, burevestnik } = SHIPS;
        const republic = Staff.Side === eSide.Blue;
        // F11 already has its own commission. It can never be bought back by the desk.
        this._hullLimit = republic ? CERES.openingHulls.Republic - 1 : CERES.openingHulls.Empire;
        const station = _run.map.bases[Staff.Home];
        const local: DutyOffer = {
            Duty: eDuty.Patrol, Port: Staff.Home, Point: add(station.pos, fromAngle(_deployment.Bearing(Staff.Home), CERES.stationRadius / 2)),
            Label: station.name.toUpperCase() + ' / APPROACH', Reason: 'Watch arrivals and report disturbances.',
            Radius: CERES.area, Weight: 1, Voyage: null, Cause: null, Standing: true,
        };
        const post = Math.floor(createRng(mix(_run.seed, 7248))() * _deployment.EmpirePosts.length);
        const roster: FleetSlot[] = [];
        if (_deployment.Roster) roster.push(..._deployment.Roster(republic, _deployment));
        else if (republic)
        {
            roster.push({ Designs: [burevestnik] }, { Designs: [burevestnik], Opening: local },
                { Designs: [burevestnik], Opening: _deployment.Screen ?? _deployment.Patrol(Staff.Home) });
        }
        else
        {
            const ambush = this.Draw(eGroupTemplate.EscortGroup, 7251);
            const watch = this.Draw(eGroupTemplate.EscortGroup, 7252, local);
            // Each post keeps its own draw stream. The reserve TG takes the next post round.
            const streams = [7245, 7246, 7249];
            const line = this.Draw(eGroupTemplate.TacticalGroup, streams[post], _deployment.EmpirePosts[post]);
            const spare = (post + 1) % streams.length;
            // The first three slots are mandatory. Only optional trailing hulls can stay behind.
            const places = this._hullLimit - ambush.Designs.length - watch.Designs.length - 1;
            roster.push(ambush, watch, { Designs: [sentinel] },
                { ...line, Designs: line.Designs.slice(0, Math.max(3, places)) },
                { ...this.Draw(eGroupTemplate.TacticalGroup, streams[spare], _deployment.EmpirePosts[spare]), Reserve: true },
                { ...this.Draw(eGroupTemplate.EscortGroup, 7247), Reserve: true, Charter: true },
                { Reserve: true, Designs: [sentinel] });
        }
        this._roster = roster;
        for (const [slot, entry] of this._roster.entries())
        {
            const rows = new Formation(fromAngle(this._run.map.axis + slot), CERES.wingOffset, entry.Designs);
            const slots = rows.Berths(entry.Designs.length);
            const berths = entry.Designs.map((bp, i) => this._yard.Commission(Staff.Side, bp, Staff.Home,
                slots[i], { orders: () => [] }));
            this._moored.set(slot, berths);
        }
        this.Mobilize(0);
    }

    public get Moored(): readonly SpaceShip[][] { return Array.from(this._moored.values()); }

    public ForwardOrder(group: Group): DutyOffer | null
    {
        if (this._escorts.has(group.id)) return this._escorts.get(group.id)!;
        if (this._active.get(0) === group && this._forward) return this._forward;
        for (const [index, current] of this._active) if (current === group) return this._roster[index].Opening ?? null;
        return null;
    }

    public OnCharter(group: Group): boolean { return this._escorts.has(group.id); }

    /** Draw the command ship, line and optional light escort from one navy, in catalogue order. */
    private Draw(template: eGroupTemplate, stream: number, opening?: DutyOffer): FleetSlot
    {
        const projects = FLEET_PROJECTS[this.Staff.Side === eSide.Blue ? eFaction.MartianRepublic : eFaction.SolarEmpire];
        const random = createRng(mix(this._run.seed, stream));
        const types = rollGroup(GROUP_TEMPLATES[template], random, t => projects[t].length > 0);
        if (!types) throw new RangeError('Incomplete fleet roster for ' + template);
        const designs = types.map(type =>
        {
            const pool = projects[type];
            return pool[Math.floor(random() * pool.length)];
        });
        return { Template: template, Designs: designs, Opening: opening };
    }

    /** Calls for relief bring a whole detachment in from the outer road of its own base. */
    private Entry(slot: number, home: Vec2): Vec2
    {
        const away = sub(home, this._run.ceres!.Chart.Center);
        const direction = Math.atan2(away.y, away.x) + Math.sin(slot * 2) * Math.PI / 3;
        return add(home, fromAngle(direction, CERES.reliefRange));
    }

    public Leader(group: Group): SpaceShip | null
    {
        return this._run.duel.encounter.ships.find(s => s.id === group.leader && !s.Destroyed) ?? null;
    }

    public Members(group: Group): SpaceShip[]
    {
        return this._run.duel.encounter.ships.filter(s => group.members.includes(s.id) && !s.Destroyed);
    }

    /** Detached status is a property of the current formation. A lone formation survivor recovers. */
    public Brief(group: Group): GroupBrief
    {
        const leader = this.Leader(group)!;
        const ships = this.Members(group);
        return {
            Id: group.id, Template: group.template, Pos: { ...leader.helm.s.pos }, Project: leader.blueprint,
            Rating: ships.reduce((sum, s) => sum + ShipRating.Available(s), 0),
            Fuel: Math.min(...ships.map(CeresYard.Reserve)),
            DeltaV: Math.min(...ships.map(s => Passage.Budget(s.blueprint, CeresYard.Reserve(s)))),
            Moving: Math.max(...ships.map(s => Math.hypot(s.helm.s.vel.x, s.helm.s.vel.y))),
            Direct: group === this._run.playerGroup,
            Count: ships.length, Members: group.members,
            Speed: Passage.Group(ships.map(s => s.blueprint)),
            Detached: group.template !== eGroupTemplate.Garrison && ships.length === 1 && leader.blueprint.service === eService.Independent,
            Recovering: group.template !== eGroupTemplate.Garrison && ships.length === 1 && leader.blueprint.service === eService.Formation,
            Worn: ships.some(CeresYard.Worn),
        };
    }

    /** An active formation keeps its missing berths until it can regroup at a port. */
    private Rating(slot: number): number
    {
        return this._roster[slot].Designs.reduce((sum, bp) => sum + ShipRating.Design(bp), 0);
    }

    private Priority(slot: number, time: number): number
    {
        const entry = this._roster[slot];
        if (time === 0) return slot === 0 ? 0 : slot === 1 ? 1 : 2;
        if (entry.Charter) return 1;
        if (entry.Template === eGroupTemplate.TacticalGroup && !this._replacement.has(slot)) return 2;
        if (this._replacement.has(slot)) return 3;
        return entry.Reserve ? 5 : 4;
    }

    public Mobilize(time: number): void
    {
        const staff = this.Staff;
        let hullsUsed = 0;
        let ratingUsed = 0;
        const candidates: number[] = [];
        for (const [slot, entry] of this._roster.entries())
        {
            if (this._active.has(slot) || time < (this._replacement.get(slot) ?? 0))
            {
                hullsUsed += entry.Designs.length;
                ratingUsed += this.Rating(slot);
            }
            else if (time > 0 || !entry.Reserve) candidates.push(slot);
        }
        candidates.sort((a, b) => this.Priority(a, time) - this.Priority(b, time));
        for (const slot of candidates)
        {
            const entry = this._roster[slot];
            const designs = entry.Designs;
            if (hullsUsed + designs.length > this._hullLimit || ratingUsed + this.Rating(slot) > this._ratingLimit) continue;
            const home = this._run.map.bases[staff.Home].pos;
            if (time > 0 && !this._yard.Room(designs.length)) continue;
            const escort = entry.Charter;
            const held = this._moored.get(slot);
            const entryPoint = time > 0 && !this._dock.has(slot) ? this.Entry(slot, home) : null;
            const sortie = escort ? this._escort.Detail(staff.Side, entryPoint ?? held?.[0].helm.s.pos ?? home, designs, time) : null;
            if (escort && !sortie) continue;
            const cost = this._dock.has(slot) ? 0 : designs.length * CERES.serviceCost;
            if (time > 0 && cost > 0 && !this._market.Pay(staff.Side, cost)) continue;
            hullsUsed += designs.length;
            ratingUsed += this.Rating(slot);
            const guard = entry.Template === eGroupTemplate.Garrison;
            const angle = guard ? this._deployment.Bearing(staff.Home)
                : this._run.map.axis + slot * 2 + (staff.Side === eSide.Red ? Math.PI : 0);
            const away = time === 0 && slot === 0 && this._forward;
            const opening = time === 0 ? sortie ?? entry.Opening : undefined;
            const sailing = opening && sortie ? this._market.Voyages.find(v => v.Id === sortie.Voyage) : null;
            const scout = time === 0 && slot === 0 && staff.Side === eSide.Blue;
            const post = entryPoint ?? (sailing && opening ? add(opening.Point, this._escort.Offset(sailing, designs))
                : away ? away.Point : opening?.Point ?? (scout ? this._deployment.Scout
                    : add(home, fromAngle(angle, CERES.stationRadius / 2))));
            const road = away ? away.Road : opening?.Road;
            const axis = road ? sub(road, post)
                : opening ? sub(this._run.map.bases[opening.Port].pos, post) : fromAngle(angle);
            const formation = new Formation(axis, CERES.wingOffset, designs);
            const offsets = Array.from(designs.keys(), i => formation.Offset(i));
            const berth = this._dock.get(slot) ?? staff.Home;
            const pool = held?.slice() ?? [];
            const hulls = designs.map((bp, i) =>
            {
                const index = pool.findIndex(s => s.blueprint === bp);
                if (index !== -1) return pool.splice(index, 1)[0];
                const fresh = this._yard.Commission(staff.Side, bp, berth, offsets[i], { orders: () => [] });
                const velocity = this._run.map.bases[berth].velocity;
                if (velocity) fresh.helm.s.vel = { ...velocity };
                return fresh;
            });
            this._moored.delete(slot);
            this._dock.delete(slot);
            for (const [i, ship] of hulls.entries())
            {
                ship.AssignController(new AiCaptain([], this._run.duel.encounter.timeTicks, mix(this._run.seed, ship.id)));
                if (time === 0 || entryPoint) ship.helm.s.pos = add(post, offsets[i]);
                this._yard.Activate(ship);
            }
            if (away && hulls.some(ship => !this._radio.Connected(ship)))
            {
                // Pick the first neighbouring berth with a working port relay, before
                // dispatch. Preserve the offsets and the same contested road.
                const toward = Math.atan2(home.y - post.y, home.x - post.x);
                for (let i = 1; i <= CERES.relayTrials; i++)
                {
                    const point = add(post, fromAngle(toward, i * CERES.stationRadius));
                    for (const [j, ship] of hulls.entries()) ship.helm.s.pos = add(point, offsets[j]);
                    if (!hulls.every(ship => this._radio.Connected(ship))) continue;
                    this._forward = { ...away, Point: point };
                    break;
                }
                if (this._forward === away)
                {
                    for (const [i, ship] of hulls.entries()) ship.helm.s.pos = add(post, offsets[i]);
                }
            }
            // Only the initial watch has already travelled. Replacements leave the yard in real time.
            if (away || opening || scout)
            {
                const point = hulls[0].helm.s.pos;
                const leg = Math.hypot(point.x - home.x, point.y - home.y);
                const speed = Passage.Group(designs);
                const carrier = sailing && opening ? this._escort.Carrier(opening) : null;
                for (const ship of hulls)
                {
                    const fuel = Passage.AfterPassage(ship.blueprint, leg, speed);
                    const state = ship.helm.s;
                    if (carrier)
                    {
                        state.vel = { ...carrier.helm.s.vel };
                        state.heading = carrier.helm.s.heading;
                    }
                    state.propellant *= Passage.AfterBoost(ship.blueprint, fuel, length(state.vel));
                }
            }
            const role = hulls.length === 1 && !guard ? eGroupRole.Hunter : eGroupRole.Patrol;
            const group = this.Net.form(hulls, role, { kind: 'patrol', route: [] }, formation, undefined, entry.Template);
            this._active.set(slot, group);
            this._strength.set(slot, hulls.length);
            if (sortie) this._escorts.set(group.id, sortie);
            this._replacement.delete(slot);
        }
        if (time === 0)
        {
            this._hullLimit = hullsUsed;
            this._ratingLimit = ratingUsed;
        }
    }

    public DueForRelief(group: Group, time: number): boolean
    {
        for (const [slot, current] of this._active)
        {
            if (current === group) return time >= (this._replacement.get(slot) ?? Infinity);
        }
        return false;
    }

    /** Meeting the merchant changes the naval helm, never fleet membership or the merchant's orders. */
    public Screen(group: Group, leader: SpaceShip, carrier: SpaceShip, bill: Waybill, order: Assignment): void
    {
        if (this._joined.get(group.id) === leader.id || this._delivered.get(leader.id) !== order.Id) return;
        if (!carrier.transponder.On || !this._radio.Connected(leader) || !this._radio.Connected(carrier)
            || length(sub(leader.helm.s.pos, carrier.helm.s.pos)) > CERES.rendezvous) return;
        this._escort.Follow(leader, carrier, bill, this.Members(group).map(ship => ship.blueprint), () => this.Members(group).length + 1);
        this._joined.set(group.id, leader.id);
    }

    public Intact(group: Group): boolean
    {
        for (const [slot, current] of this._active)
        {
            if (current === group) return this._roster[slot].Designs.length === group.members.length;
        }
        return false;
    }

    /** A serviced escort waits where it docked. Its actual ships and pennants sail again. */
    public Moor(group: Group, port: number): void
    {
        const ships = this.Members(group);
        for (const [slot, active] of this._active)
        {
            if (active !== group) continue;
            this._active.delete(slot);
            // Rotate a depleted detail off the station as a unit. Its replacement
            // must cross the outer road. Only an intact charter can sail from here.
            const intact = ships.length === this._roster[slot].Designs.length;
            if (intact)
            {
                this._moored.set(slot, ships);
                this._dock.set(slot, port);
            }
            this._strength.delete(slot);
            this._escorts.delete(group.id);
            this._joined.delete(group.id);
            this.Net.groups.splice(this.Net.groups.indexOf(group), 1);
            const world = this._run.duel.encounter;
            for (const id of group.members) world.Depart(id);
            for (const ship of ships)
            {
                if (intact) this._yard.Moor(ship, this._run.map.bases[port]);
                else this._yard.Clear(ship.id);
                this._delivered.delete(ship.id);
            }
            return;
        }
    }

    public Reconcile(time: number): void
    {
        this.Net.reconcile(this._run.duel.encounter.ships);
        for (const id of this._delivered.keys()) if (!this.Net.groupOf(id)) this._delivered.delete(id);
        for (const [slot, group] of this._active)
        {
            if (group.members.length === this._strength.get(slot)) continue;
            this._strength.set(slot, group.members.length);
            this.Staff.Disruption(time);
            this._replacement.set(slot, time + CERES.replacementDelay * (1 - this.Staff.Commitment(time) / 2));
            if (group.members.length) continue;
            this._strength.delete(slot);
            this._escorts.delete(group.id);
            this._joined.delete(group.id);
            this.Staff.Close(group.id, time, false);
            this._active.delete(slot);
            this.Net.groups.splice(this.Net.groups.indexOf(group), 1);
        }
    }

    public Issue(group: Group, offer: DutyOffer, time: number): Assignment | null
    {
        const leader = this.Leader(group);
        if (!leader || !this._radio.Connected(leader)) return null;
        const brief = this.Brief(group);
        const range = Math.hypot(brief.Pos.x - offer.Point.x, brief.Pos.y - offer.Point.y);
        const code = group.template && GROUP_TEMPLATES[group.template].code;
        const counts = new Map<string, number>();
        for (const member of this.Members(group))
        {
            const type = SHIP_TYPES[member.blueprint.shipType].prefix;
            counts.set(type, (counts.get(type) ?? 0) + 1);
        }
        const unit = {
            Call: (code ? code + ' ' : '') + leader.identity.pennant,
            Roster: Array.from(counts, ([type, count]) => count + ' ' + type).join(' + '),
        };
        const assigned = this.Staff.Issue(group.id, offer, time, brief.Rating, range, unit);
        this.Sail(group, assigned, time, brief);
        return assigned;
    }

    /** Share only the alert with other linked recipients of this order. Each ship keeps its own picture. */
    private Alert(group: Group, order: Assignment, recipient: number): boolean
    {
        const members = this.Members(group);
        const receiver = members.find(ship => ship.id === recipient);
        if (!receiver || this._delivered.get(recipient) !== order.Id) return false;
        if (receiver.controller instanceof AiCaptain && receiver.controller.alerted) return true;
        return members.some(ship => ship !== receiver && this._delivered.get(ship.id) === order.Id
            && ship.controller instanceof AiCaptain && ship.controller.alerted
            && this._radio.Connected(ship) && this._radio.Connected(receiver));
    }

    /** Keep the last delivered order on a disconnected wing. Catch up at the next review. */
    public Sail(group: Group, order: Assignment, time: number, brief: GroupBrief): void
    {
        const offer = order.Offer;
        const prior = group.task.kind === 'patrol' && this._delivered.get(group.leader) === order.Id
            ? group.task.route[0] : null;
        const docking = order.Duty === eDuty.Return;
        // Replanning a fixed stop every 10 minutes on a moving orbit keeps restarting the pilot.
        // Let the group settle. Recompute only after a missed arrival or a long wait for stores.
        const missed = docking && prior && (brief.Moving ?? 0) <= CERES.stationSpeed
            && Math.hypot(brief.Pos.x - prior.x, brief.Pos.y - prior.y) < CERES.stationRadius
            && Math.hypot(prior.x - offer.Point.x, prior.y - offer.Point.y) > CERES.stationRadius * 0.7;
        const recipients = new Set<number>();
        for (const ship of this.Members(group))
        {
            if (this._delivered.get(ship.id) !== order.Id || group.legRecipients?.has(ship.id) === false)
            {
                if (!this._radio.Send(ship, time, order.Id, eDispatch.Order, offer, offer.Cause)) continue;
                this._delivered.set(ship.id, order.Id);
                recipients.add(ship.id);
            }
            else if (missed && this._radio.Connected(ship)) recipients.add(ship.id);
        }
        if (!recipients.size) return;
        const range = Math.hypot(brief.Pos.x - offer.Point.x, brief.Pos.y - offer.Point.y);
        const urgent = brief.Detached && (offer.Duty === eDuty.Search || offer.Duty === eDuty.Interdict);
        const speed = Passage.Dispatch(brief.Project, brief.Fuel, range, brief.Speed, urgent);
        const point = docking ? prior && !missed ? prior : this.Staff.Arrival(brief, offer.Port, time) : offer.Point;
        const ambush = offer.Duty === eDuty.Ambush ? { ...(offer.Road ?? point) } : undefined;
        const alert = ambush ? (recipient: number): boolean => this.Alert(group, order, recipient) : undefined;
        const post = ambush || offer.Duty === eDuty.Patrol || offer.Duty === eDuty.Guard
            ? { center: { ...point }, radius_km: offer.Radius, ambush, alert,
                stationary: group.template === eGroupTemplate.Garrison,
                concealed: offer.Duty === eDuty.Ambush && (!!offer.Road || group.template === eGroupTemplate.TacticalGroup) } : undefined;
        this.Net.sail(group, [{ ...point }], speed, recipients, post);
    }
}
