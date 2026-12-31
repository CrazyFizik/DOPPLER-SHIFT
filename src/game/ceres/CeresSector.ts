import type { Vec2 } from '../../sim/vec';
import { ShipRating } from '../../sim/ai/ShipRating';
import type { Report } from '../../sim/ai/hunter';
import type { SpaceObject } from '../../sim/environment';
import { eObjectKind } from '../../sim/sensors/enums';
import { encounterTime } from '../../sim/ship/encounter';
import { eSide } from '../../sim/ship/enums';
import { sideNames } from '../../sim/factions';
import type { SpaceShip } from '../../sim/ship/spaceShip';
import type { SectorRun } from '../sector';
import type { Base } from '../sectorMap';
import type { Assignment } from './Assignment';
import type { CeresChart } from './CeresChart';
import { CeresCommand, type Observation } from './CeresCommand';
import { CeresDeployment, type CeresRoster } from './CeresDeployment';
import { CeresDesk } from './CeresDesk';
import { CeresEscort } from './CeresEscort';
import { CeresFleet } from './CeresFleet';
import { CeresMarket } from './CeresMarket';
import { CeresRadio } from './CeresRadio';
import { CeresTraffic } from './CeresTraffic';
import { KhivaApproach } from './KhivaApproach';
import { CeresYard, type YardProgress } from './CeresYard';
import { eCeresPort, eCeresRequest, eDispatch, eDuty } from './enums';
import { CERES } from './tuning';

/** Departure board as published by port control. No buyer, balance or ship telemetry. */
export interface Sailing
{
    readonly Id: number;
    readonly Carrier: number;
    readonly Name: string;
    readonly From: number;
    readonly To: number;
    readonly Crossing: Vec2;
    readonly Origin: Vec2;
    readonly Crosses: number;
    readonly Due: number;
}

/** One persistent chart and encounter. No rounds, mission queue, kill thresholds or victory timer. */
export class CeresSector
{
    public readonly Radio: CeresRadio;
    public readonly Market: CeresMarket;
    public readonly Traffic: CeresTraffic;
    public readonly Republic: CeresCommand;
    public readonly Empire: CeresCommand;
    private readonly _yard: CeresYard;
    private readonly _republic: CeresDesk;
    private readonly _empire: CeresDesk;
    private readonly _beacons: SpaceObject[];
    private _review: number = CERES.review;
    private _time = 0;

    public constructor(private readonly _run: SectorRun, public readonly Chart: CeresChart, roster?: CeresRoster)
    {
        const environment = _run.duel.encounter.environment;
        this._beacons = environment.objects.slice(-_run.map.bases.length);
        environment.objects.push({
            id: environment.nextId++, kind: eObjectKind.Asteroid, pos: { ...Chart.Center }, vel: { x: 0, y: 0 },
            radius_km: CERES.radius, rcs: 0.2 * Math.PI * (CERES.radius * 1000) ** 2, ir: 0,
        });
        this.Move(0);
        this.Radio = new CeresRadio(_run);
        this.Market = new CeresMarket(Chart, _run.seed);
        this._yard = new CeresYard(_run, this.Market);
        this.Traffic = new CeresTraffic(_run, this.Market, this.Radio, this._yard);
        const road = new KhivaApproach(_run.seed, Chart, this.Market);
        const deployment = new CeresDeployment(_run.seed, _run.map, this.Market, roster);
        this.Republic = new CeresCommand(eSide.Blue, Chart, this.Market, {
            Gate: road.Gate, SurveyStart: road.SurveyStart, Crossing: road.Crossing, Depot: road.Depot, Bill: road.Bill,
        });
        this.Empire = new CeresCommand(eSide.Red, Chart, this.Market);
        const escort = new CeresEscort(Chart, this.Market, this.Traffic, this.Radio);
        const desk = (staff: CeresCommand): CeresDesk =>
        {
            const net = staff === this.Republic ? _run.republic : _run.command;
            const fleet = new CeresFleet(_run, staff, net, this._yard, this.Market, this.Radio, deployment, escort,
                staff === this.Empire ? road.Patrol : null);
            return new CeresDesk(_run, fleet, this.Radio, this.Market, this.Traffic, this._yard);
        };
        this._republic = desk(this.Republic);
        this._empire = desk(this.Empire);
        this._republic.Review(0);
        this._empire.Review(0);
        this.Dock(0);
        _run.duel.encounter.onDamage = (source, target, lost, time) => this.Account(source, target, lost, time);
    }

    /** Attribute only direct outcomes. A freight certificate ends with the named crossing. */
    private Account(source: SpaceShip, target: SpaceShip, lost: boolean, time: number): boolean
    {
        if (source === target || this._run.over || this._run.duel.player.Destroyed) return false;
        const side = source.identity.side;
        const player = source === this._run.duel.player;
        const other = target.identity.side;
        const staff = side === eSide.Blue ? this.Republic : side === eSide.Red ? this.Empire : null;
        if (staff && other !== side && other !== eSide.Neutral)
        {
            if (lost && player)
            {
                this._run.kills++;
                this._run.score += Math.round(ShipRating.Design(target.blueprint) / CERES.ratingPerPoint);
            }
            return true;
        }
        const bill = this.Market.Voyages.find(v => v.Carrier === target.id);
        if (bill && bill.Customer !== side && bill.Customer !== eSide.Neutral && staff?.Certificate(bill.Id) === bill.Customer)
        {
            if (lost) this.Traffic.AttributeLoss(bill, source.id);
            return true;
        }
        const fine = Math.min(this.Market.Balance(side), CERES.incidentCost);
        this.Market.Pay(side, fine);
        if (player)
        {
            this._run.collateralHits++;
            if (lost && other === eSide.Neutral) this._run.civiliansLost++;
            this._run.score -= CERES.incidentPenalty;
            // A fine discloses a charge, not the identity of an unseen hull.
            this.Radio.Display(time, 'LOG', 'INCIDENT / FINE ' + fine + ' CR');
        }
        return false;
    }

    /** Physical reserves in port for the director. The bridge sees only its own net. */
    public Moored(side: eSide): readonly SpaceShip[][]
    {
        if (side === eSide.Neutral) return [];
        return (side === eSide.Blue ? this._republic : this._empire).Fleet.Moored;
    }

    public get Current(): Assignment { return this.Republic.Order(this._run.playerGroup.id)!; }
    public get Completed(): number { return this._republic.Completed; }
    public get Fields(): readonly { center: Vec2; radius_km: number }[]
    {
        return this._run.duel.encounter.environment.fields;
    }
    public get Connected(): boolean { return this.Radio.Connected(this._run.duel.player); }

    /** Only delivered destinations are shared. There is no live track of the allied ships. */
    public get AlliedOrders(): readonly Assignment[]
    {
        return this.Connected ? this.Republic.Orders.filter(o => o.Group !== this._run.playerGroup.id) : [];
    }

    /** The bridge repeats a recent fleet report. An opponent's assignment stays private. */
    public get AlliedFix(): Observation | null
    {
        if (!this.Connected) return null;
        const own = this._run.duel.player.id;
        return this.Republic.Fixes(this._time).filter(report => report.Source !== own && report.Cause > 0
            && !report.Lost && this._time - report.Time <= CERES.advisory).at(-1) ?? null;
    }

    /** What other ships last reported over the net, one place for each contact of each ship. Our own reports are left out. */
    public get FleetReports(): readonly Observation[]
    {
        if (!this.Connected) return [];
        const own = this._run.duel.player.id;
        return this.Republic.Fixes(this._time).filter(report => report.Source !== own && report.Call !== '')
            .slice(-CERES.chartedReports);
    }

    public get Sailings(): readonly Sailing[]
    {
        if (!this.Connected) return [];
        return this.Market.Voyages.map(bill =>
        {
            const id = this.Traffic.Carrier(bill)?.identity;
            return { Id: bill.Id, Name: id ? id.pennant + ' ' + id.name : 'MS', Carrier: bill.Carrier,
                From: bill.From, To: bill.To, Origin: bill.Origin, Crossing: bill.Crossing, Crosses: bill.Crosses, Due: bill.Due };
        });
    }

    public Certificate(bill: number): eSide | null { return this.Republic.Certificate(bill); }

    public Request(request: eCeresRequest, voyage: number | null = null): boolean
    {
        if (this._run.over || !this.Connected) return false;
        return this._republic.Send(this._run.duel.player, { Request: request, Voyage: voyage }, encounterTime(this._run.duel.encounter));
    }

    public Report(report: Report): boolean
    {
        if (this._run.over || report.from !== this._run.duel.player.id) return false;
        return this._republic.Send(this._run.duel.player, report, report.time);
    }

    /** A registry search never doubles as a range finder. Only the local picture unlocks a call. */
    public CanDivert(id: number): boolean
    {
        if (this.Certificate(id) !== eSide.Red || !this.Connected) return false;
        const bill = this.Market.Voyages.find(v => v.Id === id);
        return !!bill && this.Traffic.Identified(bill, this._run.duel.player);
    }

    /** The certificate itself authorizes a local diversion. It does not replace the standing order. */
    public Divert(id: number): boolean
    {
        const bill = this.Market.Voyages.find(v => v.Id === id);
        if (!bill || !this.CanDivert(id)) return false;
        const now = encounterTime(this._run.duel.encounter);
        const sent = this.Traffic.Divert(bill, this._run.duel.player, now, this.Certificate(id));
        if (!sent) this.Radio.Display(now, 'PORT', 'BILL ' + id + ' / DIVERSION REFUSED');
        return sent;
    }

    /** The closest stocked service desk may be a free port. SOS uses the public beacon. */
    public Depot(ship: SpaceShip): Base
    {
        const pos = ship.helm.s.pos;
        const range = (b: Base): number => Math.hypot(b.pos.x - pos.x, b.pos.y - pos.y);
        const friendly = this.Chart.Map.bases.filter(b => b.side === eSide.Neutral || b.side === ship.identity.side);
        friendly.sort((a, b) => range(a) - range(b));
        return friendly.find(b => this.Market.Stock(b.id) > 0) ?? friendly[0];
    }

    public Rescue(ship: SpaceShip): Base | null
    {
        if (!this._yard.Room(1)) return null;
        const port = this.Depot(ship);
        return this.Market.Service(port.id, ship.identity.side) ? port : null;
    }

    public Tender(port: number, kind: string): boolean
    {
        const now = encounterTime(this._run.duel.encounter);
        const player = this._run.duel.player;
        const call = this.Radio.Send(player, now, this.Current.Id, eDispatch.Request, kind);
        if (!call) return false;
        const paid = this.Market.Service(port, player.identity.side);
        const result = paid ? this.Chart.Map.bases[port].name.toUpperCase() + ' / TENDER FUNDED' : 'NO STORES OR CREDIT';
        this.Radio.Send(player, now, this.Current.Id, eDispatch.Reply, result, call.Id);
        this.Radio.Display(now, 'YARD', result);
        return paid;
    }

    /** Advance the chart and the physical beacons together, including their instantaneous velocity. */
    private Move(time: number): void
    {
        this.Chart.Update(time);
        for (const orbit of this.Chart.Orbits)
        {
            const beacon = this._beacons[orbit.Base];
            const port = this.Chart.Map.bases[orbit.Base];
            beacon.pos = { ...port.pos };
            beacon.vel.x = port.velocity!.x;
            beacon.vel.y = port.velocity!.y;
        }
    }

    public Service(time: number): YardProgress | null
    {
        return this._yard.Progress(this._run.duel.player.id, time);
    }

    private Dock(time: number): void
    {
        const player = this._run.duel.player;
        const station = this.Chart.Map.bases.find(b => b.side !== eSide.Red && CeresYard.Alongside(player, b));
        this._run.docked = !!station;
        if (!station)
        {
            this._yard.Clear(player.id);
            return;
        }
        if (this.Current.Duty === eDuty.Return) return;
        if (!CeresYard.NeedsStores(player))
        {
            this._yard.Clear(player.id);
            return;
        }
        if (this._yard.Visit(player, station, time, true))
        {
            this.Radio.Display(time, 'YARD', station.name.toUpperCase() + ' / REFIT COMPLETE');
        }
    }

    public Update(time: number): void
    {
        this._time = time;
        this.Move(time);
        this._yard.MoveBerths();
        this.Market.Update(time);
        this.Traffic.Update(time);
        const results = this.Traffic.Results();
        const ports = [eCeresPort.Merv, eCeresPort.Termez];
        const previous = ports.map(p => this.Market.Option(p, time - 1));
        const review = time >= this._review;
        if (review) this._review = time + CERES.review;
        for (const desk of [this._republic, this._empire])
        {
            desk.News(results, time);
            desk.Update(time, review);
        }
        for (const [i, port] of ports.entries())
        {
            const next = this.Market.Option(port, time);
            if (next === previous[i]) continue;
            const bid = next === eSide.Neutral ? 'OPEN CHARTERS' : sideNames(next).label + ' FIRST BID';
            this.Radio.Notice(time, this.Chart.Map.bases[port].name.toUpperCase() + ' / ' + bid);
        }
        this.Dock(time);
    }
}
