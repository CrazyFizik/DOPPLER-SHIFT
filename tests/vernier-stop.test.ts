import { expect, test } from 'vitest';
import {
  createFlightState, flightDeltaV, routeBudget, flightWorldView, stepFlightState, orderStop,
  setAccelLimit, toggleKeepCourse, type FlightState,
} from '../src/sim/ship/flightState';
import { SIM_DT } from '../src/sim/clock';
import { VernierFlight } from '../src/sim/flight/installedVernier';
import { tolerances } from '../src/sim/flight/flightPilot';
import { deg, fromAngle, length, vec } from '../src/sim/vec';
import { eFlightModelId, eOrderStatus } from '../src/sim/flight/enums';

function brakeToRest(ship: FlightState): void {
  for (let tick = 0; tick < 60 / SIM_DT; tick++) {
    const speed = length(ship.s.vel);
    stepFlightState(ship, SIM_DT);
    expect(length(ship.s.vel)).toBeLessThanOrEqual(speed + Number.EPSILON);
    if (flightWorldView(ship).status === eOrderStatus.Done) return;
  }
  throw new Error('STOP still active after 60 seconds');
}

test.each([eFlightModelId.M7, eFlightModelId.M8] as const)('%s judges the last braking impulse at the rated translation-channel limit', function (model) {
  const ship = createFlightState(model);
  setAccelLimit(ship, Infinity); // Allocation at the full rated thrust; the ceiling has its own tests.
  const flight = ship.flight;
  if (!(flight instanceof VernierFlight)) throw new Error('Expected a vernier ship');
  ship.s.propellant = 0;
  const { thrust, rcsThrust } = flight.propulsion.ratings;
  // Main drive and the translation half of the RCS, each at its own rated acceleration.
  const mass = flight.propulsion.massOf(0);
  const accel = thrust / (1000 * mass) + rcsThrust / 2 / (1000 * mass);
  const threshold = tolerances({ ...ship.s, accel }, { pos: ship.s.pos }, SIM_DT).vel;
  ship.s.vel = vec(threshold, 0);
  expect(flight.stopped(ship.s, SIM_DT)).toBe(true);
  ship.s.vel = vec(threshold * (1 + Number.EPSILON), 0);
  expect(flight.stopped(ship.s, SIM_DT)).toBe(false);
});

test.each([eFlightModelId.M7, eFlightModelId.M8])('%s uses an available last impulse before declaring STOP complete', model =>
{
  const ship = createFlightState(model);
  const tolerance = tolerances(ship.flight.view(ship.s), { pos: ship.s.pos }, SIM_DT);
  ship.s.heading = Math.PI;
  ship.s.vel = vec(tolerance.vel / 2, 0);
  orderStop(ship);
  expect(flightWorldView(ship).status).not.toBe(eOrderStatus.Done);
  stepFlightState(ship, SIM_DT);
  expect(ship.s.vel).toEqual(vec(0, 0));
  expect(flightWorldView(ship).status).toBe(eOrderStatus.Done);
});

test.each([eFlightModelId.M7, eFlightModelId.M8] as const)('%s brakes with both engines on the first tick from one hydrogen supply', function (model) {
  const ship = createFlightState(model);
  setAccelLimit(ship, Infinity); // Allocation at the full rated thrust; the ceiling has its own tests.
  ship.s.propellant = 1;
  ship.s.heading = Math.PI;
  // Half the main-only budget permits forward RCS boost at a lower effective exhaust speed.
  const speed = 0.5 * flightDeltaV(ship);
  ship.s.vel = vec(speed, 0);
  toggleKeepCourse(ship);
  orderStop(ship);
  expect(ship.keepCourse).toBe(false);
  expect(ship.route).toBeNull();
  stepFlightState(ship, SIM_DT);
  expect(ship.thrust).toBeGreaterThan(0);
  expect(ship.rcsTranslation).toBeGreaterThan(0);
  expect(ship.s.propellant).toBeLessThan(1);
  expect(ship.s.vel.x).toBeLessThan(speed);
  brakeToRest(ship);
  expect(length(ship.s.vel)).toBeLessThan(1e-9);
});

test.each([eFlightModelId.M7, eFlightModelId.M8] as const)('%s starts braking sideways while turning retrograde', function (model) {
  const ship = createFlightState(model);
  ship.s.heading = Math.PI / 2;
  ship.s.vel = vec(0.004, 0);
  orderStop(ship);
  stepFlightState(ship, SIM_DT);
  expect(ship.s.vel.x).toBeLessThan(0.004);
  expect(ship.s.vel.y).toBeCloseTo(0, 12);
  expect(ship.rcsTranslation).toBeGreaterThan(0);
  expect(Math.abs(ship.rcsTorque)).toBeGreaterThan(0);
  expect(ship.saturation).toBeGreaterThan(0);
  brakeToRest(ship);
  expect(length(ship.s.vel)).toBeLessThan(1e-9);
  expect(ship.s.angVel).toBe(0);
});

test.each([eFlightModelId.M7, eFlightModelId.M8] as const)('%s reports no saturation for a full aligned STOP with plenty of hydrogen', (model) => {
  const ship = createFlightState(model);
  ship.s.heading = deg(8);
  ship.s.vel = fromAngle(ship.s.heading, -1);
  orderStop(ship);
  stepFlightState(ship, SIM_DT);
  expect(ship.thrust).toBeCloseTo(1, 5);
  expect(ship.rcsTranslation).toBeCloseTo(0.5, 5);
  expect(ship.saturation).toBe(0);
});

test.each([eFlightModelId.M7, eFlightModelId.M8] as const)('%s warns on a shared-fuel shortfall and coasts after cutoff', function (model) {
  const ship = createFlightState(model);
  setAccelLimit(ship, Infinity); // Allocation at the full rated thrust; the ceiling has its own tests.
  if (!(ship.flight instanceof VernierFlight)) throw new Error('Expected a vernier ship');
  const drive = ship.flight.propulsion;
  ship.s.heading = Math.PI;
  // At most 5 m/s of ideal main-drive impulse against 1 km/s of outbound speed.
  // For M8, ln(1 + fuel/dryMass) is below fuel/dryMass; M7's bound is exact.
  ship.s.propellant = 0.005 * drive.massOf(0) / drive.exhaustVelocity;
  const flow = drive.ratings.thrust / (1000 * drive.exhaustVelocity);
  const burnTicks = Math.ceil(ship.s.propellant / (flow * SIM_DT));
  ship.s.vel = vec(1, 0);
  orderStop(ship);
  expect(routeBudget(ship)?.current).toBe('insufficientDeltaV');
  for (let tick = 0; tick <= burnTicks && ship.s.propellant > 0; tick++) stepFlightState(ship, SIM_DT);
  stepFlightState(ship, SIM_DT); // Observe a complete coast tick after the last partial burn.
  expect(ship.s.propellant).toBe(0);
  expect(ship.thrust).toBe(0);
  expect(ship.rcsTranslation).toBe(0);
  expect(ship.rcsTorque).toBe(0);
  expect(ship.s.vel.x).toBeGreaterThan(0.99);
  const velocity = { ...ship.s.vel };
  stepFlightState(ship, SIM_DT);
  expect(ship.s.vel).toEqual(velocity);
  expect(flightWorldView(ship).status).toBe('noPropellant');
});

test.each([eFlightModelId.M7, eFlightModelId.M8] as const)('%s spends the discrete efficient-main budget for an oblique aligned STOP', function (model) {
  const ship = createFlightState(model);
  setAccelLimit(ship, Infinity); // Allocation at the full rated thrust; the ceiling has its own tests.
  const course = 2.01;
  ship.s.heading = course - Math.PI;
  ship.s.propellant = 1;
  const flight = ship.flight;
  if (!(flight instanceof VernierFlight)) throw new Error('Expected a vernier ship');
  const drive = flight.propulsion;
  const flow = drive.ratings.thrust / (1000 * drive.exhaustVelocity);
  // Independent left-Riemann sum for full-thrust Euler, including the last
  // fractional burn. The continuous rocket equation is only an upper bound.
  let fuel = ship.s.propellant;
  let speed = 0;
  while (fuel > 0) {
    const used = Math.min(fuel, flow * SIM_DT);
    speed += drive.exhaustVelocity * used / drive.massOf(fuel);
    fuel -= used;
  }
  ship.s.vel = vec(speed * Math.cos(course), speed * Math.sin(course));
  orderStop(ship);
  brakeToRest(ship);
  expect(length(ship.s.vel)).toBeLessThan(1e-9);
  expect(ship.s.propellant).toBeLessThan(1e-10);
});
