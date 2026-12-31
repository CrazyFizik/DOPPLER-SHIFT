import { Formation } from '../../sim/ai/Formation';
import { AiCaptain } from '../../sim/ai/hunter';
import type { ShipBlueprint } from '../../sim/blueprints';
import type { eSide } from '../../sim/ship/enums';
import type { SpaceShip } from '../../sim/ship/spaceShip';
import { fromAngle, length, sub, type Vec2 } from '../../sim/vec';
import type { DutyOffer } from './Assignment';
import type { CeresChart } from './CeresChart';
import type { CeresMarket, Waybill } from './CeresMarket';
import type { CeresRadio } from './CeresRadio';
import type { CeresTraffic } from './CeresTraffic';
import { eDuty } from './enums';
import { Passage } from './Passage';
import { CERES } from './tuning';

/** The escort is a naval formation. The private captain keeps the bill, the helm and the receipts. */
export class CeresEscort
{
    public constructor(private readonly _chart: CeresChart, private readonly _market: CeresMarket,
        private readonly _traffic: CeresTraffic, private readonly _radio: CeresRadio) {}

    /** At generation an existing convoy sails together. Later departures must fly to a reachable meeting. */
    public Detail(side: eSide, start: Vec2, projects: readonly ShipBlueprint[], time: number): DutyOffer | null
    {
        const speed = Passage.Group(projects);
        for (const bill of this._market.Voyages)
        {
            if (bill.Customer !== side) continue;
            const carrier = this._traffic.Carrier(bill);
            if (!carrier) continue;
            const port = this._chart.Map.bases[bill.To];
            const offer = (point: Vec2, meet: number): DutyOffer => ({
                Duty: eDuty.Escort, Port: bill.To, Point: { ...point }, Label: 'BILL ' + bill.Id + ' / ' + port.name.toUpperCase(),
                Reason: 'Meet the contracted carrier and stay with it until discharge.',
                Weight: 1, Radius: CERES.rendezvous, Voyage: bill.Id, Cause: null, MeetAt: meet,
            });
            if (time === 0) return offer(carrier.helm.s.pos, 0);
            const gate = this._chart.Approach(bill.To, bill.Origin);
            for (const point of [bill.Crossing, gate])
            {
                const meet = bill.Crosses + Math.round(length(sub(point, bill.Crossing)) / Passage.Speed(carrier.blueprint));
                const leg = length(sub(point, start));
                const eta = time + Math.max(...projects.map(bp => Passage.Seconds(leg, bp, speed)));
                if (eta > meet) continue;
                const remaining = length(sub(port.pos, point));
                const convoy = Passage.Speed(carrier.blueprint);
                if (projects.every(bp => Passage.Cost(bp, 1, leg, speed) + Passage.Cost(bp, 1, remaining, convoy)
                    <= CERES.reserveMargin * Passage.Budget(bp, 1))) return offer(point, meet);
            }
        }
        return null;
    }

    public Carrier(offer: DutyOffer): SpaceShip | null
    {
        const bill = this._market.Voyages.find(v => v.Id === offer.Voyage);
        return bill ? this._traffic.Carrier(bill) : null;
    }

    /** Keep clear of the civilian escort on the opposite beam. */
    public Offset(bill: Waybill, designs: readonly ShipBlueprint[]): Vec2
    {
        const course = sub(this._chart.Map.bases[bill.To].pos, bill.Origin);
        const carrier = this._traffic.Carrier(bill);
        const clearance = carrier ? Formation.ScreenDistance(designs, CERES.wingOffset, carrier.blueprint) : 0;
        return fromAngle(Math.atan2(course.y, course.x) - Math.PI / 2, Math.max(CERES.escortOffset, clearance));
    }

    /** Only the naval leader follows the carrier. Its own wings keep their slots on the leader. */
    public Follow(lead: SpaceShip, carrier: SpaceShip, bill: Waybill, designs: readonly ShipBlueprint[], company: () => number): void
    {
        if (!(lead.controller instanceof AiCaptain)) return;
        lead.controller.command({
            kind: 'escort', offset: this.Offset(bill, designs), transit: Passage.Speed(carrier.blueprint),
            berth: this._chart.Map.bases[bill.To].pos,
            company,
            leader: () =>
            {
                const state = carrier.helm.s;
                if (carrier.Destroyed || !carrier.transponder.On || !this._radio.Connected(lead)
                    || !this._radio.Connected(carrier) || length(sub(lead.helm.s.pos, state.pos)) > CERES.rendezvous) return null;
                return { ...state.pos, motion: { leader: carrier.id, velocity: { ...state.vel } } };
            },
        });
    }
}
