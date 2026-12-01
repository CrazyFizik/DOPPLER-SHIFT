import { expect, test } from 'vitest';
import { INTEGRATION_METHODS } from '../src/sim/physics/integrator';
import { REST_THRESHOLDS, zeroSmallAngularVelocity, zeroSmallLinearVelocity } from '../src/sim/physics/rest';
import { stepVectorPhysics } from '../src/sim/flight/vector/physics';
import { stepAxialPhysics } from '../src/sim/flight/axial/physics';
import { stepInertialPhysics } from '../src/sim/flight/inertial/physics';
import { stepVernierPhysics } from '../src/sim/flight/vernier/physics';
import { ConstantMassLaw, RocketMassLaw, type MassLaw } from '../src/sim/flight/massLaws';
import { vec } from '../src/sim/vec';

test('rest floors are inclusive and preserve moving vectors and both spin directions', () => {
  const linear = REST_THRESHOLDS.linearSpeed;
  const angular = REST_THRESHOLDS.angularSpeed;
  expect(zeroSmallLinearVelocity(vec(linear, 0))).toEqual(vec(0, 0));
  expect(zeroSmallLinearVelocity(vec(-linear, 0))).toEqual(vec(0, 0));
  for (const velocity of [vec(0.8 * linear, 0.8 * linear), vec(1, linear / 2)]) {
    expect(zeroSmallLinearVelocity(velocity)).toEqual(velocity);
  }
  for (const sign of [-1, 1]) {
    expect(zeroSmallAngularVelocity(sign * angular)).toBe(0);
    expect(zeroSmallAngularVelocity(sign * 2 * angular)).toBe(sign * 2 * angular);
  }
});

const parameters = {
  mass: 10, inertia: 20, mainExhaustVelocity: 2, rcsExhaustVelocity: 1,
  mainForceRating: 2, rcsForceRating: 2, torqueRating: 8, propellantInertiaPerTonne: 0,
};

test.each(INTEGRATION_METHODS)('%s keeps a sub-resolution coasting hull motionless in all eight models', method => {
  const state = { pos: vec(2, -1), vel: vec(REST_THRESHOLDS.linearSpeed / 2, 0),
    heading: 0, angVel: -REST_THRESHOLDS.angularSpeed / 2, propellant: 0 };
  for (const variableMass of [false, true]) {
    let mass: MassLaw = new ConstantMassLaw(10, 2);
    if (variableMass) {
      mass = new RocketMassLaw(10, 2);
    }
    const vector = stepVectorPhysics(state, { force: vec(0, 0), fuelFlow: 0 }, 1, mass, method).state;
    const axial = stepAxialPhysics(state, { turn: 0, mainForce: 0, fuelFlow: 0 }, 1, mass, method).state;
    const inertial = stepInertialPhysics(state, { mainFlow: 0, angularAccel: 0 }, 1,
      { mass: 10, exhaustVelocity: 2, variableMass }, method).state;
    const vernier = stepVernierPhysics(state, { mainForce: 0, rcsForce: vec(0, 0), torqueFraction: 0 }, 1,
      { ...parameters, variableMass }, method).state;
    for (const result of [vector, axial, inertial, vernier]) {
      expect(result.pos).toEqual(state.pos);
      expect(result.vel).toEqual(vec(0, 0));
      expect(result.propellant).toBe(0);
    }
    expect(inertial.angVel).toBe(0);
    expect(vernier.angVel).toBe(0);
    expect(inertial.heading).toBe(0);
    expect(vernier.heading).toBe(0);
  }
  expect(state.vel.x).toBeGreaterThan(0);
  expect(state.angVel).toBeLessThan(0);
});

test('a completed SIE brake removes only sub-resolution residuals, preserving fuel and integrated position', () => {
  const speed = 0.10000000000000002;
  const state = { pos: vec(0, 0), vel: vec(speed, 0), heading: Math.PI, angVel: speed, propellant: 10 };
  const mass = new ConstantMassLaw(10, 2);
  const vector = stepVectorPhysics(state, { force: vec(-1, 0), fuelFlow: 0.5 }, 1, mass);
  const axial = stepAxialPhysics(state, { turn: 0, mainForce: 1, fuelFlow: 0.5 }, 1, mass);
  const inertial = stepInertialPhysics(state, { mainFlow: 0.5, angularAccel: -0.1 }, 1,
    { mass: 10, exhaustVelocity: 2, variableMass: false });
  const vernier = stepVernierPhysics(state, { mainForce: 1, rcsForce: vec(0, 0), torqueFraction: -0.5 }, 1,
    { ...parameters, variableMass: false });
  for (const result of [vector, axial, inertial, vernier]) {
    expect(result.state.vel).toEqual(vec(0, 0));
    expect(result.state.pos.x).toBe(speed - 0.1);
  }
  expect(inertial.state.angVel).toBe(0);
  expect(vernier.state.angVel).toBe(0);
  expect(vector.fuelUsed).toBe(0.5);
  expect(axial.fuelUsed).toBe(0.5);
  expect(inertial.usedFuel).toBe(0.5);
  expect(vernier.fuelUsed).toEqual({ main: 0.5, rcsTranslation: 0, rcsRotation: 0.5 });
  const coast = stepVernierPhysics(vernier.state, { mainForce: 0, rcsForce: vec(0, 0), torqueFraction: 0 }, 1,
    { ...parameters, variableMass: false });
  expect(coast.state.pos).toEqual(vernier.state.pos);
  expect(coast.state.heading).toBe(vernier.state.heading);
});
