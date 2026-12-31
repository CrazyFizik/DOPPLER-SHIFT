import { expect, test } from 'vitest';
import { SHIPS } from '../../src/sim/blueprints';
import { eFlightModelId, ePilotKind } from '../../src/sim/flight/enums';
import { atGoal } from '../../src/sim/flight/flightPilot';
import { brakeAlignmentTicks, PILOT_KINDS } from '../../src/sim/flight/installed';
import { CRUISE_DISTANCE_km, orderSpeedLimit } from '../../src/sim/flight/speedLimit';
import { createFlightState, goToPoint, setAccelLimit, setFlightStep, stepFlightState, type FlightState } from '../../src/sim/ship/flightState';
import { add, dot, fromAngle, length, scale, sub, vec } from '../../src/sim/vec';

/** A return trip can end exactly on the marker. Check the approach as well as the endpoint. */
function firstStop(ship: FlightState, distance: number, limit: number, seconds: number)
{
    const point = vec(distance, 0);
    goToPoint(ship, point, limit);
    let peak = 0;
    let overrun = 0;
    const impulse = ship.flight.view(ship.s).accel * ship.dt;
    for (let tick = 0; tick < seconds / ship.dt; tick++)
    {
        stepFlightState(ship);
        peak = Math.max(peak, length(ship.s.vel));
        overrun = Math.max(overrun, ship.s.pos.x - distance);
        if (ship.flight.pilot.arrived && !ship.route?.cruise?.active) break;
    }
    expect(peak).toBeLessThanOrEqual(limit + 1e-9);
    // Allow one tick of acceleration from rest for the unscheduled capture.
    expect(overrun).toBeLessThanOrEqual(impulse * ship.dt);
    expect(ship.flight.pilot.arrived).toBe(true);
    expect(atGoal(ship.flight.view(ship.s), { pos: point }, ship.dt)).toBe(true);
    expect(ship.s.propellant).toBeGreaterThan(0);
    return peak;
}

for (const model of Object.values(eFlightModelId))
{
    test.each(PILOT_KINDS)(model + ' with %s stops on the first approach across the cruise transition', pilot =>
    {
        // The same order can bind during thrust, inside the turn allowance or not at all.
        for (const limit of [1.5, 2.6, 2.84443, 3.05, 5])
        {
            const ship = createFlightState(model, pilot, undefined, SHIPS.herald);
            setFlightStep(ship, 1);
            ship.s.heading = 0;
            const peak = firstStop(ship, 2_200, limit, 3_000);
            if (limit === 1.5) expect(peak).toBeCloseTo(limit, 8);
        }
    });
}

test('a short coast still leaves room to turn and brake at 60 Hz', () =>
{
    const ship = createFlightState(eFlightModelId.M8, ePilotKind.BangBang, undefined, SHIPS.burevestnik);
    setFlightStep(ship, 1 / 60);
    ship.s.heading = 0;
    expect(firstStop(ship, 2_000, 4, 1_200)).toBeCloseTo(4, 9);
});

test('minute bearing noise cannot consume the braking turn on a 60 Hz return to the origin', () =>
{
    const ship = createFlightState(eFlightModelId.M5, ePilotKind.BangBang, undefined, SHIPS.burevestnik);
    setFlightStep(ship, 1 / 60);
    const axis = fromAngle(19 * Math.PI / 180);
    ship.s.pos = scale(axis, -2_250);
    ship.s.vel = add(scale(axis, 0.42), scale(vec(-axis.y, axis.x), 0.21));
    ship.s.heading = 76 * Math.PI / 180;
    const limit = orderSpeedLimit(ship.flight.view(ship.s).accel, 1_600, CRUISE_DISTANCE_km);
    expect(firstStop(ship, 0, limit, 1_500)).toBeCloseTo(limit, 8);
});

test.each([eFlightModelId.M3, eFlightModelId.M5, eFlightModelId.M8])(
    '%s turns towards a distant marker without stopping on the projection of its old course', model =>
{
    const ship = createFlightState(model, ePilotKind.BangBang, undefined, SHIPS.pike);
    setFlightStep(ship, 1);
    const accel = ship.flight.view(ship.s).accel;
    const limit = orderSpeedLimit(accel, undefined, CRUISE_DISTANCE_km);
    ship.s.heading = 85 * Math.PI / 180;
    ship.s.vel = fromAngle(ship.s.heading, limit);
    const point = vec(8_200, 0);
    goToPoint(ship, point, limit);
    let lowest = limit;
    for (let tick = 0; tick < 6_000 && !ship.flight.pilot.arrived; tick++)
    {
        stepFlightState(ship);
        if (length(sub(point, ship.s.pos)) > point.x / 2) lowest = Math.min(lowest, length(ship.s.vel));
    }
    expect(lowest).toBeGreaterThan(accel * ship.dt);
    expect(atGoal(ship.flight.view(ship.s), { pos: point }, ship.dt)).toBe(true);
});

test.each(PILOT_KINDS)('a transverse stop does not leave %s coasting across the residual at jet speed', pilot =>
{
    const ship = createFlightState(eFlightModelId.M8, pilot, undefined, SHIPS.bogatyr);
    setFlightStep(ship, 1);
    const limit = orderSpeedLimit(ship.flight.view(ship.s).accel, 125, CRUISE_DISTANCE_km);
    const axis = fromAngle(-130 * Math.PI / 180);
    const normal = vec(-axis.y, axis.x);
    ship.s.pos = vec(40_000, -9_000);
    ship.s.heading = -140 * Math.PI / 180;
    const entry = fromAngle(-30 * Math.PI / 180, limit);
    ship.s.vel = add(scale(axis, entry.x), scale(normal, entry.y));
    const point = add(ship.s.pos, scale(axis, 170));
    goToPoint(ship, point, limit);
    for (let tick = 0; tick < 3_000 && !ship.flight.pilot.arrived; tick++) stepFlightState(ship);
    expect(ship.flight.pilot.arrived).toBe(true);
    expect(atGoal(ship.flight.view(ship.s), { pos: point }, ship.dt)).toBe(true);
});

test.each([eFlightModelId.M7, eFlightModelId.M8])('%s captures a capped stop from an oblique entry', model =>
{
    const ship = createFlightState(model, ePilotKind.BangBang, undefined, SHIPS.herald);
    setFlightStep(ship, 1);
    ship.s.vel = vec(0.5, 0.5);
    expect(firstStop(ship, 2_200, 3.2, 3_000)).toBeCloseTo(3.2, 8);
});

for (const model of Object.values(eFlightModelId))
{
    test.each(PILOT_KINDS)(model + ' with %s preserves braking room during a late transverse correction', pilot =>
    {
        for (const [distance, radius, heading, forward, sideways] of [
            [475, 125, -114, 0.075, 0.291],
            [1_610, 850, -85, -0.4, 0.377],
        ])
        {
            const ship = createFlightState(model, pilot, undefined, SHIPS.herald);
            setFlightStep(ship, 1);
            ship.s.heading = heading * Math.PI / 180;
            ship.s.vel = vec(forward, sideways);
            const point = vec(distance, 0);
            const accel = ship.flight.view(ship.s).accel;
            const limit = orderSpeedLimit(accel, radius, CRUISE_DISTANCE_km);
            goToPoint(ship, point, limit);
            let closest = Infinity;
            let reopened = 0;
            let peak = 0;
            for (let tick = 0; tick < 3_000 && !ship.flight.pilot.arrived; tick++)
            {
                stepFlightState(ship);
                peak = Math.max(peak, length(ship.s.vel));
                // An initial slew can take us away. Once at the limit, an
                // oblique trim may cross the plane but must not fly away.
                if (peak >= limit - 1e-9)
                {
                    const range = length(sub(point, ship.s.pos));
                    closest = Math.min(closest, range);
                    reopened = Math.max(reopened, range - closest);
                }
            }
            expect(peak).toBeLessThanOrEqual(limit + 1e-9);
            expect(reopened).toBeLessThanOrEqual(accel * ship.dt ** 2);
            expect(ship.flight.pilot.arrived).toBe(true);
            expect(atGoal(ship.flight.view(ship.s), { pos: point }, ship.dt)).toBe(true);
        }
    });
}

test.each([eFlightModelId.M3, eFlightModelId.M4, eFlightModelId.M5, eFlightModelId.M6, eFlightModelId.M7, eFlightModelId.M8])(
    '%s keeps braking through a now unreachable stop after a sudden loss of acceleration', model =>
{
    const ship = createFlightState(model, ePilotKind.Zem, undefined, SHIPS.herald);
    setFlightStep(ship, 1);
    const axis = fromAngle(27 * Math.PI / 180);
    ship.s.pos = vec(100, 200);
    ship.s.heading = 62 * Math.PI / 180;
    const point = add(ship.s.pos, scale(axis, 5_100));
    const limit = orderSpeedLimit(ship.flight.view(ship.s).accel, undefined, CRUISE_DISTANCE_km);
    goToPoint(ship, point, limit);
    for (let i = 0; i < 2_000 && !ship.route?.cruise?.active; i++) stepFlightState(ship);
    expect(ship.route?.cruise?.active).toBe(true);
    setAccelLimit(ship, 0.003);

    // Even if the pilot could only coast while turning, then brake at the
    // new rating until rest, no trajectory should carry it farther than this.
    const speed = length(ship.s.vel);
    const turn = brakeAlignmentTicks(ship.flight, ship.s, scale(ship.s.vel, -1), ship.dt);
    const reference = speed * turn * ship.dt + speed ** 2 / (2 * ship.accelLimit);
    const budget = reference - dot(sub(point, ship.s.pos), axis);
    expect(budget).toBeGreaterThan(0);
    let farthest = 0;
    for (let i = 0; i < 8_000 && !ship.flight.pilot.arrived; i++)
    {
        stepFlightState(ship);
        farthest = Math.max(farthest, dot(sub(ship.s.pos, point), axis));
    }
    expect(farthest).toBeLessThanOrEqual(budget);
    expect(ship.flight.pilot.arrived).toBe(true);
    expect(atGoal(ship.flight.view(ship.s), { pos: point }, ship.dt)).toBe(true);
});

for (const model of [eFlightModelId.M3, eFlightModelId.M4, eFlightModelId.M5, eFlightModelId.M6])
{
    test.each(PILOT_KINDS)(model + ' with %s keeps braking as the position tolerance shrinks near the chart origin', pilot =>
    {
        const ship = createFlightState(model, pilot, undefined, SHIPS.burevestnik);
        setFlightStep(ship, 1);
        ship.s.pos = vec(-6_114, 0);
        ship.s.vel = vec(0.9, 0.21);
        ship.s.heading = -83 * Math.PI / 180;
        const limit = orderSpeedLimit(ship.flight.view(ship.s).accel, undefined, CRUISE_DISTANCE_km);
        firstStop(ship, 0, limit, 3_000);
    });
}
