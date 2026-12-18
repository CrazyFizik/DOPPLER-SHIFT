import { mix, createRng } from '../../sim/rng';
import type { Vec2 } from '../../sim/vec';
import { eSide } from '../../sim/ship/enums';
import type { CeresChart } from './CeresChart';
import { eCeresPort } from './enums';
import { CERES } from './tuning';
import { SHIPS } from '../../sim/blueprints';
import { Passage } from './Passage';

/** A bill of lading. The cargo belongs to this passage only. */
export interface Waybill
{
    readonly Id: number;
    readonly Carrier: number;
    readonly Customer: eSide;
    readonly From: number;
    readonly To: number;
    readonly Departure: number;
    readonly Due: number;
    readonly Origin: Vec2;
    readonly Crossing: Vec2;
    readonly Crosses: number;
    readonly Escrow: number;
    readonly Lots: number;
    readonly Insured: boolean;
}

/** One delivery of service lots per load. Matching uses money and registered movements, never the player's position. */
export class CeresMarket
{
    private readonly _stock: number[];
    private readonly _money: Record<eSide, number> = { blue: CERES.allowance, red: CERES.allowance, neutral: CERES.allowance };
    private readonly _voyages: Waybill[] = [];
    private readonly _options = new Map<number, { Side: eSide; At: number }>();
    private readonly _riskUntil = new Map<number, number>();
    private _next = 1;
    private _production = CERES.production as number;
    private _payday = CERES.creditPeriod as number;
    private _consumption = CERES.consumptionPeriod as number;
    private _yards = 0;
    private _contractors = 0;
    private _delivered = 0;
    private _lost = 0;

    public constructor(private readonly _chart: CeresChart, seed: number)
    {
        const random = createRng(mix(seed, 518));
        this._stock = _chart.Map.bases.map(b => b.id >= eCeresPort.Occator
            ? CERES.stockCap : 1 + Math.floor(random() * (CERES.stockCap - 2)));
    }

    public get Voyages(): readonly Waybill[] { return this._voyages; }
    public get Delivered(): number { return this._delivered; }
    public get Lost(): number { return this._lost; }
    public get ContractorPay(): number { return this._contractors; }

    public get TotalCredits(): number
    {
        return Object.values(this._money).reduce((a, b) => a + b, 0) + this._yards + this._contractors
            + this._voyages.reduce((sum, trip) => sum + trip.Escrow, 0);
    }

    public Balance(side: eSide): number { return this._money[side]; }
    public Stock(port: number): number { return this._stock[port]; }

    public Update(time: number): void
    {
        // Absolute production ticks let the same book run headlessly at coarse decision intervals.
        while (time >= Math.min(this._production, this._payday, this._consumption))
        {
            if (this._consumption <= Math.min(this._production, this._payday))
            {
                for (let p = eCeresPort.Khiva; p <= eCeresPort.Termez; p++)
                {
                    if (this._stock[p] > 0) this._stock[p]--;
                }
                this._consumption += CERES.consumptionPeriod;
            }
            else if (this._payday <= this._production)
            {
                for (const side of Object.values(eSide))
                {
                    this._money[side] = Math.max(this._money[side], CERES.allowance);
                }
                this._payday += CERES.creditPeriod;
            }
            else
            {
                for (const orbit of this._chart.Orbits)
                {
                    this._stock[orbit.Base] = Math.min(CERES.stockCap, this._stock[orbit.Base] + 1);
                }
                this._production += CERES.production;
            }
        }
    }

    public Pay(side: eSide, amount: number): boolean
    {
        if (amount <= 0 || this._money[side] < amount) return false;
        this._money[side] -= amount;
        this._yards += amount;
        return true;
    }

    public Service(port: number, side: eSide): boolean
    {
        if (!(this._stock[port] > 0) || !this.Pay(side, CERES.serviceCost)) return false;
        this._stock[port]--;
        return true;
    }

    /** Only a reported incident affects future freight. The underlying route still exists. */
    public Risk(port: number, until: number): void
    {
        this._riskUntil.set(port, Math.max(until, this._riskUntil.get(port) ?? 0));
    }

    public Danger(port: number, time: number): boolean
    {
        return (this._riskUntil.get(port) ?? 0) > time;
    }

    /** A local cooperative gives the latest reported watch first refusal. Ties stay civil. */
    public Cover(port: number, side: eSide, time: number): void
    {
        if (port !== eCeresPort.Merv && port !== eCeresPort.Termez) return;
        const prior = this._options.get(port);
        if (prior && time < prior.At) return;
        const tie = prior && time === prior.At && prior.Side !== side;
        this._options.set(port, { Side: tie ? eSide.Neutral : side, At: time });
    }

    public Option(port: number, time: number): eSide
    {
        const charter = this._options.get(port);
        if (charter && time - charter.At < CERES.coverageLife) return charter.Side;
        return this._chart.Map.bases[port].side;
    }

    public Book(carrier: number, from: number, now: number, underway = 0): Waybill | null
    {
        if (!(this.Stock(from) > 0) || this._voyages.some(v => v.Carrier === carrier)) return null;
        let escrow = 0;
        let lots = 0;
        let insured = false;
        const stations = this._chart.Map.bases;
        const origin = stations[from].pos;
        let customer = eSide.Neutral;
        let best = 0;
        let destination = -1;
        let duration = 0;
        for (const lane of this._chart.Map.lanes)
        {
            if (lane.from !== from) continue;
            const port = stations[lane.to];
            const inbound = this._voyages.reduce((n, v) => v.To === port.id ? n + v.Lots : n, 0);
            const need = CERES.stockCap - this.Stock(port.id) - inbound;
            const option = this.Option(port.id, now);
            const protect = this.Danger(lane.to, now) || this.Stock(port.id) <= CERES.insureAt;
            const price = CERES.supplyPrice + CERES.freight + (protect ? CERES.escortFee : 0);
            const buyer = this._money[option] >= price + CERES.serviceCost ? option : port.side;
            if (need <= 0 || this._money[buyer] < price + CERES.serviceCost) continue;
            const flight = Passage.Seconds(Math.hypot(port.pos.x - origin.x, port.pos.y - origin.y), SHIPS.trader);
            const margin = CERES.freight - CERES.serviceCost;
            const value = need * margin / (flight + CERES.serviceSeconds);
            if (value <= best) continue;
            best = value;
            lots = Math.min(need, this.Stock(from), CERES.cargoLots);
            escrow = price;
            insured = protect;
            destination = lane.to;
            customer = buyer;
            duration = flight;
        }
        if (destination < 0) return null;
        // An opening voyage was booked before the run. Solve its historical departure on the
        // same moving chart. All subsequent charters leave from the actual berth at booking.
        const orbit = this._chart.Orbits.find(o => o.Base === from)!;
        let start = { ...origin };
        let departure = now;
        const end = stations[destination].pos;
        if (underway > 0)
        {
            for (let i = 0; i < 5; i++)
            {
                departure = now - Math.round(underway * duration);
                start = this._chart.Position(orbit, departure);
                duration = Passage.Seconds(Math.hypot(end.x - start.x, end.y - start.y), SHIPS.trader);
            }
        }
        const trip: Waybill = Object.freeze({
            Id: this._next++, Carrier: carrier, Customer: customer, From: from, To: destination, Origin: start,
            Crossing: { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 },
            Crosses: Math.round(departure + duration / 2),
            Departure: departure, Due: Math.ceil(departure + duration + CERES.response), Escrow: escrow,
            Insured: insured, Lots: lots,
        });
        this._stock[from] -= lots;
        this._money[customer] -= escrow;
        this._voyages.push(trip);
        return trip;
    }

    /** An overdue load is accepted for a lower fee. Escrow and stock settle exactly once. */
    public Deliver(id: number, port: number, time: number, guarded = false): boolean
    {
        const trip = this._voyages.find(v => v.Id === id);
        if (!trip || trip.To !== port || time < trip.Departure || this._stock[port] + trip.Lots > CERES.stockCap) return false;
        this._voyages.splice(this._voyages.indexOf(trip), 1);
        this._stock[port] += trip.Lots;
        this._delivered++;
        const refund = time > trip.Due ? CERES.freight / 2 : 0;
        const premium = trip.Insured ? CERES.escortFee : 0;
        this._money[trip.Customer] += refund + (guarded ? 0 : premium);
        this._money[eSide.Neutral] += CERES.freight - refund;
        if (guarded) this._contractors += premium;
        this._yards += CERES.supplyPrice;
        return true;
    }

    /** Cargo lost to a private raid pays a ransom from the deposit, other losses refund it. */
    public Lose(id: number, seized = false): boolean
    {
        const trip = this._voyages.find(v => v.Id === id);
        if (!trip) return false;
        this._voyages.splice(this._voyages.indexOf(trip), 1);
        const ransom = seized ? CERES.supplyPrice : 0;
        this._money[trip.Customer] += trip.Escrow - ransom;
        this._contractors += ransom;
        this._lost++;
        return true;
    }
}
