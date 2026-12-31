import { Formation } from '../../sim/ai/Formation';
import { createRng, mix } from '../../sim/rng';
import { eGroupTemplate } from '../../sim/ai/enums';
import { SHIPS } from '../../sim/blueprints';
import { eTrackStatus } from '../../sim/sensors/enums';
import { eSide } from '../../sim/ship/enums';
import type { SpaceShip } from '../../sim/ship/spaceShip';
import { add, fromAngle, length, type Vec2 } from '../../sim/vec';
import type { SectorRun } from '../sector';
import { Assignment } from './Assignment';
import type { CeresMarket, Waybill } from './CeresMarket';
import type { CeresRadio } from './CeresRadio';
import { CeresYard } from './CeresYard';
import { CivilCaptain } from './CivilCaptain';
import { eCeresPort, eDispatch, eDuty } from './enums';
import { Passage } from './Passage';
import { CERES } from './tuning';

interface Operator
{
    readonly Ship: SpaceShip;
    readonly Captain: CivilCaptain;
    readonly Home: number;
    readonly Carrier: boolean;
}

/** Private physical roster for a voyage. A contract alone does not place an escort alongside. */
export interface Transport
{
    readonly Template: eGroupTemplate.Transport;
    readonly Voyage: number;
    readonly PrizeShip: number;
    readonly Escorts: readonly number[];
}

/** Public news of a settled voyage. No movement or private account information. */
export interface Settlement
{
    readonly Bill: Waybill;
    readonly Delivered: boolean;
    readonly Actor: number | null;
}

/** Each carrier and contractor takes a single job, kept until a physical outcome or a port call. */
export class CeresTraffic
{
    private readonly _fleet: Operator[] = [];
    private readonly _guarded = new Set<number>();
    private readonly _losses = new Map<number, number>();
    private readonly _settlements: Settlement[] = [];
    private readonly _relief = new Map<number, number>();
    private _serial = 0;
    private _nextReview = 0;

    public constructor(private readonly _run: SectorRun, private readonly _market: CeresMarket,
        private readonly _radio: CeresRadio, private readonly _yard: CeresYard)
    {
        for (let i = eCeresPort.Occator; i <= eCeresPort.Haulani; i++) this.Launch(i, true);
        const origin = createRng(mix(this._run.seed, 7250))() < 0.5 ? eCeresPort.Merv : eCeresPort.Termez;
        this.Launch(origin, false);
        this.Review(0);
    }

    public get Orders(): readonly Assignment[]
    {
        return this._fleet.flatMap(o => o.Captain.Task ? [o.Captain.Task] : []);
    }

    public get Transports(): readonly Transport[]
    {
        return this._market.Voyages.filter(bill => this.Carrier(bill)).map(bill => ({
            Template: eGroupTemplate.Transport, Voyage: bill.Id, PrizeShip: bill.Carrier,
            Escorts: this._fleet.filter(op => op.Captain.Joined && !op.Ship.Destroyed
                && op.Captain.Task?.Offer.Voyage === bill.Id).map(op => op.Ship.id),
        }));
    }

    public Results(): Settlement[] { return this._settlements.splice(0); }

    public Carrier(bill: Waybill): SpaceShip | null
    {
        return this._fleet.find(o => o.Ship.id === bill.Carrier && !o.Ship.Destroyed)?.Ship ?? null;
    }

    private Launch(port: number, carrier: boolean): void
    {
        const captain = new CivilCaptain();
        const ship = this._yard.Launch(eSide.Neutral, carrier ? SHIPS.trader : SHIPS.swift,
            port, { x: 0, y: 0 }, captain.Helm);
        this._fleet.push({ Ship: ship, Captain: captain, Home: port, Carrier: carrier });
    }

    private Distance(ship: SpaceShip, p: Vec2): number
    {
        return Math.hypot(ship.helm.s.pos.x - p.x, ship.helm.s.pos.y - p.y);
    }

    private Assign(op: Operator, time: number, duty: eDuty, port: number, bill: Waybill | null, point?: Vec2): void
    {
        const base = this._run.map.bases[port];
        const offer = { Duty: duty, Port: port, Point: point ?? base.pos, Label: base.name.toUpperCase(),
            Reason: bill ? 'Waybill ' + bill.Id : 'Await charter', Voyage: bill?.Id ?? null,
            Weight: 1, Radius: point ? CERES.rendezvous : CERES.stationRadius, Cause: null };
        const order = new Assignment(++this._serial, eSide.Neutral, op.Ship.id, time, offer);
        if (this._radio.Send(op.Ship, time, order.Id, eDispatch.Order, offer)) op.Captain.Command(order);
    }

    private Home(op: Operator, time: number): void
    {
        op.Captain.Command(null);
        this.Assign(op, time, eDuty.Recover, op.Home, null);
    }

    /** Place a loaded ship on the coasting portion of its registered opening flight. */
    private Underway(ship: SpaceShip, bill: Waybill): void
    {
        const end = this._run.map.bases[bill.To].pos;
        const dx = end.x - bill.Origin.x;
        const dy = end.y - bill.Origin.y;
        const distance = Math.hypot(dx, dy);
        const speed = Passage.Speed(ship.blueprint);
        const ramp = Passage.Ramp(ship.blueprint, speed);
        const seconds = -bill.Departure - ramp / 2;
        const vel = { x: speed * dx / distance, y: speed * dy / distance };
        const state = ship.helm.s;
        state.pos = { x: bill.Origin.x + seconds * vel.x, y: bill.Origin.y + seconds * vel.y };
        state.heading = Math.atan2(vel.y, vel.x);
        state.vel = vel;
        state.propellant *= Passage.AfterBoost(ship.blueprint, 1, speed);
    }

    private Join(hire: Operator, bill: Waybill, ship: SpaceShip): Vec2
    {
        const berth = this._run.map.bases[bill.To].pos;
        const course = Math.atan2(berth.y - bill.Origin.y, berth.x - bill.Origin.x);
        const clearance = Formation.Clearance([ship.blueprint, hire.Ship.blueprint]);
        const offset = fromAngle(course + Math.PI / 2, Math.max(CERES.wingOffset, clearance));
        hire.Captain.Join(ship, offset, add(berth, offset));
        this._guarded.add(bill.Id);
        return offset;
    }

    /** Reconstruct a contract already met before the clock starts, using an actual free skipper. */
    private ResumeEscort(bill: Waybill, ship: SpaceShip): void
    {
        const available = this._fleet.filter(o => !o.Carrier && !o.Captain.Task && this._radio.Connected(o.Ship));
        available.sort((a, b) => this.Distance(a.Ship, bill.Crossing) - this.Distance(b.Ship, bill.Crossing));
        for (const hire of available)
        {
            const guard = hire.Ship;
            const bp = guard.blueprint;
            const transit = Passage.AfterPassage(bp, this.Distance(guard, bill.Crossing), Passage.Speed(bp));
            const carrier = ship.helm.s;
            const fuel = Passage.AfterBoost(bp, transit, length(carrier.vel));
            if (fuel < CERES.lowReserve) continue;
            this.Assign(hire, 0, eDuty.Escort, bill.To, bill, bill.Crossing);
            if (!hire.Captain.Task) continue;
            const state = guard.helm.s;
            state.pos = add(carrier.pos, this.Join(hire, bill, ship));
            state.heading = carrier.heading;
            state.vel = { ...carrier.vel };
            state.propellant *= fuel;
            break;
        }
    }

    /** Shuffle travel phases separately from the order in which the depots bid. */
    private Departures(): number[]
    {
        const random = createRng(mix(this._run.seed, 7244));
        const bands = [...CERES.openingPhases];
        for (let i = bands.length - 1; i > 0; i--)
        {
            const j = Math.floor(random() * (i + 1));
            [bands[i], bands[j]] = [bands[j], bands[i]];
        }
        return bands.map(([min, max]) => min + random() * (max - min));
    }

    private Review(time: number): void
    {
        this._nextReview = time + CERES.review;
        const phases = time === 0 ? this.Departures() : null;
        for (const [port, due] of this._relief)
        {
            if (time < due || !this._yard.Room(1) || !this._market.Service(port, eSide.Neutral)) continue;
            this.Launch(port, port >= eCeresPort.Occator);
            this._relief.delete(port);
        }
        for (const op of this._fleet)
        {
            if (op.Captain.Task || !this._radio.Connected(op.Ship)) continue;
            if (op.Carrier)
            {
                const registered = this._market.Voyages.find(v => v.Carrier === op.Ship.id);
                if (registered)
                {
                    this.Assign(op, time, eDuty.Deliver, registered.To, registered);
                    continue;
                }
                if (!CeresYard.Alongside(op.Ship, this._run.map.bases[op.Home]))
                {
                    this.Home(op, time);
                    continue;
                }
                const phase = phases?.[op.Home - eCeresPort.Occator] ?? 0;
                const bill = this._market.Book(op.Ship.id, op.Home, time, phase);
                if (bill)
                {
                    if (bill.Departure < 0) this.Underway(op.Ship, bill);
                    if (time === 0 && bill.Insured && bill.Crosses < 0) this.ResumeEscort(bill, op.Ship);
                    if (time > 0)
                    {
                        const port = this._run.map.bases[bill.To].name.toUpperCase();
                        this._radio.Notice(time, 'BILL ' + bill.Id + ' / ' + op.Ship.identity.pennant + ' FOR ' + port);
                    }
                    this.Assign(op, time, eDuty.Deliver, bill.To, bill);
                }
                continue;
            }
            // Insured business pays first. A private skipper takes an unprotected lot for ransom
            // only when no contract is open. One job per crossing and one speculative raid at a time.
            const held = this.Orders;
            const jobs = this._market.Voyages.filter(v => !held.some(o => o.Duty === eDuty.Escort && o.Offer.Voyage === v.Id)
                && (v.Insured || !held.some(o => o.Duty === eDuty.Raid))
                && time + Passage.Seconds(this.Distance(op.Ship, v.Crossing), op.Ship.blueprint)
                    <= v.Crosses + CERES.crossingGrace / 2);
            jobs.sort((a, b) => Number(b.Insured) - Number(a.Insured)
                || this.Distance(op.Ship, a.Crossing) - this.Distance(op.Ship, b.Crossing));
            const best = jobs[0];
            if (best) this.Assign(op, time, best.Insured ? eDuty.Escort : eDuty.Raid, best.To, best, best.Crossing);
        }
    }

    /** A funded escort or a naval watch must actually be present when the carrier passes. */
    private Covered(bill: Waybill, ship: SpaceShip): boolean
    {
        const near = (s: SpaceShip): boolean => !s.Destroyed && this.Distance(s, ship.helm.s.pos) <= CERES.rendezvous;
        const hire = this._fleet.find(o => o.Captain.Task?.Duty === eDuty.Escort
            && o.Captain.Task.Offer.Voyage === bill.Id && near(o.Ship));
        const hired = !!hire;
        if (hire && !this._guarded.has(bill.Id) && this.Distance(ship, bill.Crossing) <= CERES.area)
        {
            this.Join(hire, bill, ship);
        }
        return hired || this._run.duel.encounter.ships.some(s => s.identity.side !== eSide.Neutral
            && s.identity.side === bill.Customer && near(s));
    }

    /** A certificate has no position. Crews must identify the hull on their own current plot. */
    public Identified(bill: Waybill, actor: SpaceShip): boolean
    {
        const pennant = this.Carrier(bill)?.identity.pennant;
        return !!pennant && actor.sensors.contacts.Records.some(t => t.status === eTrackStatus.Confirmed
            && (t.iff ?? t.hull ?? t.lastIff)?.pennant === pennant
            && !!t.pos && this.Distance(actor, t.pos) <= CERES.rendezvous);
    }

    /** A diversion is a local encounter, never a roll made from the fleet map. */
    public Divert(bill: Waybill, actor: SpaceShip, time: number, confirmed: eSide | null): boolean
    {
        const carrier = this.Carrier(bill);
        const raid = actor.identity.side === eSide.Neutral;
        if (!carrier || actor.Destroyed || !this._market.Voyages.includes(bill)) return false;
        if (raid && this.Distance(actor, bill.Crossing) > CERES.area) return false;
        if (raid && !this._fleet.some(o => o.Ship === actor && o.Captain.Task?.Duty === eDuty.Raid
            && o.Captain.Task.Offer.Voyage === bill.Id)) return false;
        if (!raid && (confirmed !== bill.Customer || confirmed === eSide.Neutral || confirmed === actor.identity.side
            || !this._radio.Connected(actor) || !this.Identified(bill, actor))) return false;
        if (this.Distance(actor, carrier.helm.s.pos) > CERES.rendezvous || this.Covered(bill, carrier)) return false;
        this.Settle(bill, time, false, actor.id, true);
        return true;
    }

    public AttributeLoss(bill: Waybill, actor: number): void
    {
        this._losses.set(bill.Id, actor);
    }

    private Settle(bill: Waybill, time: number, arrived: boolean, actor: number | null, diverted = false): void
    {
        const settled = arrived ? this._market.Deliver(bill.Id, bill.To, time, this._guarded.has(bill.Id))
            : this._market.Lose(bill.Id, diverted && this._fleet.some(o => o.Ship.id === actor));
        if (!settled) return;
        if (!arrived) this._market.Risk(bill.To, time + CERES.dangerLife);
        this._settlements.push({ Bill: bill, Delivered: arrived, Actor: actor });
        this._guarded.delete(bill.Id);
        const terminal = this._run.map.bases[bill.To].name.toUpperCase();
        const result = arrived ? 'RECEIVED' : diverted ? 'DIVERTED' : 'LOST';
        const receipt = arrived ? ' / +' + bill.Lots + (bill.Lots === 1 ? ' LOT' : ' LOTS') : '';
        this._radio.Notice(time, 'BILL ' + bill.Id + ' / ' + terminal + ' / ' + result + receipt);
        for (const op of this._fleet)
        {
            if (op.Captain.Task?.Offer.Voyage !== bill.Id || op.Ship.Destroyed) continue;
            this._radio.Send(op.Ship, time, op.Captain.Task.Id, eDispatch.Result, result);
            this.Home(op, time);
        }
    }

    public Update(time: number): void
    {
        for (const op of this._fleet.slice())
        {
            const ship = op.Ship;
            const task = op.Captain.Task;
            const bill = this._market.Voyages.find(v => v.Id === task?.Offer.Voyage || v.Carrier === ship.id);
            if (ship.Destroyed)
            {
                if (op.Carrier && bill)
                {
                    this.Settle(bill, time, false, this._losses.get(bill.Id) ?? null);
                    this._losses.delete(bill.Id);
                }
                this._fleet.splice(this._fleet.indexOf(op), 1);
                this._yard.Clear(ship.id);
                this._relief.set(op.Home, time + CERES.replacementDelay);
                continue;
            }
            if (!task) continue;
            const berth = this._run.map.bases[task.Offer.Port];
            const service = CeresYard.Reserve(ship) < CERES.convoyServiceReserve || CeresYard.Worn(ship);
            if (task.Duty === eDuty.Recover)
            {
                if (this._yard.Visit(ship, berth, time, service)) op.Captain.Command(null);
            }
            else if (!bill) this.Home(op, time);
            else if (task.Duty === eDuty.Deliver)
            {
                if (bill.Insured) this.Covered(bill, ship);
                if (this._yard.Visit(ship, berth, time, false)) this.Settle(bill, time, true, null);
            }
            else if (time > bill.Crosses + CERES.crossingGrace && !this._guarded.has(bill.Id))
            {
                this._radio.Send(ship, time, task.Id, eDispatch.Result, 'CLEARED');
                this.Home(op, time);
            }
            else if (task.Duty === eDuty.Raid) this.Divert(bill, ship, time, null);
        }
        if (time >= this._nextReview) this.Review(time);
    }
}
