import type { ShipBlueprint } from '../../sim/blueprints';
import type { eGroupTemplate } from '../../sim/ai/enums';
import { createRng, mix } from '../../sim/rng';
import { add, fromAngle, length, normalize, scale, sub, type Vec2 } from '../../sim/vec';
import type { SectorMap } from '../sectorMap';
import type { DutyOffer } from './Assignment';
import type { CeresMarket, Waybill } from './CeresMarket';
import { eCeresPort, eDuty } from './enums';
import { CERES } from './tuning';

export interface FleetSlot
{
    readonly Designs: readonly ShipBlueprint[];
    readonly Template?: eGroupTemplate;
    readonly Reserve?: boolean;
    readonly Charter?: boolean;
    readonly Opening?: DutyOffer;
}

/** Scenario-specific formations still use the sector's commission and flight limits. */
export type CeresRoster = (republic: boolean, deployment: CeresDeployment) => readonly FleetSlot[];

/** The initial disposition uses booked freight and stores before either fleet sends orders. */
export class CeresDeployment
{
    private readonly _patrols: DutyOffer[] = [];
    public readonly EmpirePosts: readonly DutyOffer[];
    public readonly Screen: DutyOffer | null;
    public readonly Scout: Vec2;
    private readonly _bearings: number[];

    public constructor(seed: number, map: SectorMap, market: CeresMarket,
        public readonly Roster?: CeresRoster)
    {
        const random = createRng(mix(seed, 7243));
        const inbound = (port: number): Waybill | undefined => market.Voyages.find(v => v.To === port);
        const gap = (port: number): number => CERES.stockCap - market.Stock(port)
            - market.Voyages.reduce((n, v) => n + (v.To === port ? v.Lots : 0), 0);
        const khiva = eCeresPort.Khiva;
        const crown = eCeresPort.Crown;
        const bearing = (from: Vec2, to: Vec2): number => Math.atan2(to.y - from.y, to.x - from.x);
        const origins = [khiva, crown].map(port =>
        {
            const approaches = map.lanes.filter(l => l.to === port);
            return inbound(port)?.Origin ?? map.bases[approaches[Math.floor(random() * approaches.length)].from].pos;
        });
        this._bearings = [khiva, crown].map(port => bearing(map.bases[port].pos, origins[port]));

        // The side with the larger remaining shortage contests first refusal at a free port.
        const difference = gap(khiva) - gap(crown);
        const republicFirst = difference > 0 || (difference === 0 && random() < 0.5);
        const free = [eCeresPort.Merv, eCeresPort.Termez];
        const demand = (p: number): number => (inbound(p) ? CERES.stockCap : 0) + gap(p);
        const a = demand(free[0]);
        const b = demand(free[1]);
        const mervFirst = a > b || (a === b && random() < 0.5);
        if (republicFirst !== mervFirst) free.reverse();
        for (const berth of [khiva, crown])
        {
            const port = free[berth];
            const station = map.bases[port];
            const cargo = inbound(port);
            const roads = map.lanes.filter(l => l.to === port);
            const source = cargo?.From ?? roads[Math.floor(random() * roads.length)].from;
            const origin = cargo?.Origin ?? map.bases[source].pos;
            const point = add(station.pos, scale(sub(origin, station.pos), CERES.laneShare));
            const label = (station.name + ' – ' + map.bases[source].name).toUpperCase();
            this._patrols[berth] = {
                Duty: eDuty.Patrol, Port: port, Point: point, Label: label,
                Reason: 'Secure first refusal on the next free-port charter.', Weight: 1, Radius: CERES.area,
                Voyage: null, Cause: null,
            };
        }

        // The seeded TG covers either free-port traffic or the approaches to Crown Haven.
        const support = (port: number, road: Vec2, angle: number): DutyOffer =>
        {
            const [near, far] = CERES.supportRange;
            const distance = near + random() * (far - near);
            return {
                Duty: eDuty.Ambush, Port: port, Point: add(road, fromAngle(angle, distance)),
                Label: map.bases[port].name.toUpperCase() + ' / SURVEY POST',
                Reason: 'Hold the survey post. Answer local reports from the road.',
                Weight: 1, Radius: CERES.area, Voyage: null, Cause: null, Standing: true, Road: road,
            };
        };
        const watch = this._patrols[crown];
        const haven = map.bases[crown].pos;
        // Or it sits deep on the Martian supply road, where the Khiva lane watch would stand,
        // and never closer than the deep tier plus its own post offset: beyond the opening ambush.
        const home = map.bases[khiva].pos;
        const road = sub(origins[khiva], home);
        const reach = Math.max(CERES.laneShare * length(road), CERES.deep[0] + CERES.supportRange[1]);
        const lane = add(home, scale(normalize(road), reach));
        this.EmpirePosts = [
            support(watch.Port, watch.Point, bearing(watch.Point, haven)),
            support(crown, haven, this.Bearing(crown)),
            support(khiva, lane, bearing(lane, home) + (random() < 0.5 ? 1 : -1) * Math.PI / 2),
        ];

        const direction = bearing(home, this._patrols[khiva].Point);
        this.Scout = add(home, fromAngle(direction, CERES.picketRange * (1 + random())));
        // An unescorted inbound sailing still on its first half needs a watch at the supply end.
        const supply = inbound(khiva);
        this.Screen = supply && !supply.Insured && supply.Departure < 0 && supply.Crosses > 0 ? {
            Duty: eDuty.Survey, Port: supply.From,
            Point: add(supply.Origin, scale(sub(home, supply.Origin), CERES.reportingShares[0])),
            Label: map.bases[supply.From].name.toUpperCase() + ' DEPARTURES',
            Reason: 'Check the supply end of the road used by bill ' + supply.Id + '.',
            Weight: 1, Radius: CERES.area, Voyage: null, Cause: null,
        } : null;
    }

    public Patrol(home: number): DutyOffer { return this._patrols[home]; }
    public Bearing(port: number): number { return this._bearings[port]; }
}
