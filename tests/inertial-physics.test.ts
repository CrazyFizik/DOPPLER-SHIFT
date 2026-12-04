import { expect, test } from 'vitest';
import { stepInertialPhysics, type InertialState } from '../src/sim/flight/inertial/physics';
import { INTEGRATION_METHODS } from '../src/sim/physics/integrator';
import { attitudeStep, reach } from '../src/sim/flight/attitude';
import { fromAngle, vec, wrapAngle } from '../src/sim/vec';
import { eIntegrationMethod } from '../src/sim/physics/enums';

function state(propellant = 1): InertialState {
  return { pos: vec(2, -3), vel: vec(0.2, -0.1), heading: 0.3, angVel: 0.2, propellant };
}

test('raw main flow fires while rotating, without a target or alignment permission', () => {
  const before = state();
  const dt = 0.5;
  const result = stepInertialPhysics(before, { mainFlow: 0.4, angularAccel: 0.4 }, dt,
    { mass: 5, exhaustVelocity: 2, variableMass: false });
  const heading = before.heading + (before.angVel + 0.4 * dt) * dt;
  const impulse = fromAngle(before.heading, 2 * 0.4 * dt / 5);
  expect(result.state.heading).toBeCloseTo(heading, 15);
  expect(result.state.angVel).toBeCloseTo(0.4, 15);
  expect(result.state.vel.x - before.vel.x).toBeCloseTo(impulse.x, 15);
  expect(result.state.vel.y - before.vel.y).toBeCloseTo(impulse.y, 15);
  expect(result.state.pos.x).toBeCloseTo(before.pos.x + before.vel.x * dt + impulse.x * dt, 15);
  expect(result.state.pos.y).toBeCloseTo(before.pos.y + before.vel.y * dt + impulse.y * dt, 15);
  expect(result.usedFuel).toBe(0.2);
  expect(result.state.propellant).toBe(0.8);
  expect(before).toEqual(state());
});

test('raw angular acceleration changes spin without main fuel and coast preserves it', () => {
  const massLaw = { mass: 5, exhaustVelocity: 2, variableMass: false };
  const before = { ...state(0), heading: Math.PI, angVel: 0.5 };
  const dt = 0.25;
  const turned = stepInertialPhysics(before, { mainFlow: 0, angularAccel: -0.8 }, dt, massLaw);
  expect(turned.state.angVel).toBeCloseTo(0.3, 15);
  expect(turned.state.heading).toBe(wrapAngle(Math.PI + 0.3 * dt));
  expect(turned.usedFuel).toBe(0);
  expect(turned.state.vel).toEqual(before.vel);
  const coast = stepInertialPhysics(turned.state, { mainFlow: 0, angularAccel: 0 }, dt, massLaw);
  expect(coast.state.angVel).toBe(turned.state.angVel);
  expect(coast.state.heading).toBe(wrapAngle(turned.state.heading + turned.state.angVel * dt));
  expect(coast.state.vel).toEqual(before.vel);
});

test('a fully funded tick does not invent a cutoff from flow division roundoff', () => {
  const before = { ...state(), heading: 0, angVel: 0 };
  const dt = 0.1;
  const result = stepInertialPhysics(before, { mainFlow: 0.7, angularAccel: 1 }, dt,
    { mass: 5, exhaustVelocity: 2, variableMass: false });
  expect(result.state.angVel).toBe(dt);
  expect(result.state.heading).toBe(wrapAngle(dt * dt));
});

test('constant-mass depletion cuts the main burn and integrates the remaining coast', () => {
  const before = { ...state(), pos: vec(0, 0), vel: vec(0, 0), heading: 0, angVel: 0 };
  const result = stepInertialPhysics(before, { mainFlow: 1, angularAccel: 0 }, 1.5,
    { mass: 4, exhaustVelocity: 2, variableMass: false });
  expect(result.usedFuel).toBe(1);
  expect(result.state.propellant).toBe(0);
  expect(result.state.vel).toEqual(vec(0.5, 0));
  expect(result.state.pos).toEqual(vec(0.75, 0));
});

test('SIE variable-mass depletion samples entry acceleration then coasts after cutoff', () => {
  const before = { ...state(), pos: vec(0, 0), vel: vec(0, 0), heading: Math.PI / 2, angVel: 0 };
  const result = stepInertialPhysics(before, { mainFlow: 1, angularAccel: 0 }, 1.5,
    { mass: 2, exhaustVelocity: 2, variableMass: true });
  expect(result.usedFuel).toBe(1);
  expect(result.state.propellant).toBe(0);
  expect(result.state.vel.x).toBeCloseTo(0, 14);
  expect(result.state.pos.x).toBeCloseTo(0, 14);
  expect(result.state.vel.y).toBeCloseTo(1, 14);
  expect(result.state.pos.y).toBeCloseTo(1.5, 14);
});

test('an empty main tank cannot deliver impulse but does not stop the research angular servo', () => {
  const before = state(0);
  const result = stepInertialPhysics(before, { mainFlow: 1, angularAccel: 0.6 }, 0.5,
    { mass: 1, exhaustVelocity: 2, variableMass: true });
  expect(result.usedFuel).toBe(0);
  expect(result.state.propellant).toBe(0);
  expect(result.state.vel).toEqual(before.vel);
  expect(result.state.pos).toEqual(vec(2.1, -3.05));
  expect(result.state.angVel).toBe(0.5);
});

test('each method evaluates the rotating main force at its actual numerical stages', () => {
  const before = { ...state(2), pos: vec(0, 0), vel: vec(0, 0) };
  const dt = 0.5, a = 0.5;
  const entry = fromAngle(0.3), middle = fromAngle(0.35), exit = fromAngle(0.4);
  for (const method of INTEGRATION_METHODS) {
    const result = stepInertialPhysics(before, { mainFlow: 1, angularAccel: 0 }, dt,
      { mass: 4, exhaustVelocity: 2, variableMass: false }, method);
    let velocity = fromAngle(0.3, a * dt);
    let position = fromAngle(0.3, a * dt * dt);
    if (method === eIntegrationMethod.BackwardEuler) {
      velocity = fromAngle(0.4, a * dt);
      position = fromAngle(0.4, a * dt * dt);
    } else if (method === eIntegrationMethod.VelocityVerlet) {
      velocity = vec(a * dt / 2 * (entry.x + exit.x), a * dt / 2 * (entry.y + exit.y));
      position = fromAngle(0.3, a * dt * dt / 2);
    } else if (method === eIntegrationMethod.Rk4) {
      velocity = vec(a * dt / 6 * (entry.x + 4 * middle.x + exit.x), a * dt / 6 * (entry.y + 4 * middle.y + exit.y));
      position = vec(a * dt * dt / 6 * (entry.x + 2 * middle.x), a * dt * dt / 6 * (entry.y + 2 * middle.y));
    }
    expect(result.state.vel.x).toBeCloseTo(velocity.x, 14);
    expect(result.state.vel.y).toBeCloseTo(velocity.y, 14);
    expect(result.state.pos.x).toBeCloseTo(position.x, 14);
    expect(result.state.pos.y).toBeCloseTo(position.y, 14);
    expect(result.state.heading).toBeCloseTo(0.4, 14);
  }
});

test('all four methods split a variable-mass depletion event before their free coast', () => {
  const before = { ...state(), pos: vec(0, 0), vel: vec(0, 0), heading: 0, angVel: 0 };
  const expected = {
    semiImplicitEuler: [1, 1.5], backwardEuler: [2, 3], velocityVerlet: [1.5, 1.25], rk4: [25 / 18, 47 / 36],
  };
  for (const method of INTEGRATION_METHODS) {
    const result = stepInertialPhysics(before, { mainFlow: 1, angularAccel: 0 }, 1.5,
      { mass: 2, exhaustVelocity: 2, variableMass: true }, method);
    expect(result.state.vel.x).toBeCloseTo(expected[method][0], 14);
    expect(result.state.pos.x).toBeCloseTo(expected[method][1], 14);
    expect(result.state.propellant).toBe(0);
    expect(result.usedFuel).toBe(1);
  }
});

test('SIE attitude reach and immediate pointing use the exit angular rate', () => {
  const limits = { accel: 1, rate: 10, positionWeight: 1 };
  // With rates [0,w1,1], w1 ranges from 0 to 1 and the two SIE displacements sum to w1+1.
  expect(reach(0, 1, 2, limits, 1)).toEqual([1, 2]);
  const turn = attitudeStep(0, 0.5, 0.1875, undefined, limits, 0.25);
  expect(turn.aligned).toBe(true);
  expect(turn.angVel).toBe(0.75);
  expect(turn.turn).toBe(0.1875);
});

test('the uncharged angular servo continues through the two SIE intervals of a fuel cutoff', () => {
  const before = { ...state(), pos: vec(0, 0), vel: vec(0, 0), heading: 0, angVel: 0.1 };
  const result = stepInertialPhysics(before, { mainFlow: 1, angularAccel: 0.2 }, 1.5,
    { mass: 2, exhaustVelocity: 2, variableMass: true });
  // One second at power: omega=.3, theta=.3. Half a second coasting: omega=.4, theta=.5.
  expect(result.state.angVel).toBeCloseTo(0.4, 14);
  expect(result.state.heading).toBeCloseTo(0.5, 14);
  expect(result.state.propellant).toBe(0);
});
