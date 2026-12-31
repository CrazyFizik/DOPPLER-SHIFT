import { expect, test } from 'vitest';
import { designAcceleration, TRADER_BLUEPRINT } from '../src/sim/blueprints';
import { eFlightModelId, ePilotKind } from '../src/sim/flight/enums';
import { createFlight } from '../src/sim/flight/installed';
import { eIntegrationMethod } from '../src/sim/physics/enums';
import {
    addRoutePoint, createDefaultFlight, createFlightForecast, createFlightState, goToPoint, orderRendezvous,
    orderStation, orderStop, setAccelLimit, setFlightEffectiveness, setFlightModel, setFlightStep, setIntegrationMethod,
    setPilot, stepFlightState, toggleKeepCourse, type FlightState,
} from '../src/sim/ship/flightState';

test('M8 to M7 and back continues the burn from the current position, tank and clock', () =>
{
    const ship = createDefaultFlight();
    setFlightStep(ship, 1);
    ship.keepCourse = true;
    goToPoint(ship, { x: 0, y: 6000 });
    for (let i = 0; i < 60; i++) stepFlightState(ship);
    expect(ship.s.pos.y).toBeGreaterThan(5);
    expect(ship.s.propellant).toBeLessThan(ship.blueprint.propellant.capacity_t);
    expect(ship.thrust).toBeGreaterThan(0);

    const forecast = createFlightForecast();
    forecast.updateWithEnd(ship, ship.version, 1);
    for (const model of [eFlightModelId.M7, eFlightModelId.M8])
    {
        const state = structuredClone(ship.s);
        const { tick, timeTicks, version, route, flight } = ship;
        expect(route!.legOrder).toBeDefined();
        setFlightModel(ship, model);
        expect(ship.model).toBe(model);
        expect(ship.s).toEqual(state);
        expect(ship).toMatchObject({ tick, timeTicks, dt: 1, orderKind: 'goTo', keepCourse: true, version: version + 1 });
        expect(ship.route).toBe(route);
        expect(route!.points).toEqual([{ x: 0, y: 6000 }]);
        expect(route!.legAccel).toBeNull();
        expect(route!.legOrder).toBeUndefined();
        expect(ship.flight.pilot).not.toBe(flight.pilot);
        expect(ship.flight.pilot.kind).toBe(ePilotKind.BangBang);
        const preview = forecast.updateWithEnd(ship, ship.version, 1);
        expect(preview.end.model).toBe(model);
        stepFlightState(ship);
        expect(ship.s).toEqual(preview.end.s);
        expect(ship.s.pos.y).toBeGreaterThan(state.pos.y);
        expect(ship.s.propellant).toBeLessThan(state.propellant);
    }
    expect(ship.tick).toBe(62);
    expect(ship.timeTicks).toBe(62 * 60);
});

test('changing family retains the active leg, pilot, integration, spin and damaged drive ratings', () =>
{
    const ship = createFlightState(eFlightModelId.M8, ePilotKind.Reactive, eIntegrationMethod.Rk4, TRADER_BLUEPRINT);
    setFlightStep(ship, 1 / 60);
    setFlightEffectiveness(ship, 0.5, 0.25, 0.4);
    goToPoint(ship, { x: 0, y: 2 });
    addRoutePoint(ship, { x: 5, y: 20 });
    ship.route!.index = 1;
    ship.s.angVel = 0.01;
    setFlightModel(ship, eFlightModelId.M6);
    const expected = createFlight(eFlightModelId.M6, ePilotKind.Reactive, eIntegrationMethod.Rk4,
        0.5, 0.25, TRADER_BLUEPRINT, 0.4, designAcceleration(TRADER_BLUEPRINT));
    expect(ship.flight.propulsion.ratings).toEqual(expected.propulsion.ratings);
    expect(ship.flight.integrationMethod).toBe(eIntegrationMethod.Rk4);
    expect(ship.flight.pilot.kind).toBe(ePilotKind.Reactive);
    expect(ship.s.angVel).toBe(0.01);
    expect(ship.dt).toBe(1 / 60);
    expect(ship.route).toMatchObject({ index: 1, points: [{ x: 0, y: 2 }, { x: 5, y: 20 }] });
    const { version, flight } = ship;
    setFlightModel(ship, eFlightModelId.M6);
    expect(ship.version).toBe(version);
    expect(ship.flight).toBe(flight);
});

test.each([true, false])('a switch on the arrival tick credits the old pilot for reaching the marker, via=%s', via =>
{
    const ship = createFlightState(eFlightModelId.M1);
    ship.keepCourse = true;
    goToPoint(ship, { x: 10, y: 0 });
    if (via) addRoutePoint(ship, { x: 20, y: 0 });
    stepFlightState(ship);
    // The hull has reached the commanded state. The next guidance step normally advances the route.
    const goal = ship.flight.pilot.goal!;
    ship.s = { ...ship.s, pos: goal.pos, vel: goal.arrive! };
    setFlightModel(ship, eFlightModelId.M2);
    stepFlightState(ship);
    expect(ship.route!.index).toBe(via ? 1 : 0);
    expect(ship.route!.finished).toBe(!via);
});

function atCappedHandover(): FlightState
{
    const ship = createDefaultFlight();
    setFlightStep(ship, 1);
    goToPoint(ship, { x: 3_600, y: 0 }, 1.5);
    addRoutePoint(ship, { x: 3_600, y: 3_600 }, 1.5);
    for (let tick = 0; tick < 5_000 && ship.route!.cruise?.turn?.left !== 0; tick++) stepFlightState(ship);
    expect(ship.route!.cruise?.turn?.left).toBe(0);
    expect(ship.route!.index).toBe(0);
    return ship;
}

test.each([
    ['pilot', (ship: FlightState) => setPilot(ship, ePilotKind.Zem)],
    ['model', (ship: FlightState) => setFlightModel(ship, eFlightModelId.M5)],
    ['step', (ship: FlightState) => setFlightStep(ship, 1 / 60)],
    ['integrator', (ship: FlightState) => setIntegrationMethod(ship, eIntegrationMethod.Rk4)],
    ['thrust', (ship: FlightState) => setAccelLimit(ship, 0.002)],
    ['damage', (ship: FlightState) => setFlightEffectiveness(ship, 0.5, 0.5)],
    ['order limit', (ship: FlightState) => addRoutePoint(ship, { x: 0, y: 3_600 }, 1)],
] as const)('changing %s at a capped handover credits the completed VIA exactly once', (_, change) =>
{
    const ship = atCappedHandover();
    const state = structuredClone(ship.s);
    change(ship);
    expect(ship.s).toEqual(state);
    stepFlightState(ship);
    expect(ship.route!.index).toBe(1);
    expect(ship.route!.legOrder?.goal.pos).toEqual({ x: 3_600, y: 3_600 });
});

test('a scheduled handover without the required velocity does not credit the VIA on a switch', () =>
{
    const ship = atCappedHandover();
    ship.s.vel = { x: 0, y: 0 };
    setPilot(ship, ePilotKind.Zem);
    stepFlightState(ship);
    expect(ship.route!.index).toBe(0);
});

test('switching to vector flight keeps the age of a moving rendezvous fix', () =>
{
    const ship = createDefaultFlight();
    orderRendezvous(ship, { x: 25, y: 10 }, { x: 0.5, y: 0.2 });
    stepFlightState(ship);
    const fix = structuredClone(ship.rendezvous);
    setFlightModel(ship, eFlightModelId.M2);
    expect(ship.orderKind).toBe('rendezvous');
    expect(ship.rendezvous).toEqual(fix);
    expect(ship.timeTicks).toBeGreaterThan(fix!.timeTicks);
});

test('a formation sample survives a mass change and expires when the new drive lacks verniers', () =>
{
    const ship = createDefaultFlight();
    orderStation(ship, 2, { x: 1, y: 0 }, { x: 0, y: 0 }, 0.1, 10);
    const sample = ship.station;
    setFlightModel(ship, eFlightModelId.M7);
    expect(ship.orderKind).toBe('station');
    expect(ship.station).toBe(sample);
    setFlightModel(ship, eFlightModelId.M5);
    expect(ship.orderKind).toBe('coast');
    expect(ship.station).toBeNull();
});

test('STOP changes between direct braking and a computed stopping point without losing the order', () =>
{
    const ship = createDefaultFlight();
    ship.s.vel = { x: 1, y: 0 };
    orderStop(ship);
    toggleKeepCourse(ship);
    setFlightModel(ship, eFlightModelId.M4);
    expect(ship.orderKind).toBe('stop');
    expect(ship.route!.points[0].x).toBeGreaterThan(0);
    setFlightStep(ship, 1);
    setFlightModel(ship, eFlightModelId.M8);
    expect(ship.orderKind).toBe('stop');
    expect(ship.keepCourse).toBe(true);
    expect(ship.route).toBeNull();
});

test('STOP with failed steering cannot install a non-finite waypoint on a model switch', () =>
{
    const ship = createDefaultFlight();
    ship.s.vel = { x: 1, y: 0 };
    setFlightEffectiveness(ship, 1, 0);
    orderStop(ship);
    setFlightModel(ship, eFlightModelId.M3);
    expect(ship.orderKind).toBe('stop');
    expect(ship.route).toBeNull();
    stepFlightState(ship);
    expect(ship.s.vel).toEqual({ x: 1, y: 0 });
    setFlightEffectiveness(ship, 1, 1);
    expect(ship.orderKind).toBe('stop');
    expect(Number.isFinite(ship.route!.points[0].x)).toBe(true);
    expect(ship.route!.points[0].x).toBeGreaterThan(ship.s.pos.x);
});
