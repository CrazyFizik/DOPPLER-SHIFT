import { createRng, mix } from '../../sim/rng';
import type { Vec2 } from '../../sim/vec';
import type { DutyOffer } from './Assignment';
import type { CeresChart } from './CeresChart';
import type { CeresMarket } from './CeresMarket';
import { eCeresPort, eDuty } from './enums';
import { CERES } from './tuning';
import { eSide } from '../../sim/ship/enums';
import { sideNames } from '../../sim/factions';

/** A contested trade road at commissioning. Neither staff needs the other fleet's orders. */
export class KhivaApproach
{
    public readonly Gate: DutyOffer;
    public readonly Patrol: DutyOffer;
    public readonly Crossing: Vec2;
    public readonly SurveyStart: Vec2;
    public readonly Depot: number;
    public readonly Bill: number | null;

    public constructor(seed: number, chart: CeresChart, market: CeresMarket)
    {
        const random = createRng(mix(seed, 7241));
        const sample = (range: readonly [number, number]): number => range[0] + random() * (range[1] - range[0]);
        const ports = chart.Map.bases;
        const port = eCeresPort.Khiva;
        const start = ports[port].pos;
        const arrival = market.Voyages.filter(v => v.To === port).sort((a, b) => a.Due - b.Due)[0];
        this.Depot = arrival?.From ?? chart.Orbits[Math.floor(random() * chart.Orbits.length)].Base;
        this.Bill = arrival?.Id ?? null;
        const origin = arrival?.Origin ?? ports[this.Depot].pos;
        const angle = Math.atan2(origin.y - start.y, origin.x - start.x);
        const point = (along: number, side = 0): Vec2 => ({
            x: start.x + along * Math.cos(angle) - side * Math.sin(angle),
            y: start.y + along * Math.sin(angle) + side * Math.cos(angle),
        });
        const road = ports[this.Depot].name.toUpperCase();
        this.Gate = { Duty: eDuty.Depart, Port: port, Point: point(CERES.departure), From: { ...start },
            Label: 'NEW KHIVA', Reason: 'Take the ' + road + ' outbound course.', Radius: CERES.departureRadius,
            Voyage: null, Cause: null, Watch: 0, Weight: 1 };
        const along = sample(CERES.forwardRange);
        const post = point(along, sample(CERES.forwardSpread) * (random() < 0.5 ? -1 : 1));
        this.Patrol = { Duty: eDuty.Ambush, Port: port, Point: post, Road: point(along), Label: road + ' APPROACH',
            Reason: `Ambush ${sideNames(eSide.Blue).adjective} ships on the supply road.`, Radius: CERES.approachRadius, Watch: CERES.forwardWatch,
            Voyage: null, Cause: null, Weight: 1 };
        // Use the reporting line when the whole watch is ahead of the gate and covers the patrol road.
        this.SurveyStart = point(CERES.approachRange[0] + CERES.approachRadius);
        const gate = chart.Approach(port, origin);
        const distance = Math.hypot(gate.x - start.x, gate.y - start.y);
        const middle = Math.hypot(origin.x - start.x, origin.y - start.y) / 2;
        const first = CERES.departure + CERES.departureRadius + CERES.approachRange[0];
        this.Crossing = distance >= Math.max(first, along) ? gate : point(middle);
    }
}
