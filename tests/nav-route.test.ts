import { expect, test } from 'vitest';
import { eReportLevel } from '../src/game/enums';
import { Pursuit } from '../src/sim/ai/Pursuit';
import { eFuelFeasibility } from '../src/sim/flight/enums';
import { eTrackMode, eTrackStatus } from '../src/sim/sensors/enums';
import { ePowerState, eSide } from '../src/sim/ship/enums';
import { addRoutePoint, goToPoint, orderCoast, orderCourse, orderStop, toggleKeepCourse, type RouteBudget } from '../src/sim/ship/flightState';
import { createSpaceShip, PlayerHelm } from '../src/sim/ship/spaceShip';
import { shipView, type ShipView, type TrackView } from '../src/sim/ship/view';
import { OrderLine } from '../src/ui/models/OrderLine';

const ship = () => createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
const read = (own: ReturnType<typeof ship>, view: Partial<ShipView> = {}, pursuit: Pursuit | null = null, budget: RouteBudget | null = null) =>
    OrderLine.Read(own, { ...shipView(own, budget), ...view }, pursuit, budget);

test('the heading of ORDER names the order and one number, never a phase beside it', () =>
{
    const own = ship();
    orderCoast(own.helm);
    expect(read(own)).toMatchObject({ Text: 'COAST', Level: null });
    goToPoint(own.helm, { x: 27_263, y: 0 });
    expect(read(own).Text).toBe('GO TO 27,263 KM');
    addRoutePoint(own.helm, { x: 30_000, y: 0 });
    const budget = { current: eFuelFeasibility.Feasible, firstIssue: null, remainingAtEnd: 123.46 };
    expect(read(own, {}, null, budget)).toMatchObject({ Text: 'WPT 1/2 27,263 KM', Detail: 'Propellant at the end of the route: 123.5 t' });
    orderCourse(own.helm, { x: 0, y: 3 });
    expect(read(own)).toMatchObject({ Text: 'COURSE 000', Detail: 'Ordered speed 3.00 km/s' });
    own.helm.s.vel = { x: 0, y: 3 };
    expect(read(own).Text).toBe('ON COURSE 000');
    orderStop(own.helm);
    expect(read(own).Text).toBe('STOP 3.00 KM/S');
});

test('KEEP belongs to the end of a route: under a course order it changes nothing but the next route', () =>
{
    const own = ship();
    orderCourse(own.helm, { x: 0, y: 3 });
    const line = read(own).Text, keep = own.helm.keepCourse;
    toggleKeepCourse(own.helm);
    expect(own.helm.keepCourse).toBe(!keep);
    expect(own.helm.orderKind).toBe('course');
    expect(read(own).Text).toBe(line);
});

test('a pursuit shows its contact and the range, and says when the fix is gone', () =>
{
    const own = ship(), pursuit = new Pursuit(6, 500);
    const track = { number: 6, status: eTrackStatus.Confirmed, pos: { x: 1_240, y: 0 } } as TrackView;
    expect(read(own, { tracks: [track] }, pursuit).Text).toBe('PURSUE T06 1,240 KM');
    expect(read(own, { tracks: [{ ...track, mode: eTrackMode.Datum }] }, pursuit)).toMatchObject({ Text: 'T06 NO FIX', Level: eReportLevel.Caution });
});

test('what stops the order takes its place: first the ship, then the fuel, then the thrust', () =>
{
    const own = ship();
    goToPoint(own.helm, { x: 1_000, y: 0 });
    const short = { current: eFuelFeasibility.Feasible, firstIssue: { index: 1, feasibility: eFuelFeasibility.InsufficientDeltaV as const }, remainingAtEnd: null };
    expect(read(own, { saturation: 0.114 })).toMatchObject({ Text: 'THRUST SHORT 12%', Level: eReportLevel.Caution });
    expect(read(own, { saturation: 0.114 }, null, short)).toMatchObject({ Text: 'LEG 2 ΔV SHORT', Level: eReportLevel.Caution });
    expect(read(own, { power: ePowerState.Down }, null, short)).toMatchObject({ Text: 'NO POWER', Level: eReportLevel.Caution });
    expect(read(own, { power: ePowerState.Scram }, null, short)).toMatchObject({ Text: 'NO THRUST', Level: eReportLevel.Warning });
    expect(read(own, { navigationEffectiveness: 0 })).toMatchObject({ Text: 'FCC OUT', Level: eReportLevel.Warning });
});
