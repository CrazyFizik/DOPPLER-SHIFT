import { expect, test } from 'vitest';
import { SHIPS } from '../src/sim/blueprints';
import { eFlightModelId, ePilotKind } from '../src/sim/flight/enums';
import type { RouteView } from '../src/sim/flight/flightPilot';
import { InertialReactivePilot } from '../src/sim/flight/inertial/reactive';
import { routeAcceleration } from '../src/sim/flight/installed';
import { routeGoal } from '../src/sim/flight/route';
import { limitCommand } from '../src/sim/flight/speedLimit';
import { addRoutePoint, cloneHelm, createFlightState, goToPoint, setFlightStep, stepFlightState } from '../src/sim/ship/flightState';
import { add, angleOf, length, sub, vec, wrapAngle } from '../src/sim/vec';

test.each([-1, 1])('steering at the speed cap is continuous across one rounding of the entry speed (%s)', sign =>
{
    const limit = 2;
    const control = { active: false, limit, index: 0 };
    const request = { accel: vec(0.01, 0.002 * sign) };
    const velocity = vec(limit, 0);
    const oneBelow = vec(limit - Number.EPSILON, 0);
    const onCap = limitCommand(request, velocity, 1, control);
    const near = limitCommand(request, oneBelow, 1, control);
    expect(Math.abs(onCap.accel.y)).toBeGreaterThan(0.001);
    expect(near.accel.y).toBeCloseTo(onCap.accel.y, 14);
    expect(near.accel.x).toBeCloseTo(onCap.accel.x, 14);
    expect(length(add(oneBelow, near.accel))).toBeLessThanOrEqual(limit + 2 * Number.EPSILON);

    // A real final acceleration impulse below the limit keeps its bearing.
    const below = vec(limit - 0.001, 0);
    const last = limitCommand(request, below, 1, control);
    expect(last.accel.y / last.accel.x).toBeCloseTo(request.accel.y / request.accel.x, 12);
    expect(length(add(below, last.accel))).toBeCloseTo(limit, 12);
});

test.each([eFlightModelId.M5, eFlightModelId.M6, eFlightModelId.M7, eFlightModelId.M8])(
    '%s holds the next VIA burn bearing at cruise without crossing it or reversing spin', model =>
{
    for (const dt of [1, 1 / 60]) for (const sign of [-1, 1])
    {
        const helm = createFlightState(model, ePilotKind.Reactive, undefined, SHIPS.burevestnik);
        setFlightStep(helm, dt);
        helm.s.vel = vec(2, 0);
        goToPoint(helm, vec(6000, 0), 2);
        addRoutePoint(helm, vec(6000, sign * 6000), 2);
        const flight = helm.flight;
        const view: RouteView = flight.view(helm.s);
        const goal = routeGoal(helm.route!, routeAcceleration(flight, helm.s), true, flight.pilot, view);
        if (!goal.arrive || view.angularAccel === undefined) throw new Error('Expected a turning passage');
        const target = angleOf(sub(goal.arrive, helm.s.vel));
        const kick = view.angularAccel * dt;
        // At two angular impulses of spin there is room to brake without
        // overshoot. Hitting the angle immediately leaves too much spin.
        helm.s.heading = target - sign * 1.5 * kick * dt;
        helm.s.angVel = sign * 2 * kick;
        for (let i = 0; i < 5; i++)
        {
            stepFlightState(helm);
            expect(helm.route?.cruise?.active).toBe(true);
            expect(helm.s.vel).toEqual(vec(2, 0));
            expect(sign * wrapAngle(helm.s.heading - target)).toBeLessThanOrEqual(1e-12);
            expect(sign * helm.s.angVel).toBeGreaterThanOrEqual(-1e-12);
        }
        expect(wrapAngle(helm.s.heading - target)).toBeCloseTo(0, 11);
        expect(helm.s.angVel).toBe(0);
    }
});

test('a rounded passage speed cannot postpone the outgoing turn by one sample', () =>
{
    const goal = { via: true, pos: vec(3, 0), arrive: vec(0.6, 0.8) };
    const command = (vx: number) => new InertialReactivePilot().steer({
        pos: vec(0, 0), vel: vec(vx, 0), heading: Math.PI, angVel: 0,
        accel: 1, turnRate: Math.PI, angularAccel: Math.PI,
    }, goal, 1);
    const matched = command(1);
    expect(matched.ticks).toBe(1);
    expect(matched.accel.y).toBeGreaterThan(0);
    expect(command(1 + Number.EPSILON)).toEqual(matched);
    expect(command(1 - Number.EPSILON)).toEqual(matched);
    // A resolved excess still needs real braking on the incoming line.
    expect(command(1.001).accel.x).toBeLessThan(0);
    expect(Math.abs(command(1.001).accel.y)).toBe(0);
});

test.each(Object.values(eFlightModelId))('%s flies a straight capped passage without aiming at a zero impulse', model =>
{
    for (const pilot of Object.values(ePilotKind)) for (const dt of [1, 1 / 60])
    {
        // Exact zero and a non-cardinal bearing whose normalized hint can
        // differ from the measured velocity by a last bit.
        for (const axis of [vec(0, 1), vec(-0.6, 0.8)])
        {
            const helm = createFlightState(model, pilot, undefined, SHIPS.burevestnik);
            setFlightStep(helm, dt);
            const course = (distance: number) => vec(axis.x * distance, axis.y * distance);
            const heading = angleOf(axis);
            helm.s.heading = heading;
            helm.s.vel = course(2);
            const fuel = helm.s.propellant;
            goToPoint(helm, course(6000), 2);
            addRoutePoint(helm, course(12000), 2);
            for (let i = 0; i < 5; i++) stepFlightState(helm);
            expect(helm.route?.cruise?.active, pilot).toBe(true);
            expect(helm.s.heading, pilot).toBeCloseTo(heading, 12);
            expect(helm.s.angVel, pilot).toBe(0);
            expect(helm.s.vel, pilot).toEqual(course(2));
            expect(helm.s.propellant, pilot).toBe(fuel);
        }
    }
});

test.each([ePilotKind.Zem, ePilotKind.BangBang])('%s verifies the tick of a drifting VIA and reacquires after a lateral displacement', pilot =>
{
    const helm = createFlightState(eFlightModelId.M8, pilot, undefined, SHIPS.burevestnik);
    setFlightStep(helm, 1);
    helm.s.vel = vec(0, 2);
    helm.s.heading = Math.PI / 2;
    goToPoint(helm, vec(0, 1200), 2);
    addRoutePoint(helm, vec(0, 2400), 2);
    stepFlightState(helm);
    const shifted = cloneHelm(helm);
    shifted.s.pos = add(shifted.s.pos, vec(1, 0));
    for (const ship of [helm, shifted])
    {
        let entry = ship.s;
        while (ship.tick < 1200 && ship.route?.index === 0)
        {
            entry = ship.s;
            stepFlightState(ship);
        }
        expect(ship.route?.index).toBe(1);
        expect(entry.pos.x).toBeCloseTo(0, 3);
        expect(entry.pos.y).toBeCloseTo(1200, 3);
        expect(entry.vel.x).toBeCloseTo(0, 5);
        expect(entry.vel.y).toBeCloseTo(2, 5);
    }
    expect(helm.tick).toBe(601);
    expect(shifted.tick).toBeGreaterThan(helm.tick);
});

test.each(Object.values(eFlightModelId))('%s observes the Reactive passage gate even if cruise control flew the entire leg', model =>
{
    const helm = createFlightState(model, ePilotKind.Reactive, undefined, SHIPS.burevestnik);
    setFlightStep(helm, 1);
    // A straight anchor between ticks. Waiting to wake the pilot until
    // after this ship crosses the anchor can cause a return trip.
    helm.s.vel = vec(2, 0);
    const distance = 1201.99;
    goToPoint(helm, vec(distance, 0), 2);
    addRoutePoint(helm, vec(2 * distance, 0), 2);
    stepFlightState(helm);
    const route = helm.route!;
    const goal = route.legOrder!.goal;
    const pilot = helm.flight.pilot;
    const entry = () => pilot.hasArrived(helm.flight.view(helm.s), goal, helm.dt);
    while (helm.s.pos.x < distance && route.index === 0 && !entry() && helm.tick < 601) stepFlightState(helm);
    expect(entry()).toBe(true);
    expect(route.index).toBe(0);
    expect(helm.s.pos.x).toBeLessThan(distance);
    expect(route.cruise?.active).toBe(true);
    expect(pilot.goal).toBeNull();
    stepFlightState(helm);
    expect(route.index).toBe(1);
});
