import { KESTREL } from '../src/sim/blueprints';
import { expect, test } from 'vitest';
import {
  addRoutePoint, orderCoast, createFlightForecast, createFlightState, goToPoint, flightDeltaV, flightMassTonnes,
  flightMaxAccel, routeBudget, flightWorldView, stepFlightState, orderStop,
  toggleKeepCourse, type FlightState,
} from '../src/sim/ship/flightState';
import { SIM_DT } from '../src/sim/clock';
import { add, deg, fromAngle, length, sub, vec } from '../src/sim/vec';
import { atGoal, tolerances } from '../src/sim/flight/flightPilot';
import { VernierZemPilot } from '../src/sim/flight/vernier/zem';
import { flightTrackExtension } from '../src/game/plotForecast';

function flyOrder(ship: FlightState, limitSeconds: number): void {
  for (let tick = 0; tick < limitSeconds / SIM_DT; tick++) {
    stepFlightState(ship, SIM_DT);
    const route = ship.route;
    if (route?.finished) return;
    if (route && route.index === route.points.length - 1 && ship.flight.pilot.arrived) return;
  }
  throw new Error(`${ship.model} failed to arrive within ${limitSeconds}s: ${JSON.stringify(ship.s)}`);
}

test.each(['zem', 'bangBang', 'reactive'] as const)('%s keeps the last powered arrival tolerance after cutoff', (kind) => {
  const ship = createFlightState('m8', kind);
  const flight = ship.flight;
  const goal = { pos: ship.s.pos };
  const tolerance = tolerances(flight.view(ship.s), goal, SIM_DT);
  flight.step(ship.s, goal, SIM_DT);
  const dry = { ...ship.s, propellant: 0, vel: vec(tolerance.vel / 2, 0) };
  const view = flight.view(dry);
  expect(atGoal(view, goal, SIM_DT)).toBe(false);
  expect(flight.pilot.hasArrived(view, goal, SIM_DT)).toBe(true);
  expect(flight.estimate(dry, goal, SIM_DT)).toEqual({ ticks: 0, deltaV: 0 });
  flight.step(dry, goal, SIM_DT);
  expect(flight.pilot.arrived).toBe(true);
});

test.each(['m7', 'm8'] as const)('%s launches with one fully usable hydrogen load inside the rated wet mass', function (model) {
  const ship = createFlightState(model);
  expect(ship.s.propellant).toBe(KESTREL.propellantCapacity);
  expect(flightMassTonnes(ship)).toBe((KESTREL.dryMass + KESTREL.propellantCapacity));
  expect(flightMaxAccel(ship)).toBeCloseTo((3500 + 225) / ((KESTREL.dryMass + KESTREL.propellantCapacity) * 1000), 12);
  let mainOnlyDeltaV = 35 * KESTREL.propellantCapacity / (KESTREL.dryMass + KESTREL.propellantCapacity);
  if (model === 'm8') mainOnlyDeltaV = 35 * Math.log((KESTREL.dryMass + KESTREL.propellantCapacity) / 515);
  expect(flightDeltaV(ship)).toBeCloseTo(mainOnlyDeltaV, 10);
});

test.each(['m7', 'm8'] as const)('%s predicts the shared hydrogen left after a lateral correction', function (model) {
  const ship = createFlightState(model);
  ship.s.propellant = 10;
  goToPoint(ship, vec(0.01, 0));
  const destination = createFlightForecast().updateWithEnd(ship, ship.version, 60 * 60);
  expect(destination.stopped).toBe(true);
  expect(routeBudget(ship, destination)?.remainingAtEnd).toBe(destination.end.s.propellant);
  const preview = createFlightForecast().updateWithEnd(ship, ship.version, 120, Infinity);
  expect(preview.end.tick).toBe(120);
  for (let tick = 0; tick < 120; tick++) stepFlightState(ship, SIM_DT);
  expect(ship.s).toEqual(preview.end.s);
  expect(ship.rcsTranslation).toBeGreaterThan(0);
  flyOrder(ship, 60);
  expect(length(sub(ship.s.pos, vec(0.01, 0)))).toBeLessThan(1e-6);
  expect(length(ship.s.vel)).toBeLessThan(1e-7);
  expect(ship.s.propellant).toBeLessThan(10);
  expect(ship.s.propellant).toBeGreaterThan(0);
});

test.each(['m7', 'm8'] as const)('%s STOP disengages COURSE and uses shared fuel to brake sideways', function (model) {
  const ship = createFlightState(model);
  ship.s.propellant = 10;
  ship.s.vel = vec(0.002, 0);
  toggleKeepCourse(ship);
  orderStop(ship);
  expect(ship.keepCourse).toBe(false);
  expect(ship.route).toBeNull();
  const preview = createFlightForecast().updateWithEnd(ship, ship.version, 60 * 60);
  expect(preview.stopped).toBe(true);
  expect(preview.end.s.pos.x).toBeGreaterThan(0);
  for (let tick = 0; tick < preview.end.tick; tick++) stepFlightState(ship, SIM_DT);
  expect(ship.s).toEqual(preview.end.s);
  expect(flightWorldView(ship).status).toBe('done');
  expect(length(ship.s.vel)).toBeLessThan(1e-7);
});

test('an empty shared tank leaves both translation and rotation unavailable', function () {
  const ship = createFlightState('m8');
  ship.s.propellant = 0;
  goToPoint(ship, vec(1, 0)); // The nose points north at launch.
  stepFlightState(ship, SIM_DT);
  expect(ship.flight.pilot.ticksLeft).toBe(Infinity);
  expect(flightWorldView(ship).status).toBe('noPropellant');
  expect(ship.s.vel).toEqual(vec(0, 0));
  expect(ship.s.angVel).toBe(0);
  expect(flightMaxAccel(ship)).toBe(0);
});

test('M8 ZEM captures the first waypoint on its return from a 183 m/s outbound drift', function () {
  const ship = createFlightState('m8', 'zem');
  ship.s.vel = fromAngle(deg(90 - 5), 0.183);
  ship.s.heading = deg(90 - 185);
  ship.s.propellant = 939.02; // Total hydrogen shown in the original two-gauge flight report.
  const first = fromAngle(deg(90 - 185), 64);
  const last = add(first, vec(353, 70));
  goToPoint(ship, first);
  addRoutePoint(ship, last);
  stepFlightState(ship, SIM_DT);
  const goal = ship.flight.pilot.goal!;
  const deadline = ship.tick + ship.flight.pilot.ticksLeft;
  let farthest = 0;
  let before = ship.s;
  while (ship.route!.index === 0 && ship.tick <= deadline) {
    before = ship.s;
    stepFlightState(ship, SIM_DT);
    farthest = Math.max(farthest, length(sub(first, before.pos)));
  }
  expect(farthest).toBeGreaterThan(64); // Already moving away when the order was issued.
  expect(ship.route!.index).toBe(1);
  expect(atGoal(ship.flight.view(before), goal, SIM_DT)).toBe(true);
  flyOrder(ship, 1200);
  expect(atGoal(ship.flight.view(ship.s), { pos: last }, SIM_DT)).toBe(true);
  expect(ship.s.propellant).toBeGreaterThan(0);
});

for (const model of ['m7', 'm8'] as const) {
  test.each(['zem', 'bangBang', 'reactive'] as const)(model + ' with %s completes a spinning diversion on the remaining 483.8 tonnes', function (pilot) {
    const ship = createFlightState(model, pilot);
    ship.s.propellant = 483.8;
    ship.s.vel = fromAngle(deg(90 - 236), 0.578);
    ship.s.heading = deg(90 - 167);
    ship.s.angVel = deg(3); // Angular speed is not displayed in the original report.
    goToPoint(ship, fromAngle(deg(90 - 263), 48));
    const last = vec(-800, -80);
    addRoutePoint(ship, last);
    const track = createFlightForecast().updateWithEnd(ship, ship.version, 600);
    expect(track.end.s.propellant).toBeLessThan(ship.s.propellant);
    if (pilot === 'zem') {
      // A scheduled axial turn can occupy this first ten-second preview.
      // It must advance the attitude, even when translation is still coasting.
      expect(track.end.s.heading).not.toBe(ship.s.heading);
    } else {
      expect(track.end.s.vel).not.toEqual(ship.s.vel);
    }
    expect(flightWorldView(track.end).status).toBe('active');
    // A reactive pilot can already be inside the first anchor's braking range.
    expect(flightTrackExtension(track)?.waypoints).toEqual(track.end.route!.points.slice(track.end.route!.index));
    for (let tick = 0; tick < track.end.tick; tick++) stepFlightState(ship, SIM_DT);
    expect(ship.s).toEqual(track.end.s);
    flyOrder(ship, 3600);
    expect(ship.route!.index).toBe(1);
    expect(atGoal(ship.flight.view(ship.s), { pos: last }, SIM_DT)).toBe(true);
    expect(ship.s.propellant).toBeGreaterThan(0);
  });
}

test.each(['m7', 'm8'] as const)('%s cancels an active slew on COAST without changing course', function (model) {
  const ship = createFlightState(model);
  goToPoint(ship, vec(10, 1));
  for (let i = 0; i < 120; i++) stepFlightState(ship, SIM_DT);
  expect(Math.abs(ship.s.angVel)).toBeGreaterThan(deg(0.1));
  const before = ship.s;
  orderCoast(ship);
  for (let i = 0; i < 600; i++) stepFlightState(ship, SIM_DT);
  expect(ship.s.angVel).toBe(0);
  expect(ship.s.vel).toEqual(before.vel);
  expect(ship.s.propellant).toBeLessThan(before.propellant);
});

test.each(['zem', 'bangBang', 'reactive'] as const)('M8 holds still after a short diagonal arrival with %s', function (pilot) {
  const ship = createFlightState('m8', pilot);
  const target = vec(0.005, 0.008);
  goToPoint(ship, target);
  const preview = createFlightForecast().updateWithEnd(ship, ship.version, 3600);
  expect(preview.stopped).toBe(true);
  for (let tick = 0; tick < preview.end.tick; tick++) stepFlightState(ship, SIM_DT);
  expect(ship.s).toEqual(preview.end.s);
  expect(flightWorldView(ship).status).toBe('done');
  expect(ship.s.angVel).toBe(0);
  const atRest = ship.s;
  for (let tick = 0; tick < 7200; tick++) stepFlightState(ship, SIM_DT);
  expect(ship.s.heading).toBe(atRest.heading);
  expect(ship.s.propellant).toBe(atRest.propellant);
  expect(length(sub(ship.s.pos, target))).toBeLessThan(1e-8);
});

for (const model of ['m7', 'm8'] as const) {
  // ZEM may select a coast/turn phase; its fresh-order and clone contract is
  // covered separately in vernier-zem-plans.test.ts. These pilots retain the
  // immediate mixed-thrust policy exercised here.
  test.each(['bangBang', 'reactive'] as const)(model + ' redirects thrust on the next tick during a turn with %s', function (pilot) {
    const ship = createFlightState(model, pilot);
    goToPoint(ship, vec(1, 1));
    for (let tick = 0; tick < 6; tick++) stepFlightState(ship, SIM_DT);
    expect(ship.s.vel.x).toBeGreaterThan(0);
    expect(Math.abs(ship.s.angVel)).toBeGreaterThan(0);

    const before = ship.s;
    goToPoint(ship, vec(-1, 1));
    stepFlightState(ship, SIM_DT);
    const impulse = sub(ship.s.vel, before.vel);
    expect(impulse.x).toBeLessThan(0);
    expect(impulse.y).toBeGreaterThan(0);
    expect(ship.thrust).toBeGreaterThan(0);
    expect(ship.rcsTranslation).toBeGreaterThan(0);
    expect(Math.abs(ship.rcsTorque)).toBeGreaterThan(0);
  });

  test.each(['zem', 'bangBang', 'reactive'] as const)(model + ' flies an oblique route with %s', function (pilot) {
    const ship = createFlightState(model, pilot);
    goToPoint(ship, vec(1, 1));
    addRoutePoint(ship, vec(2, 0.5));
    stepFlightState(ship, SIM_DT);
    expect(ship.flight.pilot.kind).toBe(pilot);
    if (pilot === 'zem') {
      expect(ship.thrust).toBe(0);
      expect(ship.rcsTranslation).toBe(0);
      expect(ship.s.vel).toEqual(vec(0, 0));
    } else {
      expect(ship.thrust).toBeGreaterThan(0);
      expect(ship.rcsTranslation).toBeGreaterThan(0);
    }
    expect(Math.abs(ship.rcsTorque)).toBeGreaterThan(0);
    flyOrder(ship, 500);
    expect(ship.route!.index).toBe(1);
    if (ship.flight.pilot instanceof VernierZemPilot) {
      // The final braking turn must fit the scheduled leg on the first approach.
      expect(ship.flight.pilot.retimes).toBe(0);
    }
    expect(length(sub(ship.s.pos, vec(2, 0.5)))).toBeLessThan(1e-5);
    expect(length(ship.s.vel)).toBeLessThan(1e-7);
  });
}
