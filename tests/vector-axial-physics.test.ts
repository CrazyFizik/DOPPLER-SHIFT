import { expect, test } from 'vitest';
import { stepVectorPhysics } from '../src/sim/flight/vector/physics';
import { stepAxialPhysics } from '../src/sim/flight/axial/physics';
import { ConstantMassLaw, RocketMassLaw } from '../src/sim/flight/massLaws';
import { INTEGRATION_METHODS } from '../src/sim/physics/integrator';
import { vec, wrapAngle } from '../src/sim/vec';
import { eIntegrationMethod } from '../src/sim/physics/enums';

test('fully funded vector and axial ticks keep the exact requested duration', function () {
  // (0.7 * 0.1) / 0.7 rounds below 0.1. Only depletion may shorten a tick.
  const dt = 0.1;
  const state = { pos: vec(0, 0), vel: vec(0, 0), heading: 0, propellant: 1 };
  const mass = new ConstantMassLaw(2, 1);
  const vector = stepVectorPhysics(state, { force: vec(2, 0), fuelFlow: 0.7 }, dt, mass);
  const axial = stepAxialPhysics(state, { turn: 0, mainForce: 2, fuelFlow: 0.7 }, dt, mass);
  for (const result of [vector, axial]) {
    expect(result.state.vel.x).toBe(dt);
    expect(result.state.pos.x).toBe(dt * dt);
  }
});

test('vector physical force uses each selected position quadrature', function () {
  const state = { pos: vec(2, -1), vel: vec(0.25, -0.5), propellant: 3 };
  for (const method of INTEGRATION_METHODS) {
    const next = stepVectorPhysics(state, { force: vec(1.2, 1.6), fuelFlow: 1 }, 2,
      new ConstantMassLaw(4, 2), method);
    let weight = 0.5;
    if (method === eIntegrationMethod.SemiImplicitEuler || method === eIntegrationMethod.BackwardEuler) weight = 1;
    expect(next.fuelUsed).toBe(2);
    expect(next.state.vel.x).toBeCloseTo(0.85, 14);
    expect(next.state.vel.y).toBeCloseTo(0.3, 14);
    expect(next.state.pos.x).toBeCloseTo(2.5 + 1.2 * weight, 14);
    expect(next.state.pos.y).toBeCloseTo(-2 + 1.6 * weight, 14);
    expect(next.state.propellant).toBe(1);
  }
  expect(state.propellant).toBe(3);
});

test('vector variable-mass stages stop at depletion then coast', function () {
  // F=2, m(t)=2-t, burn 1 s then coast 0.5 s. Independent rational stage sums.
  const expected = {
    semiImplicitEuler: { impulse: 1, distance: 1.5 },
    backwardEuler: { impulse: 2, distance: 3 },
    velocityVerlet: { impulse: 1.5, distance: 1.25 },
    rk4: { impulse: 25 / 18, distance: 47 / 36 },
  };
  for (const method of INTEGRATION_METHODS) {
    const next = stepVectorPhysics({ pos: vec(0, 0), vel: vec(0, 0), propellant: 1 },
      { force: vec(0, -2), fuelFlow: 1 }, 1.5, new RocketMassLaw(1, 2), method);
    expect(next.fuelUsed).toBe(1);
    expect(next.state.propellant).toBe(0);
    expect(next.state.vel.x).toBe(0);
    expect(next.state.vel.y).toBeCloseTo(-expected[method].impulse, 14);
    expect(next.state.pos.y).toBeCloseTo(-expected[method].distance, 14);
  }
});

test('axial stage forces follow the supplied kinematic angular motion', function () {
  const state = { pos: vec(0, 0), vel: vec(0.25, 0), heading: 0, propellant: 3 };
  const middle = Math.SQRT1_2;
  const expected = {
    semiImplicitEuler: { vx: 1, vy: 0, x: 2, y: 0 },
    backwardEuler: { vx: 0, vy: 1, x: 0, y: 2 },
    velocityVerlet: { vx: 0.5, vy: 0.5, x: 1, y: 0 },
    rk4: { vx: (1 + 4 * middle) / 6, vy: (1 + 4 * middle) / 6,
      x: (1 + 2 * middle) / 3, y: 2 * middle / 3 },
  };
  for (const method of INTEGRATION_METHODS) {
    const next = stepAxialPhysics(state, { turn: Math.PI / 2, mainForce: 2, fuelFlow: 1 }, 2,
      new ConstantMassLaw(4, 2), method);
    expect(next.state.heading).toBe(Math.PI / 2);
    expect(next.state.vel.x).toBeCloseTo(0.25 + expected[method].vx, 14);
    expect(next.state.vel.y).toBeCloseTo(expected[method].vy, 14);
    expect(next.state.pos.x).toBeCloseTo(0.5 + expected[method].x, 14);
    expect(next.state.pos.y).toBeCloseTo(expected[method].y, 14);
    expect(next.fuelUsed).toBe(2);
  }
});

test('SIE axial cutoff retains the entry nozzle bearing and completes an uncharged turn', function () {
  const state = { pos: vec(0, 0), vel: vec(0, 0), heading: -Math.PI / 2, propellant: 1 };
  const next = stepAxialPhysics(state, { turn: Math.PI / 2, mainForce: 2, fuelFlow: 1 }, 1.5,
    new RocketMassLaw(1, 2));
  expect(next.state.heading).toBeCloseTo(0, 14);
  expect(next.fuelUsed).toBe(1);
  expect(next.state.propellant).toBe(0);
  expect(next.state.vel.y).toBe(-1);
  expect(next.state.pos.y).toBe(-1.5);
  const dry = stepAxialPhysics(next.state, { turn: Math.PI, mainForce: 2, fuelFlow: 1 }, 1,
    new RocketMassLaw(1, 2));
  expect(dry.fuelUsed).toBe(0);
  expect(dry.state.heading).toBe(wrapAngle(next.state.heading + Math.PI));
  expect(dry.state.vel).toEqual(next.state.vel);
  expect(dry.state.pos.y).toBe(-2.5);
});
