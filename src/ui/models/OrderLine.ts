import { eReportLevel } from '../../game/enums';
import { Pursuit } from '../../sim/ai/Pursuit';
import { eFuelFeasibility, eOrderStatus } from '../../sim/flight/enums';
import { ePowerState } from '../../sim/ship/enums';
import { courseReached, type FlightState, type RouteBudget } from '../../sim/ship/flightState';
import type { SpaceShip } from '../../sim/ship/spaceShip';
import type { ShipView } from '../../sim/ship/view';
import { angleOf, length, sub, toBearingDeg, type Vec2 } from '../../sim/vec';

/**
 * The one line of the ORDER box: what the helm does now and the number that tells how far it has got. When the
 * order cannot be flown, the reason stands in its place. HELM already shows the course, the speed and TV.
 */
export class OrderLine
{
    private static readonly Kilometres = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

    private constructor(
        public readonly Text: string,
        /** `null` for an order that goes as planned. */
        public readonly Level: eReportLevel | null = null,
        /** The rest of it, for the tip. */
        public readonly Detail: string = '',
    ) {}

    public static Read(ship: Pick<SpaceShip, 'helm'>, view: ShipView, pursuit: Pursuit | null, budget: RouteBudget | null): OrderLine
    {
        return OrderLine.Failure(view) ?? OrderLine.Shortage(ship.helm, view, budget)
            ?? (pursuit ? OrderLine.Chase(ship as SpaceShip, view, pursuit) : OrderLine.Flight(ship.helm, view, budget));
    }

    /** Nothing can be flown at all. */
    private static Failure(view: ShipView): OrderLine | null
    {
        const red = eReportLevel.Warning;
        if (view.shipStatus.destroyed) return new OrderLine('ORDERS CLOSED', red, 'The bridge gives no more orders');
        if (view.power === ePowerState.Scram) return new OrderLine('NO THRUST', red, 'Reactor scram: no thrust and no power');
        if (view.power === ePowerState.Down) return new OrderLine('NO POWER', eReportLevel.Caution, 'Power plant down');
        if (view.navigationEffectiveness === 0) return new OrderLine('FCC OUT', red, 'Flight control computer offline: the ship can only coast');
        if (view.status === eOrderStatus.NoPropellant) return new OrderLine('NO PROPELLANT', red, 'The tank is dry');
        return null;
    }

    /** The order can be flown in part. */
    private static Shortage(helm: FlightState, view: ShipView, budget: RouteBudget | null): OrderLine | null
    {
        const amber = eReportLevel.Caution;
        const issue = budget?.firstIssue;
        if (issue)
        {
            const short = issue.feasibility === eFuelFeasibility.InsufficientDeltaV;
            const later = helm.route && issue.index > helm.route.index ? `LEG ${issue.index + 1} ` : '';
            return new OrderLine(later + (short ? 'ΔV SHORT' : 'UNVERIFIED'), amber,
                short ? 'The propellant does not last for this order' : 'The preview could not confirm the propellant for this order');
        }
        // The autopilot asked for more than the hull can deliver: an error of the plan, shown and not hidden.
        if (view.saturation > 0) return new OrderLine(`THRUST SHORT ${Math.ceil(100 * view.saturation)}%`, amber, 'The autopilot asks for more thrust than the ship has');
        return null;
    }

    private static Chase(ship: SpaceShip, view: ShipView, pursuit: Pursuit): OrderLine
    {
        const number = 'T' + String(pursuit.Track).padStart(2, '0');
        const track = view.tracks.find(candidate => pursuit.Matches(candidate));
        if (!Pursuit.HasFix(track)) return new OrderLine(number + ' NO FIX', eReportLevel.Caution, 'No position to pursue. The ship drifts');
        const range = length(sub(track.pos, ship.helm.s.pos));
        return new OrderLine(`${pursuit.Holding ? 'HOLD' : 'PURSUE'} ${number} ${OrderLine.Distance(range)}`, null,
            `Ordered range ${OrderLine.Distance(pursuit.Distance(ship))}`);
    }

    private static Flight(helm: FlightState, view: ShipView, budget: RouteBudget | null): OrderLine
    {
        if (helm.orderKind === 'stop')
            return view.status === eOrderStatus.Done ? new OrderLine('STOPPED')
                : new OrderLine(`STOP ${length(helm.s.vel).toFixed(2)} KM/S`, null, 'Speed left to kill');
        if (helm.course)
        {
            const detail = `Ordered speed ${length(helm.course).toFixed(2)} km/s`;
            return courseReached(helm) ? new OrderLine('ON COURSE ' + OrderLine.Bearing(helm.course), null, detail)
                : new OrderLine('COURSE ' + OrderLine.Bearing(helm.course), null, detail);
        }
        const route = helm.route;
        if (!route) return new OrderLine('COAST', null, 'Drive off, no order');
        if (route.finished) return new OrderLine('ON COURSE ' + OrderLine.Bearing(helm.s.vel), null, 'Past the last waypoint');
        if (route.cruise?.rejoining && route.legOrder?.goal.arrive) return new OrderLine('COURSE ' + OrderLine.Bearing(route.legOrder.goal.arrive), null, 'Back onto the leg');
        const count = route.points.length;
        const range = OrderLine.Distance(length(sub(route.points[route.index], helm.s.pos)));
        const left = budget?.remainingAtEnd;
        return new OrderLine(count > 1 ? `WPT ${route.index + 1}/${count} ${range}` : 'GO TO ' + range, null,
            count > 1 && left != null ? `Propellant at the end of the route: ${left.toFixed(1)} t` : '');
    }

    private static Distance(km: number): string
    {
        return OrderLine.Kilometres.format(km) + ' KM';
    }

    private static Bearing(direction: Vec2): string
    {
        return String(Math.round(toBearingDeg(angleOf(direction))) % 360).padStart(3, '0');
    }
}
