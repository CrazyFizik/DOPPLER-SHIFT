import { expect, test } from 'vitest';
import { SHIPS } from '../src/sim/blueprints';
import { eFlightModelId, ePilotKind } from '../src/sim/flight/enums';
import { atGoal } from '../src/sim/flight/flightPilot';
import { VernierFlight } from '../src/sim/flight/installedVernier';
import { orderSpeedLimit } from '../src/sim/flight/speedLimit';
import { addRoutePoint, createFlightState, goToPoint, setFlightStep, stepFlightState } from '../src/sim/ship/flightState';
import { add, fromAngle, length, sub, vec } from '../src/sim/vec';

for (const model of [eFlightModelId.M7, eFlightModelId.M8])
{
    test(model + ' keeps a braking bearing if the main drive cannot flip before the stop', () =>
    {
        const helm = createFlightState(model, ePilotKind.Reactive, undefined, SHIPS.herald);
        const flight = helm.flight;
        if (!(flight instanceof VernierFlight)) throw new Error('Expected verniers');
        const entry = { ...helm.s, heading: Math.PI, angVel: 0, vel: vec(0.003741, 0) };
        const goal = { pos: vec(0.049013, 0) };
        const view = flight.view(entry);
        expect(goal.pos.x / entry.vel.x).toBeLessThan(Math.PI / view.turnRate);
        const exit = flight.step(entry, goal, 1).state;
        expect(exit.vel.x).toBeGreaterThan(entry.vel.x);
        expect(exit.angVel).toBe(0);
    });

    test(model + ' holds the braking axis through a VIA trim of either sign', () =>
    {
        for (const dt of [1, 1 / 60]) for (const sign of [-1, 1])
        {
            const helm = createFlightState(model, ePilotKind.Reactive, undefined, SHIPS.burevestnik);
            const flight = helm.flight;
            if (!(flight instanceof VernierFlight)) throw new Error('Expected verniers');
            const { accel, rcsAccel } = flight.view(helm.s);
            // Between the full and half-authority braking distances the
            // passage speed is binding. Either correction fits one jet tick.
            const speed = 1;
            const range = 0.75 * speed * speed / accel;
            const goal = { via: true, pos: vec(range, 0), arrive: vec(speed, 0) };
            const entry = { ...helm.s, heading: Math.PI, angVel: 0, vel: vec(speed + sign * rcsAccel * dt / 2, 0) };
            expect(flight.pilot.hasArrived(flight.view(entry), goal, dt)).toBe(false);
            const exit = flight.step(entry, goal, dt).state;
            expect(exit.vel.x).toBeCloseTo(speed, 12);
            expect(exit.angVel).toBe(0);
            expect(exit.propellant).toBeLessThan(entry.propellant);
        }
    });
}

test.each([-1, 1])('a throttled lateral correction can hold its axis while arresting spin (%s)', sign =>
{
    // Measured Swift approach, reflected across the x axis. The lateral
    // forecast brackets a steady correction below the available thrust.
    const helm = createFlightState(eFlightModelId.M8, ePilotKind.Reactive, undefined, SHIPS.swift);
    const flight = helm.flight;
    if (!(flight instanceof VernierFlight)) throw new Error('Expected verniers');
    const state = {
        ...helm.s, heading: sign * 2.884087, angVel: -sign * 3.27e-7,
        vel: vec(4.596910, -sign * 1.495836), propellant: 216.85,
    };
    const goal = { pos: vec(3150.1802, -sign * 1025.8975) };
    const view = flight.view(state);
    const step = flight.step(state, goal, 1);
    const impulse = length(sub(step.state.vel, state.vel));
    expect(impulse).toBeGreaterThan(view.rcsAccel);
    expect(impulse).toBeLessThan(view.accel);
    expect(step.state.angVel).toBe(0);
    expect(step.state.heading).toBeCloseTo(state.heading, 12);
});

test.each([
    { ship: SHIPS.burevestnik, distance: 3000, angle: 90, cap: Infinity },
    { ship: SHIPS.herald, distance: 2800, angle: 45, cap: 1800 },
    { ship: SHIPS.burevestnik, distance: 1800, angle: 90, cap: 1800 },
    { ship: SHIPS.pike, distance: 2800, angle: 90, cap: 1800 },
    { ship: SHIPS.bogatyr, distance: 2450, angle: 90, cap: 1800 },
])('$ship.id Reactive crosses a $distance km bend without rapid spin reversals', ({ ship, distance, angle, cap }) =>
{
    const helm = createFlightState(eFlightModelId.M8, ePilotKind.Reactive, undefined, ship);
    setFlightStep(helm, 1);
    helm.s.heading = 0;
    const a = vec(distance, 0);
    const b = add(a, fromAngle(angle * Math.PI / 180, distance));
    const limit = orderSpeedLimit(helm.flight.view(helm.s).accel, undefined, cap);
    goToPoint(helm, a, limit);
    addRoutePoint(helm, b, limit);
    let sign = 0;
    let last = -Infinity;
    let consecutive = 0;
    let longest = 0;
    let closest = Infinity;
    let peakSpeed = 0;
    for (let i = 0; i < 10_000; i++)
    {
        stepFlightState(helm);
        closest = Math.min(closest, length(sub(a, helm.s.pos)));
        peakSpeed = Math.max(peakSpeed, length(helm.s.vel));
        // Ignore unresolved spin below a microdegree/s. Count changes of
        // spin direction, including a one-tick pause between them.
        if (Math.abs(helm.s.angVel) > Math.PI / 180 * 1e-6)
        {
            const next = Math.sign(helm.s.angVel);
            if (sign && sign !== next)
            {
                consecutive = i - last <= 2 ? consecutive + 1 : 1;
                longest = Math.max(longest, consecutive);
                last = i;
            }
            sign = next;
        }
        if (helm.route!.index === 1 && !helm.s.angVel && atGoal(helm.flight.view(helm.s), { pos: b }, 1)) break;
    }
    expect(helm.route!.index).toBe(1);
    expect(atGoal(helm.flight.view(helm.s), { pos: b }, 1)).toBe(true);
    expect(helm.s.angVel).toBe(0);
    expect(helm.s.propellant).toBeGreaterThan(0);
    expect(peakSpeed).toBeLessThanOrEqual(limit + 1e-10);
    expect(closest).toBeLessThan(distance / 10);
    expect(longest).toBeLessThan(4);
});

test.each([-1, 1])('Herald removes cross-track drift before a sharp Reactive bend (%s)', sign =>
{
    const helm = createFlightState(eFlightModelId.M8, ePilotKind.Reactive, undefined, SHIPS.herald);
    setFlightStep(helm, 1);
    helm.s.heading = 0;
    helm.s.vel = vec(0.25, sign * 0.5);
    const turn = vec(1700, 0);
    const end = add(turn, fromAngle(-sign * 3 * Math.PI / 4, 2400));
    const limit = orderSpeedLimit(helm.flight.view(helm.s).accel, undefined, 450);
    goToPoint(helm, turn, limit);
    addRoutePoint(helm, end, limit);

    let closest = Infinity;
    let passed = false;
    for (let i = 0; i < 5000; i++)
    {
        stepFlightState(helm);
        closest = Math.min(closest, length(sub(turn, helm.s.pos)));
        if (helm.route!.index === 1)
        {
            passed = true;
            if (helm.s.vel.x < 0) break;
        }
    }
    // One sample of travel is a resolution check for this particular turn.
    // Reactive can release the marker before closest approach.
    expect(passed).toBe(true);
    expect(closest).toBeLessThanOrEqual(limit * helm.dt);
});
