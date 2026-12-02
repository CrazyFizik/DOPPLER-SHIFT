import { expect, test } from 'vitest';
import { createFlight, type FlightModelId } from '../src/sim/flight/installed';
import { createFlightForecast, createFlightState, goToPoint, setFlightStep, setIntegrationMethod, stepFlightState } from '../src/sim/ship/flightState';
import { plotComparisonRoute } from '../src/lab/flightComparison';
import { FlightPlot } from '../src/lab/flightPlot';
import { DEFAULT_INTEGRATION_METHOD } from '../src/sim/physics/integrator';

test('all eight installed models retain the method across clones and pilot changes', () => {
  for (const model of ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8'] as FlightModelId[]) {
    expect(createFlight(model, 'zem').integrationMethod).toBe(DEFAULT_INTEGRATION_METHOD);
    const flight = createFlight(model, 'zem', 'rk4');
    expect(flight.integrationMethod).toBe('rk4');
    expect(flight.clone().integrationMethod).toBe('rk4');
    expect(flight.withPilot('reactive').integrationMethod).toBe('rk4');
    const changed = flight.withIntegrationMethod('velocityVerlet');
    expect(changed.integrationMethod).toBe('velocityVerlet');
    expect(changed.propulsion.ratings).toBe(flight.propulsion.ratings);
    expect(changed.pilot).not.toBe(flight.pilot);
  }
});

test('changing integration preserves motion and orders while invalidating the active plan', () => {
  const ship = createFlightState('m8', 'reactive');
  ship.s = { pos: { x: 3, y: -2 }, vel: { x: 0.2, y: -0.1 }, heading: 0.7, angVel: 0.02, propellant: 731 };
  ship.tick = 412;
  goToPoint(ship, { x: 100, y: 20 });
  ship.keepCourse = true;
  const state = ship.s, route = ship.route!, pilot = ship.flight.pilot, version = ship.version;
  route.legAccel = 0.002;
  route.legOrder = { index: 0, stop: false, pilot: 'reactive', goal: { pos: route.points[0] } };
  setIntegrationMethod(ship, 'rk4');
  expect(ship.s).toBe(state);
  expect(ship.route).toBe(route);
  expect(ship.route!.points).toEqual([{ x: 100, y: 20 }]);
  expect(ship.route!.index).toBe(0);
  expect(ship.route!.finished).toBe(false);
  expect(ship.route!.legAccel).toBeNull();
  expect(ship.route!.legOrder).toBeUndefined();
  expect(ship.orderKind).toBe('goTo');
  expect(ship.keepCourse).toBe(true);
  expect(ship.tick).toBe(412);
  expect(ship.flight.pilot.kind).toBe('reactive');
  expect(ship.flight.pilot).not.toBe(pilot);
  expect(ship.flight.integrationMethod).toBe('rk4');
  expect(ship.version).toBe(version + 1);
  const nextPilot = ship.flight.pilot;
  setIntegrationMethod(ship, 'rk4');
  expect(ship.flight.pilot).toBe(nextPilot);
  expect(ship.version).toBe(version + 1);
});

test('Flight Lab serializes the method and switches without replaying the live state', () => {
  const ship = createFlightState('m3');
  const route = plotComparisonRoute(ship.model, ship.s, 0, [{ x: 10, y: 1 }], false, 'rk4');
  const transferred = structuredClone(route);
  expect(transferred.integrationMethod).toBe('rk4');
  const canvas = { getContext: () => ({}) } as unknown as HTMLCanvasElement;
  const plot = new FlightPlot(canvas, transferred, 'zem');
  expect(plot.live.flight.integrationMethod).toBe('rk4');
  const state = { ...ship.s, pos: { x: 3, y: 0.5 }, vel: { x: 0.1, y: 0.02 } };
  plot.live.state = state;
  plot.live.ticks = 120;
  plot.setIntegrationMethod('backwardEuler');
  expect(plot.live.state).toBe(state);
  expect(plot.live.ticks).toBe(120);
  expect(plot.live.route.state).toEqual(ship.s);
  expect(plot.live.route.goals).toEqual(route.goals);
  expect(plot.live.flight.integrationMethod).toBe('backwardEuler');
});

test('changing the flight step replans the same route and the preview flies that new grid', () => {
  const ship = createFlightState('m8', 'bangBang');
  const destination = { x: 120, y: 30 };
  goToPoint(ship, destination);
  for (let i = 0; i < 45; i++) stepFlightState(ship);
  const state = ship.s;
  const tick = ship.tick;
  const forecast = createFlightForecast();
  const before = forecast.updateWithEnd(ship, ship.version, 40);
  setFlightStep(ship, 1);
  expect(ship.s).toBe(state);
  expect(ship.route?.points).toEqual([destination]);
  const after = forecast.updateWithEnd(ship, ship.version, 40);
  expect(after.end.timeTicks).toBe(tick + 40 * 60);
  expect(after.end.s.pos).not.toEqual(before.end.s.pos);
  for (let i = 0; i < 40; i++) stepFlightState(ship);
  expect(ship.s).toEqual(after.end.s);
});
