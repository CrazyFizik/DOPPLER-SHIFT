import { KESTREL } from '../src/sim/blueprints';
import { expect, test } from 'vitest';
import {
  addRoutePoint, orderCoast, createFlightForecast, createFlightState, createDefaultFlight, goToPoint, flightDeltaV, flightMassTonnes,
  flightMaxAccel, routeBudget, flightWorldView, predictFlightTrack, setPilot, stepFlightState, orderStop,
  toggleKeepCourse, type FlightState,
} from '../src/sim/ship/flightState';
import { SIM_DT } from '../src/sim/clock';
import { routeGoal, createRoute } from '../src/sim/flight/route';
import { length, sub, vec } from '../src/sim/vec';

const hulls = ['m1', 'm2', 'm3', 'm4', 'm5', 'm6'] as const;
const done = (ship: FlightState): boolean => flightWorldView(ship).status === 'done';
function flyUntilDone(ship: FlightState, limit = 400_000): void {
  for (let i = 0; i < limit && !done(ship); i++) stepFlightState(ship, SIM_DT);
  expect(done(ship)).toBe(true);
}

test.each(['m1', 'm2'] as const)('the plot shows the last powered direction on %s, including while coasting', function (model) {
  const ship = createFlightState(model);
  goToPoint(ship, vec(-10, 10));
  stepFlightState(ship, SIM_DT);
  expect(ship.thrust).toBeGreaterThan(0);
  expect(ship.s.heading).toBeCloseTo(3 * Math.PI / 4, 14);
  orderCoast(ship);
  stepFlightState(ship, SIM_DT);
  expect(ship.s.heading).toBeCloseTo(3 * Math.PI / 4, 14);
  expect(ship.angVel).toBe(0);
});

test('pass velocity: along a straight line at √(A·d), zero on a full reversal, stop at the last point', () => {
  const A = 0.01;
  const line = routeGoal(createRoute(vec(0, 0), [vec(100, 0), vec(250, 0)]), A);
  expect(line.arrive!.x).toBeCloseTo(Math.sqrt(A * 100), 12);
  const reversal = routeGoal(createRoute(vec(0, 0), [vec(100, 0), vec(0, 0)]), A);
  expect(length(reversal.arrive!)).toBeCloseTo(0, 12);
  expect(length(routeGoal(createRoute(vec(0, 0), [vec(100, 0)]), A).arrive!)).toBe(0);
});

test('M8 latches the reactive corner speed as hydrogen burns and replaces it on a changed order', () => {
  const ship = createFlightState('m8', 'reactive');
  goToPoint(ship, vec(-86, -88));
  addRoutePoint(ship, vec(151, -74));
  stepFlightState(ship, SIM_DT);
  const corner = ship.flight.pilot.goal!;
  for (let tick = 0; tick < 6000; tick++) stepFlightState(ship, SIM_DT);
  expect(ship.s.propellant).toBeLessThan(KESTREL.propellantCapacity);
  expect(ship.route!.index).toBe(0);
  expect(ship.flight.pilot.goal!.arrive).toEqual(corner.arrive);
  setPilot(ship, 'zem');
  stepFlightState(ship, SIM_DT);
  expect(length(ship.flight.pilot.goal!.arrive!)).toBeGreaterThan(length(corner.arrive!));
  goToPoint(ship, vec(4, 7));
  stepFlightState(ship, SIM_DT);
  expect(ship.flight.pilot.goal!.arrive).toEqual(vec(0, 0));
  toggleKeepCourse(ship);
  stepFlightState(ship, SIM_DT);
  expect(length(ship.flight.pilot.goal!.arrive!)).toBeGreaterThan(0);
});

test.each(['m2', 'm4', 'm6', 'm8'] as const)('%s can request a stop at B after acquiring COURSE before B', model => {
  const ship = createFlightState(model, 'reactive');
  const b = vec(10, 0);
  goToPoint(ship, b);
  toggleKeepCourse(ship);
  for (let n = 0; n < 30000 && !ship.route!.finished; n++) stepFlightState(ship, SIM_DT);
  expect(ship.route!.finished).toBe(true);
  expect(ship.s.pos.x).toBeLessThan(b.x);
  toggleKeepCourse(ship);
  expect(done(ship)).toBe(false);
  const preview = createFlightForecast(60).updateWithEnd(ship, ship.version, 90000, Infinity);
  expect(preview.stopped).toBe(true);
  for (let n = ship.tick; n < preview.end.tick; n++) stepFlightState(ship, SIM_DT);
  expect(ship.s).toEqual(preview.end.s);
  expect(done(ship)).toBe(true);
  expect(length(sub(ship.s.pos, b))).toBeLessThan(1e-5);
  expect(length(ship.s.vel)).toBeLessThan(1e-8);
});

test.each([false, true])('appending a reversal after COURSE acquisition respects physical passage (passed=%s)', passed => {
  const ship = createFlightState('m2', 'reactive');
  const marker = vec(100, 0);
  ship.s.vel = vec(0.32, 0);
  goToPoint(ship, marker);
  toggleKeepCourse(ship);
  for (let n = 0; n < 60000 && !ship.route!.finished; n++) stepFlightState(ship, SIM_DT);
  expect(ship.route!.finished).toBe(true);
  expect(ship.s.pos.x).toBeLessThan(marker.x);
  if (passed) {
    for (let n = 0; n < 60000 && ship.s.pos.x < marker.x + 1; n++) stepFlightState(ship, SIM_DT);
    expect(ship.s.pos.x).toBeGreaterThan(marker.x);
  }
  addRoutePoint(ship, vec(-100, 0));
  expect(ship.route!.index).toBe(passed ? 1 : 0);
  if (!passed) {
    for (let n = 0; n < 100000 && ship.route!.index === 0; n++) stepFlightState(ship, SIM_DT);
    expect(ship.route!.index).toBe(1);
    expect(length(sub(ship.s.pos, marker))).toBeLessThan(1e-4);
    // The first tick of the next leg can already accelerate from the stop.
    expect(length(ship.s.vel)).toBeLessThanOrEqual(flightMaxAccel(ship) * SIM_DT * 1.01);
  }
});

test.each(hulls)('%s: the predicted track is the flight itself, tick for tick, along a route', (model) => {
  const ship = createFlightState(model);
  goToPoint(ship, vec(60, 40));
  addRoutePoint(ship, vec(120, -30));
  addRoutePoint(ship, vec(20, -80));
  const track = predictFlightTrack(ship, 4000 * 60);
  for (let i = 1; i < track.length; i++) {
    stepFlightState(ship, SIM_DT);
    if (ship.tick !== track[i].tick || !Object.is(ship.s.pos.x, track[i].pos.x) || !Object.is(ship.s.pos.y, track[i].pos.y)) {
      expect({ tick: ship.tick, pos: ship.s.pos }, `first track mismatch at step ${i}`).toEqual(track[i]);
    }
  }
  expect(done(ship)).toBe(true);
  expect(length(sub(ship.s.pos, vec(20, -80)))).toBeLessThan(1e-3);
  expect(length(ship.s.vel)).toBeLessThan(1e-4);
});

test.each(hulls)('%s: every route point is passed with its pass velocity, in order', (model) => {
  const ship = createFlightState(model);
  const points = [vec(80, 0), vec(80, 90), vec(-20, 60)];
  goToPoint(ship, points[0]);
  for (const p of points.slice(1)) addRoutePoint(ship, p);
  const passed: number[] = [];
  for (let i = 0; i < 400_000 && !done(ship); i++) {
    const index = ship.route!.index;
    const goal = ship.flight.pilot.goal;
    stepFlightState(ship, SIM_DT);
    if (ship.route!.index !== index) {
      passed.push(index);
      // The ship met the goal the pilot was flying: the point, with its pass velocity.
      expect(length(sub(goal!.pos, points[index]))).toBe(0);
    }
  }
  expect(passed).toEqual([0, 1]);
  expect(done(ship)).toBe(true);
});

test.each(hulls)('%s: STOP brakes along the track to rest; COAST drops the route and the drive', (model) => {
  const ship = createFlightState(model);
  ship.s = { ...ship.s, vel: vec(0.5, 0.2), heading: Math.atan2(0.2, 0.5) };
  toggleKeepCourse(ship);
  orderStop(ship);
  expect(ship.keepCourse).toBe(false);
  expect(ship.orderKind).toBe('stop');
  flyUntilDone(ship);
  expect(length(ship.s.vel)).toBeLessThan(1e-4);
  // It stopped ahead, on the line it was flying along.
  expect(ship.s.pos.x).toBeGreaterThan(0);
  expect(Math.abs(ship.s.pos.x * 0.2 - ship.s.pos.y * 0.5)).toBeLessThan(1e-3);
  ship.s = { ...ship.s, vel: vec(0.1, 0) };
  orderCoast(ship);
  stepFlightState(ship, SIM_DT);
  expect(ship.thrust).toBe(0);
  expect(ship.s.vel).toEqual(vec(0.1, 0));
});

test.each(hulls)('%s: COURSE passes the last point and keeps that course with the drive off', (model) => {
  const ship = createFlightState(model);
  toggleKeepCourse(ship);
  goToPoint(ship, vec(30, 0));
  for (let i = 0; i < 400_000 && !ship.route!.finished; i++) stepFlightState(ship, SIM_DT);
  expect(ship.route!.finished).toBe(true);
  const v = ship.s.vel;
  expect(v.x).toBeGreaterThan(0);
  stepFlightState(ship, SIM_DT);
  expect(ship.thrust).toBe(0);
  expect(ship.s.vel).toEqual(v);
});

test.each(['m1', 'm2', 'm3', 'm4'] as const)('%s lands on the brake marker when the tank exactly pays for STOP', function (model) {
  for (const kind of ['zem', 'bangBang', 'reactive'] as const) {
    const ship = createFlightState(model, kind);
    ship.s.propellant = 1;
    let speed = flightDeltaV(ship);
    if (model === 'm2' || model === 'm4') {
      const count = Math.ceil(speed / (flightMaxAccel(ship) * SIM_DT));
      // Independent equal-impulse SIE budget: dry/wet = (1 - dv/(N Ve))^N.
      speed = -count * 35 * Math.expm1(Math.log(515 / 516) / count);
    }
    ship.s.vel = vec(speed, 0);
    ship.s.heading = 0;
    orderStop(ship);
    const marker = ship.route!.points[0];
    const prediction = createFlightForecast().updateWithEnd(ship, ship.version, 3000);
    expect(prediction.stopped).toBe(true);
    let physicalFinishTick = prediction.end.tick;
    if (prediction.end.flight.pilot.arrived) {
      // The pilot observes arrival on the tick after the final physical impulse.
      physicalFinishTick--;
    } else {
      // A dry ship at exact rest ends the forecast on the final impulse itself.
      expect(prediction.end.s.propellant).toBe(0);
      expect(prediction.end.s.vel).toEqual(vec(0, 0));
    }
    for (let i = 0; i < 3000 && !ship.flight.pilot.arrived; i++) {
      stepFlightState(ship, SIM_DT);
      if (ship.thrust > 0 && ship.flight.pilot.ticksLeft > 0) {
        const estimate = ship.flight.estimate(ship.s, { pos: marker }, SIM_DT);
        expect(estimate.ticks).toBe(physicalFinishTick - ship.tick);
        expect(estimate.deltaV).toBeCloseTo(length(ship.s.vel), 10);
      }
    }
    expect(done(ship)).toBe(true);
    expect(length(sub(ship.s.pos, marker))).toBeLessThan(1e-8);
    expect(length(ship.s.vel)).toBeLessThan(1e-12);
    expect(ship.s.propellant).toBeCloseTo(0, 12);
    expect(ship.s).toEqual(prediction.end.s);
    const beforeCoast = ship.s.pos;
    for (let i = 0; i < 600; i++) stepFlightState(ship, SIM_DT);
    expect(length(sub(ship.s.pos, beforeCoast))).toBeLessThan(1e-10);
    expect(done(ship)).toBe(true);
  }
});

test.each(['m2', 'm4', 'm6'] as const)('%s STOP holds equal SIE impulses as mass and required throttle fall', function (model) {
  const ship = createFlightState(model);
  ship.s.vel = vec(1, 0);
  ship.s.heading = Math.PI;
  orderStop(ship);
  // Velocity-first drift under N equal impulses: d = v*h*(N-1)/2.
  const burnTicks = Math.ceil((KESTREL.dryMass + KESTREL.propellantCapacity) / (3.5 * SIM_DT));
  const distance = SIM_DT * (burnTicks - 1) / 2;
  const fraction = -Math.expm1(burnTicks * Math.log1p(-1 / (35 * burnTicks)));
  expect(ship.route!.points[0].x).toBeCloseTo(distance, 8);
  stepFlightState(ship, SIM_DT);
  const initialAcceleration = ship.accel;
  const initialThrottle = ship.thrust;
  const halfway = Math.floor(burnTicks / 2);
  for (let i = 1; i < halfway; i++) {
    stepFlightState(ship, SIM_DT);
  }
  expect(ship.accel).toBeCloseTo(initialAcceleration, 12);
  expect(ship.thrust).toBeLessThan(initialThrottle);
  for (let i = halfway; i <= burnTicks; i++) {
    stepFlightState(ship, SIM_DT);
  }
  expect(done(ship)).toBe(true);
  expect(ship.s.pos.x).toBeCloseTo(distance, 6);
  expect(length(ship.s.vel)).toBeLessThan(1e-9);
  expect(ship.s.propellant).toBeCloseTo(KESTREL.propellantCapacity - (KESTREL.dryMass + KESTREL.propellantCapacity) * fraction, 7);
});

test('switching the pilot mid-flight re-plans from where the ship is and still arrives', () => {
  const ship = createFlightState('m1');
  goToPoint(ship, vec(50, 20));
  for (let i = 0; i < 3000; i++) stepFlightState(ship, SIM_DT);
  const version = ship.version;
  setPilot(ship, 'bangBang');
  expect(ship.version).toBe(version + 1);
  expect(ship.flight.pilot.kind).toBe('bangBang');
  flyUntilDone(ship);
  expect(length(sub(ship.s.pos, vec(50, 20)))).toBeLessThan(1e-3);
});

test.each(['m2', 'm6'] as const)('a dry %s coasts on a failed order and has no future path when at rest', function (model) {
  const ship = createFlightState(model);
  ship.s.propellant = 0;
  goToPoint(ship, vec(1, 0));
  expect(flightMaxAccel(ship)).toBe(0);
  expect(predictFlightTrack(ship, 60)).toEqual([{ tick: 0, pos: vec(0, 0) }]);
  expect(flightWorldView(ship).status).toBe('noPropellant');
  ship.s.vel = vec(0, 0.01);
  const moving = createFlightForecast().update(ship, ship.version, 60);
  for (let i = 0; i < 60; i++) stepFlightState(ship, SIM_DT);
  expect(moving.at(-1)).toEqual({ tick: ship.tick, pos: ship.s.pos });
});

test.each(['m4', 'm6'] as const)('the %s route budget prices each leg and flags the first unfunded one', function (model) {
  const ship = createFlightState(model);
  goToPoint(ship, vec(100, 0));
  addRoutePoint(ship, vec(100, 100));
  const budget = routeBudget(ship)!;
  expect(budget.current).toBe('feasible');
  expect(budget.firstIssue).toBeNull();
  expect(budget.remainingAtEnd!).toBeLessThan(ship.s.propellant);
  flyUntilDone(ship);
  // An estimate: within 10 % of the propellant actually spent.
  const spent = KESTREL.propellantCapacity - ship.s.propellant, estimated = KESTREL.propellantCapacity - budget.remainingAtEnd!;
  expect(Math.abs(spent - estimated) / spent).toBeLessThan(0.1);

  const poor = createFlightState(model);
  poor.s.propellant = 5;
  goToPoint(poor, vec(0.5, 0));
  addRoutePoint(poor, vec(5000, 0));
  addRoutePoint(poor, vec(0, 0));
  expect(routeBudget(poor)!.firstIssue?.index).toBeGreaterThan(0);
  orderCoast(poor);
  expect(routeBudget(poor)).toBeNull();
});

test('the game starts with the M8 Kestrel under its Tier II bang-bang autopilot', function () {
  const world = createDefaultFlight();
  expect(world.model).toBe('m8');
  expect(world.flight.pilot.kind).toBe('bangBang');
  expect(flightDeltaV(world)).toBeCloseTo(35 * Math.log((KESTREL.dryMass + KESTREL.propellantCapacity) / 515), 12);
  goToPoint(world, vec(100, 0));
  stepFlightState(world, SIM_DT);
  expect(world.thrust).toBe(0);
  expect(Math.abs(world.angVel)).toBeGreaterThan(0);
  expect(Math.abs(world.angVel)).toBeLessThanOrEqual(Math.PI / 180 * SIM_DT);
  for (let tick = 0; tick < 3000; tick++) {
    stepFlightState(world, SIM_DT);
  }
  expect(flightMassTonnes(world)).toBeLessThan((KESTREL.dryMass + KESTREL.propellantCapacity));
});

test('variable-mass telemetry follows the Kestrel mass budget as propellant burns', () => {
  const ship = createFlightState('m4');
  const reference = createFlightState('m3');
  expect(flightMassTonnes(ship)).toBe((KESTREL.dryMass + KESTREL.propellantCapacity));
  expect(flightDeltaV(ship)).toBeCloseTo(35 * Math.log((KESTREL.dryMass + KESTREL.propellantCapacity) / 515), 12);
  expect(flightDeltaV(reference)).toBeCloseTo(35 * KESTREL.propellantCapacity / (KESTREL.dryMass + KESTREL.propellantCapacity), 12);
  goToPoint(ship, vec(100, 0));
  for (let i = 0; i < 3000; i++) stepFlightState(ship, SIM_DT);
  expect(flightMassTonnes(ship)).toBe(515 + ship.s.propellant);
  expect(flightMaxAccel(ship)).toBeGreaterThan(flightMaxAccel(reference));
});
