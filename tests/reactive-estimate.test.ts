import { expect, test } from 'vitest';
import { addRoutePoint, createFlightState, goToPoint, routeBudget, flightWorldView, stepFlightState } from '../src/sim/ship/flightState';
import { comparePilotRoute, plotComparisonRoute } from '../src/lab/flightComparison';
import { SIM_DT } from '../src/sim/clock';
import { vec } from '../src/sim/vec';
import { ePilotKind, eFlightModelId } from '../src/sim/flight/enums';

test.each([eFlightModelId.M1, eFlightModelId.M2, eFlightModelId.M3, eFlightModelId.M4, eFlightModelId.M5, eFlightModelId.M6, eFlightModelId.M7, eFlightModelId.M8] as const)(
  '%s dry plotted passes retain their geometry; a reversal and an explicit zero-speed VIA need a stop', model => {
    const ship = createFlightState(model, ePilotKind.Reactive);
    ship.s.propellant = 0;
    ship.s.vel = vec(1, 0);
    const points = [vec(1.005, 0), vec(2.005, 0), vec(3.005, 0)];
    goToPoint(ship, points[0]);
    for (const point of points.slice(1)) addRoutePoint(ship, point);
    expect(routeBudget(ship)?.current).toBe('feasible');
    const replay = comparePilotRoute(plotComparisonRoute(model, ship.s, 0, points, false), ePilotKind.Reactive, 360);
    expect(replay.status).toBe('dry');
    expect(replay.leg).toBe(3);
    // Both inbound planes are crossed at full coasting speed. The final STOP is unfunded.
    for (let tick = 0; tick < 123; tick++) stepFlightState(ship, SIM_DT);
    expect(ship.route!.index).toBe(2);
    expect(ship.s.vel).toEqual(vec(1, 0));
    expect(flightWorldView(ship).status).toBe('noPropellant');

    const reversal = plotComparisonRoute(model, { ...ship.s, pos: vec(0, 0) }, 0, [points[0], vec(-1, 0)], false);
    expect(comparePilotRoute(reversal, ePilotKind.Reactive, 180).leg).toBe(1);
    const explicitStop = { pos: vec(4, 0), arrive: vec(0, 0), via: true };
    expect(ship.flight.estimate(ship.s, explicitStop, SIM_DT).deltaV).toBe(Infinity);
  });

test.each([eFlightModelId.M1, eFlightModelId.M2, eFlightModelId.M3, eFlightModelId.M4] as const)('%s reactive guidance flies without inventing a scheduled arrival', model => {
  const ship = createFlightState(model, ePilotKind.Reactive);
  ship.s.heading = 0;
  const goal = { pos: vec(0.5, 0), arrive: vec(0, 0) };
  // A brake-curve command needs the current state. A general flight's ETA and
  // fuel cannot be certified without separately propagating that changing law.
  expect(ship.flight.estimate(ship.s, goal, SIM_DT)).toEqual({ ticks: Infinity, deltaV: Infinity });
  const next = ship.flight.step(ship.s, goal, SIM_DT);
  expect(next.throttle).toBeGreaterThan(0);
  expect(ship.flight.pilot.ticksLeft).toBe(Infinity);
  // Missing a schedule is not a failure to control or a reason for Lab to stop.
  const replay = comparePilotRoute({ model, state: ship.s, startTick: 0, goals: [goal] }, ePilotKind.Reactive, 6000);
  expect(replay.status).toBe('arrived');
  expect(replay.positionError).toBeLessThan(1e-7);
  expect(replay.velocityError).toBeLessThan(1e-9);
});

test.each([eFlightModelId.M1, eFlightModelId.M2, eFlightModelId.M3, eFlightModelId.M4] as const)('%s dry reactive VIA uses plane progress rather than its speed hint', model => {
  const ship = createFlightState(model, ePilotKind.Reactive);
  const wetAcceleration = ship.flight.view(ship.s).accel;
  ship.s.vel = vec(1, 0);
  ship.s.propellant = 0;
  const anchor = { pos: vec(1.005, 0), arrive: vec(0.2, 0), via: true };
  const course = { pos: vec(2, 0), arrive: vec(1, 0) };
  expect(ship.flight.estimate(ship.s, anchor, SIM_DT)).toEqual({ ticks: 61, deltaV: 0 });
  const replay = comparePilotRoute({ model, state: ship.s, startTick: 0, goals: [anchor, course] }, ePilotKind.Reactive);
  expect(replay.status).toBe('arrived');
  expect(replay.leg).toBe(2);
  expect(replay.elapsedSeconds).toBe(61 * SIM_DT);
  expect(replay.deltaV).toBe(0);

  goToPoint(ship, anchor.pos);
  addRoutePoint(ship, course.pos);
  // This leg was issued with working propulsion; its speed hint survives depletion.
  ship.route!.legAccel = wetAcceleration;
  expect(routeBudget(ship)?.current).toBe('feasible');
  expect(flightWorldView(ship).status).toBe('active');
  for (const velocity of [vec(0, 1), vec(-1, 0)]) {
    const state = { ...ship.s, vel: velocity };
    expect(ship.flight.estimate(state, anchor, SIM_DT).deltaV).toBe(Infinity);
  }
});
