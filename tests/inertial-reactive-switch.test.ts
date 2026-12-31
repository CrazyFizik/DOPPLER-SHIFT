import { expect, test } from 'vitest';
import { createFlight, InertialFlight } from '../src/sim/flight/installed';
import { KESTREL, KESTREL_BLUEPRINT } from '../src/sim/blueprints';
import { SIM_DT as dt } from '../src/sim/clock';
import { atGoal } from '../src/sim/flight/flightPilot';
import { add, fromAngle, scale, sub, vec, wrapAngle } from '../src/sim/vec';
import { eFlightModelId, ePilotKind } from '../src/sim/flight/enums';

test.each([eFlightModelId.M5, eFlightModelId.M6] as const)('%s reactive pilot makes one flip on an aligned 500 m transfer', (model) => {
  // With 2.8 MN on the corvette, about 0.23 g, inside a band where both models flip once. At other
  // thrusts this research pilot can add a second flip on short transfers; the game's M8 pilots do not.
  const thrust = 2800 / KESTREL_BLUEPRINT.thruster.engine.thrust_kN;
  const flight = createFlight(model, ePilotKind.Reactive, undefined, thrust, 1, KESTREL_BLUEPRINT);
  let state = { pos: vec(0, 0), vel: vec(0, 0), heading: 0, angVel: 0, propellant: KESTREL.propellantCapacity };
  const goal = { pos: vec(0.5, 0) };
  expect(flight.estimate(state, goal, dt)).toEqual({ ticks: Infinity, deltaV: Infinity });
  let travelled = 0;
  for (let tick = 0; tick < 90 / dt && !atGoal(flight.view(state), goal, dt); tick++) {
    const step = flight.step(state, goal, dt);
    travelled += Math.abs(wrapAngle(step.state.heading - state.heading));
    state = step.state;
  }
  expect(travelled).toBeCloseTo(Math.PI, 6);
  expect(atGoal(flight.view(state), goal, dt)).toBe(true);
});

test.each([eFlightModelId.M5, eFlightModelId.M6] as const)('%s keeps an unpriced GO TO under feedback until dry', (model) => {
  const flight = createFlight(model, ePilotKind.Reactive);
  // Fund only half a full-thrust tick, regardless of the fitted engine's exhaust velocity.
  const { thrust, exhaustVelocity } = flight.propulsion.ratings;
  const flow = thrust / exhaustVelocity / 1000; // tonnes per second from kN and km/s.
  const fuel = 0.5 * flow * dt;
  const state = { pos: vec(0, 0), vel: vec(0, 0), heading: 0, angVel: 0, propellant: fuel };
  const goal = { pos: vec(0.5, 0) };
  const quote = flight.estimate(state, goal, dt);
  expect(quote).toEqual({ ticks: Infinity, deltaV: Infinity });
  const fired = flight.step(state, goal, dt);
  expect(fired.throttle).toBeGreaterThan(0);
  expect(fired.state.propellant).toBe(0);
  expect(flight.pilot.hasArrived(flight.view(fired.state), goal, dt)).toBe(false);
});

test.each([
  { wait: 0, slew: 0, fuel: 1 },
  { wait: 0, slew: 0.5, fuel: KESTREL.propellantCapacity },
  { wait: 1, slew: 1, fuel: KESTREL.propellantCapacity },
])('M6 reacquires the moving slot created by a single pulse with $wait dark ticks and slew $slew αdt²', ({ wait, slew, fuel }) => {
  const flight = createFlight(eFlightModelId.M6, ePilotKind.Reactive);
  if (!(flight instanceof InertialFlight)) throw new Error('Expected an inertial hull');
  const start = { pos: vec(0, 0), vel: vec(0.000003, -0.000005), heading: 0, angVel: 0, propellant: fuel };
  const view = flight.view(start);
  // A two-tick triangular slew covers α·dt². In one tick starting from rest
  // the nose covers at most half that angle, with no terminal spin constraint.
  const heading = slew * view.angularAccel * dt * dt;
  const accel = fromAngle(heading, view.accel);
  let reference = start;
  for (let k = wait; k >= 0; k--) {
    const step = flight.propulsion.step(reference, { accel, ticks: k }, dt);
    expect(step.throttle > 0).toBe(k === 0);
    reference = step.state;
  }
  const origin = sub(reference.pos, scale(reference.vel, (wait + 1) * dt));
  let state = start;
  for (let tick = 0; tick < 300 / dt; tick++) {
    const goal = { pos: add(origin, scale(reference.vel, tick * dt)), vel: reference.vel };
    if (atGoal(flight.view(state), goal, dt)) return;
    state = flight.step(state, goal, dt).state;
  }
  throw new Error('Moving slot missed after a single-pulse disturbance');
});
