import { expect, test } from 'vitest';
import { Astrogation } from '../src/game/ceres/Astrogation';
import { createCeresRun, stepSectorRun } from '../src/game/sector';
import { SHIPS } from '../src/sim/blueprints';
import { eFlightModelId, eOrderStatus, ePilotKind } from '../src/sim/flight/enums';
import { atGoal } from '../src/sim/flight/flightPilot';
import { PILOT_KINDS } from '../src/sim/flight/installed';
import { orderSpeedLimit } from '../src/sim/flight/speedLimit';
import {
    cloneHelm, createDefaultFlight, createFlightState, flightWorldView, goToPoint, orderStop, setAccelLimit, setFlightEffectiveness,
    setFlightStep, setPilot, stepFlightState,
} from '../src/sim/ship/flightState';
import { vec } from '../src/sim/vec';

test('confirming the same Ceres departure during the initial turn preserves a useful arrival time', () =>
{
    const run = createCeresRun(undefined, 7);
    const chart = new Astrogation(run);
    const helm = run.duel.player.helm;
    chart.TransferOrder();
    const destination = chart.Pending!.Point;
    expect(chart.Confirm(10_000)).toBe(true);
    for (let i = 0; i < 10; i++) stepSectorRun(run);
    const remaining = helm.flight.pilot.ticksLeft;
    expect(remaining).toBeGreaterThan(0);
    expect(Number.isFinite(remaining)).toBe(true);
    chart.TransferOrder();
    expect(chart.Pending!.Point).toEqual(destination);
    expect(chart.Confirm(10_000)).toBe(true);
    stepSectorRun(run);
    expect(helm.route!.points).toEqual([destination]);
    expect(helm.flight.pilot.ticksLeft).toBeGreaterThan(0);
    expect(helm.flight.pilot.ticksLeft).toBeLessThan(2 * remaining);

    // Continue the actual departure on a forecast helm. The speed governor
    // can own the stopping impulse. On release the bridge must see DONE.
    const copy = cloneHelm(helm);
    const goal = { pos: destination };
    const deadline = copy.tick + 2 * remaining;
    while (copy.tick < deadline && !atGoal(copy.flight.view(copy.s), goal, copy.dt)) stepFlightState(copy);
    expect(atGoal(copy.flight.view(copy.s), goal, copy.dt)).toBe(true);
    stepFlightState(copy);
    expect(copy.s.vel).toEqual(vec(0, 0));
    expect(copy.s.angVel).toBe(0);
    expect(copy.route?.cruise?.active).toBe(false);
    expect(copy.flight.pilot.ticksLeft).toBe(0);
    expect(flightWorldView(copy, null).status).toBe(eOrderStatus.Done);
});

test.each(Object.values(SHIPS))('$id can replan a departure from the first powered sample', blueprint =>
{
    const target = vec(6000, 0);
    for (const action of ['repeat', 'speed', 'main', 'limit'])
    {
        const helm = createDefaultFlight(blueprint);
        setFlightStep(helm, 1);
        const acceleration = helm.flight.view(helm.s).accel;
        const cap = orderSpeedLimit(acceleration, undefined, 1800);
        goToPoint(helm, target, cap);
        stepFlightState(helm);
        const remaining = helm.flight.pilot.ticksLeft;
        expect(Number.isFinite(remaining) && remaining > 0).toBe(true);
        if (action === 'limit') setAccelLimit(helm, 0.9 * acceleration);
        else if (action === 'main') setFlightEffectiveness(helm, 0.9, 1);
        else goToPoint(helm, target, action === 'speed' ? cap / 2 : cap);
        stepFlightState(helm);
        // Even halving the cruise speed cannot justify the long brake from the tiny launch velocity.
        expect(helm.flight.pilot.ticksLeft, action).toBeLessThan(3 * remaining);
        expect(helm.route!.points).toEqual([target]);
    }
});

for (const model of Object.values(eFlightModelId))
{
    test.each(PILOT_KINDS)(model + ' %s does not book a slow brake from a collinear waypoint', pilot =>
    {
        const helm = createFlightState(model, pilot, undefined, SHIPS.burevestnik);
        setFlightStep(helm, 1);
        helm.s.heading = Math.PI;
        helm.s.vel = vec(1, 0);
        // At 1 km/s an equal-impulse coast-down over 12,001 ticks also lands here.
        // A powered ship can accelerate and stop before a 6,000 s unpowered flyby.
        const target = vec(6000, 0);
        const quote = helm.flight.estimate(helm.s, { pos: target }, 1);
        // Unscheduled pilots may leave an ordinary powered ETA unknown.
        if (helm.flight.pilot.schedulesArrival || quote.ticks !== Infinity) expect(quote.ticks).toBeLessThan(6000);
        goToPoint(helm, target);
        stepFlightState(helm);
        const { schedulesArrival, ticksLeft } = helm.flight.pilot;
        if (schedulesArrival || ticksLeft !== Infinity) expect(ticksLeft).toBeLessThan(6000);
    });
}

test.each([eFlightModelId.M7, eFlightModelId.M8])(
    '%s compares an aligned uniform brake with a faster powered transfer', model =>
{
    const helm = createFlightState(model, ePilotKind.BangBang, undefined, SHIPS.burevestnik);
    setFlightStep(helm, 1);
    helm.s.heading = Math.PI;
    helm.s.vel = vec(1, 0);
    // The jets alone need longer than a uniform main burn. Axial thrust
    // with two turns can still beat the unpowered 2,000 second passage.
    const target = vec(2000, 0);
    const quote = helm.flight.estimate(helm.s, { pos: target }, 1);
    const offGrid = helm.flight.estimate(helm.s, { pos: vec(target.x + 0.001, 0) }, 1);
    expect(quote.ticks).toBeLessThan(2000);
    expect(Math.abs(quote.ticks - offGrid.ticks)).toBeLessThanOrEqual(1);
    goToPoint(helm, target);
    for (let i = 0; i < 2000 && helm.route; i++) stepFlightState(helm);
    expect(helm.s.pos.x).toBeCloseTo(target.x, 5);
    expect(helm.s.vel.x).toBeCloseTo(0, 9);
});

test('a STOP at a raised thrust rating moves its marker while a plotted destination stays fixed', () =>
{
    const helm = createFlightState(eFlightModelId.M2, ePilotKind.BangBang);
    setFlightStep(helm, 1);
    helm.s.vel = vec(1, 0);
    const rated = helm.flight.view(helm.s).accel;
    setAccelLimit(helm, rated / 2);
    orderStop(helm);
    const point = helm.route!.points[0];
    setAccelLimit(helm, rated);
    expect(helm.route!.points[0].x).toBeLessThan(point.x);
    goToPoint(helm, point);
    setAccelLimit(helm, rated * 0.9);
    expect(helm.route!.points[0]).toEqual(point);
    stepFlightState(helm);
    expect(helm.s.vel.x).toBeGreaterThan(1);
});

test.each([eFlightModelId.M2, eFlightModelId.M4, eFlightModelId.M6])(
    '%s keeps the funded STOP impulse across a pilot change, even when GO TO names the same point', model =>
{
    const helm = createFlightState(model, ePilotKind.BangBang, undefined, SHIPS.burevestnik);
    setFlightStep(helm, 1);
    setAccelLimit(helm, Infinity);
    helm.s.vel = vec(4, 0);
    helm.s.heading = Math.PI;
    const ticks = Math.ceil(4 / helm.flight.view(helm.s).accel);
    orderStop(helm);
    const point = helm.route!.points[0];
    expect(point.x).toBeCloseTo(4 * (ticks - 1) / 2, 10);
    for (let i = 0; i < Math.floor(ticks / 2); i++) stepFlightState(helm);
    const plotted = cloneHelm(helm);
    // The second ship gets an ordinary destination. Its lighter tank now
    // permits a shorter brake than the one booked at STOP entry.
    expect(Math.ceil(helm.s.vel.x / helm.flight.view(helm.s).accel)).toBeLessThan(ticks - helm.tick);
    goToPoint(plotted, point);
    setPilot(plotted, ePilotKind.Reactive);
    setPilot(helm, ePilotKind.Reactive);
    stepFlightState(helm);
    stepFlightState(plotted);
    expect(helm.flight.pilot.ticksLeft).toBe(ticks - helm.tick);
    expect(plotted.flight.pilot.ticksLeft).not.toBe(ticks - helm.tick);
    while (helm.tick < ticks) stepFlightState(helm);
    expect(helm.s.vel).toEqual(vec(0, 0));
    expect(helm.s.pos.x).toBeCloseTo(point.x, 8);
});

for (const model of [eFlightModelId.M2, eFlightModelId.M4, eFlightModelId.M6])
{
    test.each(PILOT_KINDS)(model + ' %s quotes the current STOP by its marker while mass is falling', pilot =>
    {
        const helm = createFlightState(model, pilot, undefined, SHIPS.burevestnik);
        setFlightStep(helm, 1);
        setAccelLimit(helm, Infinity);
        helm.s.vel = vec(4, 0);
        helm.s.heading = Math.PI;
        const ticks = Math.ceil(4 / helm.flight.view(helm.s).accel);
        orderStop(helm);
        const marker = helm.route!.points[0];
        for (let i = 0; i < Math.floor(ticks / 2); i++) stepFlightState(helm);
        // The lightened ship could brake earlier if ordered to start over now.
        const left = ticks - helm.tick;
        expect(Math.ceil(helm.s.vel.x / helm.flight.view(helm.s).accel)).toBeLessThan(left);
        const quote = helm.flight.estimate(helm.s, { pos: { ...marker } }, 1);
        expect(quote.ticks).toBe(left);
        expect(quote.deltaV).toBeCloseTo(helm.s.vel.x, 9);
        expect(helm.flight.pilot.ticksLeft).toBe(left);
    });
}

for (const model of [eFlightModelId.M5, eFlightModelId.M6])
{
    test.each(PILOT_KINDS)(model + ' %s inherits the remaining dark ticks when the nose becomes ready early', pilot =>
    {
        const helm = createFlightState(model, ePilotKind.Zem);
        setFlightStep(helm, 1);
        helm.s.heading = 0;
        helm.s.angVel = Math.PI / 30;
        helm.s.vel = vec(0.5, 0);
        orderStop(helm);
        const point = helm.route!.points[0];
        const burns = Math.ceil(helm.s.vel.x / helm.flight.view(helm.s).accel);
        const total = helm.flight.estimate(helm.s, { pos: point }, 1).ticks;
        const ignition = total - burns;
        expect(ignition).toBeGreaterThan(2);
        expect(ignition).toBeLessThan(100);
        for (let i = 0; i < ignition - 2; i++) stepFlightState(helm);
        const original = cloneHelm(helm);
        setPilot(helm, pilot);
        stepFlightState(helm);
        expect(helm.thrust).toBe(0);
        expect(helm.flight.pilot.ticksLeft).toBe(burns + 1);
        stepFlightState(helm);
        expect(helm.thrust).toBe(0);
        for (let i = 0; i < burns; i++) stepFlightState(helm);
        expect(helm.s.vel).toEqual(vec(0, 0));
        expect(helm.s.pos.x).toBeCloseTo(point.x, 9);
        for (let i = 0; i < burns + 2; i++) stepFlightState(original);
        expect(helm.s).toEqual(original.s);
    });
}
