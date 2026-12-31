import { expect, test } from 'vitest';
import { SHIPS } from '../../src/sim/blueprints';
import { eFlightModelId, ePilotKind } from '../../src/sim/flight/enums';
import { atGoal, tolerances } from '../../src/sim/flight/flightPilot';
import { PILOT_KINDS } from '../../src/sim/flight/installed';
import { CRUISE_DISTANCE_km, orderSpeedLimit } from '../../src/sim/flight/speedLimit';
import {
    addRoutePoint, createFlightForecast, createFlightState, goToPoint, setFlightStep, stepFlightState, type FlightState,
} from '../../src/sim/ship/flightState';
import { add, dot, fromAngle, length, sub, vec, type Vec2 } from '../../src/sim/vec';

function flyRoute(ship: FlightState, points: Vec2[], limit: number, seconds: number, disturb?: () => void)
{
    goToPoint(ship, points[0], limit);
    for (const point of points.slice(1)) addRoutePoint(ship, point, limit);
    const route = ship.route!;
    const scheduled = ship.flight.pilot.schedulesArrival;
    let peak = 0;
    let turns = 0;
    let overshoot = 0;
    let closest = Infinity;
    let reopened = 0;
    for (let tick = 0; tick < seconds / ship.dt; tick++)
    {
        disturb?.();
        const before = ship.s;
        const index = route.index;
        const goal = route.legOrder?.goal;
        stepFlightState(ship);
        peak = Math.max(peak, length(ship.s.vel));
        const target = route.legOrder!.goal;
        if (route.index !== index) closest = Infinity;
        const range = length(sub(ship.s.pos, target.pos));
        closest = Math.min(closest, range);
        reopened = Math.max(reopened, range - closest);
        if (scheduled && target.via && target.arrive && length(target.arrive) > 0)
        {
            // A deadline can move. Check the physical crossing of the pass plane as well.
            const exit = target.arrive;
            overshoot = Math.max(overshoot, dot(sub(ship.s.pos, target.pos), exit) / length(exit));
        }
        if (route.cruise?.turn?.left === 0)
        {
            expect(atGoal(ship.flight.view(ship.s), target, ship.dt), `missed VIA ${route.index + 1}`).toBe(true);
            turns++;
        }
        if (route.index !== index && scheduled)
        {
            const view = ship.flight.view(before);
            expect(atGoal(view, goal!, ship.dt), `early handover at VIA ${index + 1}`).toBe(true);
            expect(overshoot, `returned to VIA ${index + 1}`).toBeLessThanOrEqual(tolerances(view, goal!, ship.dt).pos);
            overshoot = 0;
        }
        if (route.index === points.length - 1 && !route.cruise?.active && ship.flight.pilot.arrived) break;
    }
    expect(route.index).toBe(points.length - 1);
    expect(turns > 0).toBe(scheduled);
    expect(peak).toBeLessThanOrEqual(limit + 1e-9);
    expect(atGoal(ship.flight.view(ship.s), { pos: points[points.length - 1] }, ship.dt)).toBe(true);
    expect(ship.s.propellant).toBeGreaterThan(0);
    return reopened;
}

// Closing and then flying away can cost a second approach without ever
// crossing the exit plane. These routes start at rest and bend forwards.
test.each([
    ['pike', ePilotKind.BangBang, 0, 1_800, [[2_800, 0], [2_800, 90], [2_800, 180], [2_800, 270]]],
    ['ravenIIB', ePilotKind.BangBang, 0, 1_800, [[2_800, 0], [2_800, 90], [2_800, 180], [2_800, 270]]],
    ['herald', ePilotKind.Zem, 87, 1_800, [[3_700, 27], [2_220, 27], [4_440, 42], [2_960, 12]]],
    ['sentinel', ePilotKind.BangBang, 87, 1_800, [[3_700, 27], [2_220, 27], [4_440, 42], [2_960, 12]]],
    ['herald', ePilotKind.BangBang, -36, 125, [[570, 13], [684, 32], [484.5, 97], [741, 92]]],
    ['burevestnik', ePilotKind.Zem, 138, 1_800, [[3_000, 31], [3_900, 76], [2_100, -44], [3_600, 27]]],
] as const)('%s with %s reaches successive turns on the first approach at heading %i', (id, pilot, heading, radius, legs) =>
{
    const ship = createFlightState(eFlightModelId.M8, pilot, undefined, SHIPS[id]);
    ship.s.pos = vec(40_000, -9_000);
    ship.s.heading = heading * Math.PI / 180;
    setFlightStep(ship, 1);
    const accel = ship.flight.view(ship.s).accel;
    const limit = orderSpeedLimit(accel, radius, CRUISE_DISTANCE_km);
    let point = ship.s.pos;
    const points = legs.map(([distance, bearing]) => point = add(point, fromAngle(bearing * Math.PI / 180, distance)));
    expect(flyRoute(ship, points, limit, 15_000)).toBeLessThanOrEqual(accel * ship.dt ** 2);
});

test('a straight VIA at 60 Hz retains its exit speed despite accumulated coast roundoff', () =>
{
    const ship = createFlightState(eFlightModelId.M8, ePilotKind.BangBang, undefined, SHIPS.burevestnik);
    setFlightStep(ship, 1 / 60);
    ship.s.pos = vec(40_000, -9_000);
    ship.s.heading = 87 * Math.PI / 180;
    const first = add(ship.s.pos, fromAngle(27 * Math.PI / 180, 3_700));
    const second = add(first, fromAngle(27 * Math.PI / 180, 2_220));
    const limit = orderSpeedLimit(ship.flight.view(ship.s).accel, undefined, CRUISE_DISTANCE_km);
    flyRoute(ship, [first, second], limit, 4_000);
});

test.each([eFlightModelId.M1, eFlightModelId.M3, eFlightModelId.M5, eFlightModelId.M8])(
    '%s corrects transverse drift on the coast before the scheduled exit burn', model =>
{
    const ship = createFlightState(model, ePilotKind.BangBang, undefined, SHIPS.pike);
    setFlightStep(ship, 1);
    ship.s.heading = 0;
    const accel = ship.flight.view(ship.s).accel;
    const limit = orderSpeedLimit(accel, 800, CRUISE_DISTANCE_km);
    let disturbed = false;
    const reopened = flyRoute(ship, [vec(4_600, 0), vec(4_600, 4_600)], limit, 10_000, () =>
    {
        const turn = ship.route?.cruise?.turn;
        if (!disturbed && turn && turn.entry === 0 && turn.left > turn.burn)
        {
            ship.s.vel = add(ship.s.vel, vec(-0.0007, 0.0007));
            disturbed = true;
        }
    });
    expect(disturbed).toBe(true);
    expect(reopened).toBeLessThanOrEqual(accel * ship.dt ** 2);
});

for (const model of Object.values(eFlightModelId))
{
    test.each(PILOT_KINDS)(model + ' with %s honours its handover rule on successive speed-limited bends', kind =>
    {
        const ship = createFlightState(model, kind, undefined, SHIPS.pike);
        ship.s.heading = 0;
        setFlightStep(ship, 1);
        flyRoute(ship, [vec(3600, 0), vec(3600, 3600), vec(0, 3600), vec(0, 0)], 1.5, 20_000);
    });
}

test('a zigzag needs an exit burn even when successive pass velocities are identical', () =>
{
    const ship = createFlightState(eFlightModelId.M8, ePilotKind.BangBang, undefined, SHIPS.pike);
    ship.s.heading = 0;
    setFlightStep(ship, 1);
    flyRoute(ship, [vec(3600, 0), vec(3600, 3600), vec(7200, 3600), vec(7200, 0)], 1.5, 20_000);
});

test('forecasting during a course change preserves the live schedule and predicts the same stop', () =>
{
    const ship = createFlightState(eFlightModelId.M8, ePilotKind.Zem, undefined, SHIPS.swift);
    setFlightStep(ship, 1);
    goToPoint(ship, vec(3600, 0), 1.5);
    addRoutePoint(ship, vec(5400, 3060), 1.5);
    addRoutePoint(ship, vec(9000, 900), 1.5);
    addRoutePoint(ship, vec(5760, -1440), 1.5);
    while (ship.route!.index === 0 && ship.tick < 5000) stepFlightState(ship);
    expect(ship.route!.index).toBe(1);
    const turn = ship.route!.cruise?.turn;
    expect(turn).toBeDefined();
    const schedule = { ...turn };
    const prediction = createFlightForecast().updateWithEnd(ship, ship.version, 15_000);
    expect(prediction.stopped).toBe(true);
    expect(ship.route!.cruise?.turn).toEqual(schedule);
    while (ship.tick < prediction.end.tick) stepFlightState(ship);
    expect(ship.route!.index).toBe(3);
    expect(ship.s).toEqual(prediction.end.s);
});

test.each([
    [eFlightModelId.M1, 3, Math.PI / 4],
    [eFlightModelId.M5, 1.5, -Math.PI / 4],
] as const)('%s resolves the last cruise correction from an oblique entry at the cap', (model, limit, bend) =>
{
    const ship = createFlightState(model, ePilotKind.BangBang, undefined, SHIPS.pike);
    ship.s.heading = -Math.PI / 2;
    ship.s.vel = fromAngle(Math.PI / 4, limit);
    setFlightStep(ship, 1);
    const point = vec(3000, 0);
    flyRoute(ship, [point, add(point, fromAngle(bend, 3000))], limit, 10_000);
});

test('a short coast still corrects the approach before pointing for the exit at 60 Hz', () =>
{
    const ship = createFlightState(eFlightModelId.M8, ePilotKind.BangBang, undefined, SHIPS.pike);
    ship.s.heading = 0;
    setFlightStep(ship, 1 / 60);
    flyRoute(ship, [vec(300, 0), vec(300, 300), vec(0, 300), vec(0, 0)], 0.75, 4000);
});

test('a freighter that reaches the cap late on the third approach still makes the turn', () =>
{
    const ship = createFlightState(eFlightModelId.M8, ePilotKind.BangBang, undefined, SHIPS.trader);
    ship.s.heading = 0.63;
    setFlightStep(ship, 1);
    flyRoute(ship, [vec(1800, 0), vec(2700, 1530), vec(4500, 450), vec(2880, -720)], 1.2, 20_000);
});

test.each([
    [900, 0.65, ePilotKind.Zem],
    [1800, 1.2, ePilotKind.BangBang],
] as const)('a shallow bend after %i km preserves the first approach when the speed limit binds near arrival', (side, limit, pilot) =>
{
    const ship = createFlightState(eFlightModelId.M8, pilot, undefined, SHIPS.trader);
    ship.s.heading = 0.63;
    setFlightStep(ship, 1);
    flyRoute(ship, [vec(side, 0), vec(2 * side, 0.3 * side), vec(3 * side, 0), vec(4 * side, -0.3 * side)], limit, 20_000);
});

test.each([ePilotKind.BangBang, ePilotKind.Zem])('a slow slew on a short leg leaves time for the VIA velocity (%s)', pilot =>
{
    const ship = createFlightState(eFlightModelId.M8, pilot, undefined, SHIPS.herald);
    ship.s.heading = 0.1;
    setFlightStep(ship, 1);
    flyRoute(ship, [vec(850, 0), vec(850, 850), vec(0, 850), vec(0, 0)], 1.45, 12_000);
});

test('an unfinished cruise correction keeps control during a shallow turn', () =>
{
    const ship = createFlightState(eFlightModelId.M8, ePilotKind.Zem, undefined, SHIPS.herald);
    ship.s.heading = 0.1;
    setFlightStep(ship, 1);
    flyRoute(ship, [vec(850, 0), vec(1700, 255), vec(2550, 0), vec(3400, -255)], 1.45, 12_000);
});

test('rounding a straight passage to whole ticks never sends a slow-turning ship back along its course', () =>
{
    const ship = createFlightState(eFlightModelId.M8, ePilotKind.Zem, undefined, SHIPS.trader);
    ship.s.heading = 0.63;
    setFlightStep(ship, 1);
    goToPoint(ship, vec(3600, 0), 1.5);
    addRoutePoint(ship, vec(7200, 0), 1.5);
    addRoutePoint(ship, vec(10800, 0), 1.5);
    let minimumForwardSpeed = Infinity;
    for (let tick = 0; tick < 12_000 && ship.route!.index < 2; tick++)
    {
        stepFlightState(ship);
        minimumForwardSpeed = Math.min(minimumForwardSpeed, ship.s.vel.x);
    }
    expect(minimumForwardSpeed).toBeGreaterThanOrEqual(0);
    expect(ship.route!.index).toBe(2);
});
