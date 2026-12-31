/** A 'course' order names a velocity: the ship turns, burns the difference and keeps course and speed. */
import { describe, expect, test } from 'vitest';
import { createCeresRun } from '../src/game/sector';
import { Passage } from '../src/game/ceres/Passage';
import { eFlightModelId, eFuelFeasibility, eOrderStatus, ePilotKind } from '../src/sim/flight/enums';
import { cloneHelm, courseReached, createDefaultFlight, createFlightForecast, createFlightState, flightDeltaV, flightWorldView, goToPoint,
    orderCoast, orderCourse, orderRendezvous, orderStop, routeBudget, stepFlightState, type FlightState } from '../src/sim/ship/flightState';
import { applyOrder, PlayerHelm } from '../src/sim/ship/spaceShip';
import { length, sub, type Vec2 } from '../src/sim/vec';

const CRUISE = 4.2;

function at(bearing: number, speed: number): Vec2
{
    const angle = bearing * Math.PI / 180;
    return { x: speed * Math.sin(angle), y: speed * Math.cos(angle) };
}

function flying(velocity: Vec2, ship = createDefaultFlight()): FlightState
{
    ship.dt = 1;
    ship.s = { ...ship.s, vel: velocity };
    return ship;
}

function fly(ship: FlightState, seconds: number): void
{
    for (let i = 0; i < seconds; i++) stepFlightState(ship);
}

describe('a course order', () =>
{
    test.each([
        ['from rest', at(0, 0), at(90, CRUISE / 2)],
        ['a turn at cruise', at(348, CRUISE), at(248, CRUISE)],
        ['slower on the same course', at(30, CRUISE), at(30, 1)],
        ['the way back', at(0, CRUISE), at(180, CRUISE)],
        ['a crawl', at(30, 1), at(200, 0.2)],
    ])('%s ends on the ordered velocity and stays there', (_name, from, to) =>
    {
        const ship = flying(from);
        const change = length(sub(to, from));
        const before = flightDeltaV(ship);
        orderCourse(ship, to);
        // The burn itself and a turn of the hull. The turn takes under a minute and under one km/s of propellant.
        fly(ship, Math.ceil(change / ship.flight.view(ship.s).accel) + 60);
        expect(courseReached(ship)).toBe(true);
        expect(length(sub(ship.s.vel, to))).toBeLessThan(1e-6);
        const spent = before - flightDeltaV(ship);
        expect(spent).toBeGreaterThan(change - 1e-6);
        expect(spent).toBeLessThan(change + 1);
        const { propellant, vel } = ship.s;
        fly(ship, 600);
        expect(ship.s).toMatchObject({ propellant, vel, angVel: 0 });
        expect(flightWorldView(ship)).toMatchObject({ status: eOrderStatus.Done, phase: 'coast' });
    });

    test.each([eFlightModelId.M1, eFlightModelId.M3, eFlightModelId.M5, eFlightModelId.M7])('works on the %s hull', model =>
    {
        const ship = flying(at(0, CRUISE), createFlightState(model, ePilotKind.BangBang));
        orderCourse(ship, at(100, 2));
        fly(ship, 900);
        expect(length(sub(ship.s.vel, at(100, 2)))).toBeLessThan(1e-6);
    });

    test('is corrected after a push', () =>
    {
        const ship = flying(at(90, 2));
        orderCourse(ship, at(90, 2));
        ship.s = { ...ship.s, vel: { x: 2, y: 0.1 } };
        fly(ship, 120);
        expect(length(sub(ship.s.vel, at(90, 2)))).toBeLessThan(1e-6);
    });

    test('is flown by the preview exactly as by the ship, and by a branch of the ship', () =>
    {
        const ship = flying(at(348, CRUISE));
        orderCourse(ship, at(248, 2));
        const { end } = createFlightForecast(1).updateWithEnd(ship, ship.version, 700, Infinity);
        const branch = cloneHelm(ship);
        fly(ship, 700);
        fly(branch, 700);
        expect(end.s).toEqual(ship.s);
        expect(branch.s).toEqual(ship.s);
    });

    test('quotes the propellant it leaves and says when the tank is too small', () =>
    {
        const ship = flying(at(0, CRUISE));
        orderCourse(ship, at(180, CRUISE));
        const forecast = createFlightForecast(1).updateWithEnd(ship, ship.version, 1_000, Infinity);
        const budget = routeBudget(ship, forecast)!;
        expect(budget.current).toBe(eFuelFeasibility.Feasible);
        fly(ship, 1_000);
        expect(ship.s.propellant).toBeCloseTo(budget.remainingAtEnd!, 6);
        expect(routeBudget(ship)).toBeNull();
        const dry = flying(at(0, CRUISE));
        dry.s = { ...dry.s, propellant: 1 };
        orderCourse(dry, at(180, CRUISE));
        expect(flightWorldView(dry).status).toBe(eOrderStatus.InsufficientDeltaV);
    });

    test('gives way to the next order of any kind', () =>
    {
        const orders: ((ship: FlightState) => void)[] = [orderCoast, orderStop, ship => goToPoint(ship, { x: 100, y: 0 }),
            ship => orderRendezvous(ship, { x: 100, y: 0 }, { x: 0, y: 0 })];
        for (const order of orders)
        {
            const ship = flying(at(0, 1));
            orderCourse(ship, at(90, 1));
            expect(ship).toMatchObject({ orderKind: 'course', route: null });
            order(ship);
            expect(ship.course).toBeNull();
            expect(ship.orderKind).not.toBe('course');
        }
    });
});

test('our ship takes the course at once, and no order is faster than its cruise speed', () =>
{
    const { duel: { player, encounter } } = createCeresRun(undefined, 7);
    const cruise = Passage.Ceiling(player.blueprint);
    applyOrder(player, { kind: 'course', velocity: at(45, cruise / 2) }, 0, encounter.cruiseDistance_km);
    expect(length(player.helm.course!)).toBeCloseTo(cruise / 2, 9);
    applyOrder(player, { kind: 'course', velocity: at(45, 3 * cruise) }, 0, encounter.cruiseDistance_km);
    expect(length(player.helm.course!)).toBeCloseTo(cruise, 9);
    expect(player.helm.course!.x).toBeCloseTo(player.helm.course!.y, 9);
    // Without the flight computer nobody flies a course.
    orderCoast(player.helm);
    player.units.flight.computer.SetSwitchedOff(true);
    applyOrder(player, { kind: 'course', velocity: at(45, 1) }, 0, encounter.cruiseDistance_km);
    expect(player.helm).toMatchObject({ orderKind: 'coast', course: null });
});

test('a course order ends a pursuit', () =>
{
    const helm = new PlayerHelm();
    helm.assist = { Ended: false, Orders: () => [] };
    helm.push({ kind: 'course', velocity: at(0, 1) });
    expect(helm.assist).toBeNull();
    expect(helm.orders()).toHaveLength(1);
});
