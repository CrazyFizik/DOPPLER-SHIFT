// Short production/control regressions extracted unchanged from the nightly flight matrices.
// Production M8/Euler/1 s arrival and forecast checks also remain in starting-fleet-flight and blueprint-flight.
import { expect, test } from 'vitest';
import { KESTREL, SHIPS } from '../src/sim/blueprints';
import { SIM_DT } from '../src/sim/clock';
import { createRoute, routeGoal } from '../src/sim/flight/route';
import { atGoal, copyGoal, FLOAT32_EPSILON, sameGoal, tolerances } from '../src/sim/flight/flightPilot';
import { eFlightModelId, ePilotKind } from '../src/sim/flight/enums';
import { PILOT_KINDS } from '../src/sim/flight/installed';
import {
  addRoutePoint, createDefaultFlight, createFlightForecast, createFlightState, flightDeltaV, flightMassTonnes,
  flightMaxAccel, flightWorldView, goToPoint, orderCoast, orderStop, routeBudget, setFlightStep, setPilot, stepFlightState,
  toggleKeepCourse, type FlightState,
} from '../src/sim/ship/flightState';
import { deg, fromAngle, length, sub, vec } from '../src/sim/vec';

const dt = SIM_DT;

test.each([eFlightModelId.M7, eFlightModelId.M8])(
    '%s Reactive holds the braking bearing after correcting a small pointing error', model =>
{
    const ship = createFlightState(model, ePilotKind.Reactive, undefined, SHIPS.burevestnik);
    setFlightStep(ship, 1);
    const speed = 3.5;
    const skew = deg(0.5);
    ship.s.heading = Math.PI - skew;
    ship.s.vel = vec(speed, 0);
    // Near the half-authority stopping curve, a trim can momentarily point
    // forward even though the following main-engine burn is still retrograde.
    const distance = speed ** 2 / ship.flight.view(ship.s).accel + 0.75 * speed * ship.dt;
    const point = vec(distance, 0);
    goToPoint(ship, point);
    let rotation = 0;
    for (let tick = 0; tick < 2_000 && !ship.flight.pilot.arrived; tick++)
    {
        stepFlightState(ship);
        rotation += Math.abs(ship.s.angVel) * ship.dt;
    }
    expect(ship.flight.pilot.arrived).toBe(true);
    expect(atGoal(ship.flight.view(ship.s), { pos: point }, ship.dt)).toBe(true);
    expect(rotation).toBeCloseTo(skew, 9);
    expect(ship.s.angVel).toBe(0);
});

test.each([eFlightModelId.M5, eFlightModelId.M6, eFlightModelId.M7, eFlightModelId.M8])(
    '%s ZEM can track the last change of force bearing on its first promised VIA approach', model =>
{
    const ship = createFlightState(model, ePilotKind.Zem, undefined, SHIPS.sentinel);
    setFlightStep(ship, 1);
    const flight = ship.flight;
    let state = ship.s;
    state.heading = deg(161);
    // The continuous peak in angular acceleration is beyond the final burn.
    // The last pair of discrete turns is still inside it and must fit the hull.
    const goal = { pos: vec(250, 0), arrive: fromAngle(deg(-1)), via: true };
    const eta = flight.estimate(state, goal, ship.dt).ticks;
    expect(eta).toBeGreaterThan(0);
    expect(eta).toBeLessThan(3_000);
    for (let tick = 0; tick < eta; tick++) state = flight.step(state, goal, ship.dt).state;
    expect(atGoal(flight.view(state), goal, ship.dt)).toBe(true);
});


function flyOrder(ship: FlightState, limitSeconds: number): void {
  for (let tick = 0; tick < limitSeconds / SIM_DT; tick++) {
    stepFlightState(ship, SIM_DT);
    const route = ship.route;
    if (route?.finished) return;
    if (route && route.index === route.points.length - 1 && ship.flight.pilot.arrived) return;
  }
  throw new Error(`${ship.model} failed to arrive within ${limitSeconds}s: ${JSON.stringify(ship.s)}`);
}

test('pass velocity: along a straight line at √(A·d), zero on a full reversal, stop at the last point', () => {
  const A = 0.01;
  const line = routeGoal(createRoute(vec(0, 0), [vec(100, 0), vec(250, 0)]), A);
  expect(line.arrive!.x).toBeCloseTo(Math.sqrt(A * 100), 12);
  const reversal = routeGoal(createRoute(vec(0, 0), [vec(100, 0), vec(0, 0)]), A);
  expect(length(reversal.arrive!)).toBeCloseTo(0, 12);
  expect(length(routeGoal(createRoute(vec(0, 0), [vec(100, 0)]), A).arrive!)).toBe(0);
});

test('M8 latches the reactive corner speed as propellant burns and replaces it on a changed order', () => {
  const ship = createFlightState(eFlightModelId.M8, ePilotKind.Reactive);
  goToPoint(ship, vec(-86, -88));
  addRoutePoint(ship, vec(151, -74));
  stepFlightState(ship, SIM_DT);
  const corner = ship.flight.pilot.goal!;
  for (let tick = 0; tick < 6000; tick++) stepFlightState(ship, SIM_DT);
  expect(ship.s.propellant).toBeLessThan(KESTREL.propellantCapacity);
  expect(ship.route!.index).toBe(0);
  expect(ship.flight.pilot.goal!.arrive).toEqual(corner.arrive);
  setPilot(ship, ePilotKind.Zem);
  stepFlightState(ship, SIM_DT);
  expect(length(ship.flight.pilot.goal!.arrive!)).toBeGreaterThan(length(corner.arrive!));
  goToPoint(ship, vec(4, 7));
  stepFlightState(ship, SIM_DT);
  expect(ship.flight.pilot.goal!.arrive).toEqual(vec(0, 0));
  toggleKeepCourse(ship);
  stepFlightState(ship, SIM_DT);
  expect(length(ship.flight.pilot.goal!.arrive!)).toBeGreaterThan(0);
});

test('the game starts with the M8 Kestrel under its Tier II bang-bang autopilot', function () {
  const world = createDefaultFlight();
  expect(world.model).toBe(eFlightModelId.M8);
  expect(world.flight.pilot.kind).toBe('bangBang');
  expect(flightDeltaV(world)).toBeCloseTo(KESTREL.exhaustVelocity * Math.log((KESTREL.dryMass + KESTREL.propellantCapacity) / KESTREL.dryMass), 12);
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

test('goal identity includes the waypoint completion mode', () => {
  const endpoint = { pos: vec(1, 0), arrive: vec(0.1, 0) };
  const via = { ...endpoint, via: true };
  expect(sameGoal(copyGoal(via), endpoint, 0)).toBe(false);
  expect(sameGoal(endpoint, via, 0)).toBe(false);
  expect(sameGoal(copyGoal(via), via, 0)).toBe(true);
  expect(sameGoal(endpoint, { ...endpoint, via: false }, 0)).toBe(true);
});

test.each(Object.values(eFlightModelId))('%s holds a fixed destination after reporting arrival', model =>
{
  for (const pilot of PILOT_KINDS)
  {
    const ship = createFlightState(model, pilot);
    setFlightStep(ship, 1);
    const goal = { pos: vec(0, 0) };
    // A moving ship can be inside both point tolerances for a few ticks.
    const tolerance = tolerances(ship.flight.view(ship.s), goal, ship.dt);
    ship.s.vel = vec(tolerance.vel / 2, 0);
    ship.s.heading = Math.PI;
    goToPoint(ship, goal.pos);
    for (let i = 0; i < 200 && !ship.flight.pilot.arrived; i++) stepFlightState(ship);
    expect(ship.flight.pilot.arrived, pilot).toBe(true);
    expect(ship.s.vel, pilot).toEqual(vec(0, 0));
    const position = ship.s.pos;
    for (let i = 0; i < 200; i++) stepFlightState(ship);
    expect(ship.s.pos, pilot).toEqual(position);
    expect(ship.flight.pilot.arrived, pilot).toBe(true);
  }
});

test('tolerances are two float32 roundings of the largest magnitude in play', () => {
  const step = Math.SQRT2 * FLOAT32_EPSILON;
  const A = 3.5 / 1545;
  // Far out the coordinates dominate.
  const far = tolerances({ pos: vec(2e7, -3e7), vel: vec(0.1, 0), accel: A }, { pos: vec(2e7, -3e7) }, dt);
  expect(far.pos).toBe(step * 3e7);
  expect(far.vel).toBe(step * 0.1);
  // At rest on the origin, one tick of full thrust sets the scale: A·dt for velocity, A·dt² for position.
  const origin = tolerances({ pos: vec(0, 0), vel: vec(0, 0), accel: A }, { pos: vec(0, 0) }, dt);
  expect(origin.vel / (step * A * dt)).toBeCloseTo(1, 14);
  expect(origin.pos / (step * A * dt * dt)).toBeCloseTo(1, 14);
});

test.each([ePilotKind.Zem, ePilotKind.BangBang, ePilotKind.Reactive] as const)('%s keeps the last powered arrival tolerance after cutoff', (kind) => {
  const ship = createFlightState(eFlightModelId.M8, kind);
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

test.each([eFlightModelId.M7, eFlightModelId.M8] as const)('%s launches with one fully usable propellant load inside the rated wet mass', function (model) {
  const ship = createFlightState(model);
  expect(ship.s.propellant).toBe(KESTREL.propellantCapacity);
  expect(flightMassTonnes(ship)).toBe((KESTREL.dryMass + KESTREL.propellantCapacity));
  expect(flightMaxAccel(ship)).toBeCloseTo((KESTREL.maxThrust + KESTREL.rcsThrust / 2) / ((KESTREL.dryMass + KESTREL.propellantCapacity) * 1000), 12);
  let mainOnlyDeltaV = KESTREL.exhaustVelocity * KESTREL.propellantCapacity / (KESTREL.dryMass + KESTREL.propellantCapacity);
  if (model === eFlightModelId.M8) mainOnlyDeltaV = KESTREL.exhaustVelocity * Math.log((KESTREL.dryMass + KESTREL.propellantCapacity) / KESTREL.dryMass);
  expect(flightDeltaV(ship)).toBeCloseTo(mainOnlyDeltaV, 10);
});

test.each([eFlightModelId.M7, eFlightModelId.M8] as const)('%s predicts the shared propellant left after a lateral correction', function (model) {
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

test.each([eFlightModelId.M7, eFlightModelId.M8] as const)('%s STOP disengages COURSE and uses shared fuel to brake sideways', function (model) {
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
  const ship = createFlightState(eFlightModelId.M8);
  ship.s.propellant = 0;
  goToPoint(ship, vec(1, 0)); // The nose points north at launch.
  stepFlightState(ship, SIM_DT);
  expect(ship.flight.pilot.ticksLeft).toBe(Infinity);
  expect(flightWorldView(ship).status).toBe('noPropellant');
  expect(ship.s.vel).toEqual(vec(0, 0));
  expect(ship.s.angVel).toBe(0);
  expect(flightMaxAccel(ship)).toBe(0);
});

test.each([eFlightModelId.M7, eFlightModelId.M8] as const)('%s cancels an active slew on COAST without changing course', function (model) {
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

test.each([ePilotKind.Zem, ePilotKind.BangBang, ePilotKind.Reactive] as const)('M8 holds still after a short diagonal arrival with %s', function (pilot) {
  const ship = createFlightState(eFlightModelId.M8, pilot);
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
