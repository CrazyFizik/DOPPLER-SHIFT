import { expect, it } from 'vitest';
import { stepVernierPhysics, type VernierPhysicsParameters } from '../src/sim/flight/vernier/physics';
import { ConstantMassVernier } from '../src/sim/flight/vernier/dynamics';
import { INTEGRATION_METHODS } from '../src/sim/physics/integrator';
import { eIntegrationMethod } from '../src/sim/physics/enums';

const parameters: VernierPhysicsParameters = {
  mass: 10,
  inertia: 20,
  mainExhaustVelocity: 2,
  rcsExhaustVelocity: 1,
  mainForceRating: 4,
  rcsForceRating: 2,
  torqueRating: 8,
  propellantInertiaPerTonne: 0,
  variableMass: false,
};

const initial = {
  pos: { x: 0, y: 0 }, vel: { x: 0, y: 0 }, heading: 0, angVel: 0, propellant: 10,
};

it('integrates independent main force, lateral force and torque without a guidance target', () => {
  const result = stepVernierPhysics(initial,
    { mainForce: 2, rcsForce: { x: 0, y: 1 }, torqueFraction: 0.5 }, 1, parameters);
  expect(result.state.vel.x).toBeCloseTo(0.2, 14);
  expect(result.state.vel.y).toBeCloseTo(0.1, 14);
  expect(result.state.pos.x).toBeCloseTo(0.2, 14);
  expect(result.state.pos.y).toBeCloseTo(0.1, 14);
  expect(result.state.angVel).toBeCloseTo(0.1, 14);
  expect(result.state.heading).toBeCloseTo(0.1, 14);
  expect(result.fuelUsed).toEqual({ main: 1, rcsTranslation: 1, rcsRotation: 0.5 });
  expect(result.state.propellant).toBe(7.5);
});

it('cuts all funded channels at the same exhaustion time and then coasts', () => {
  const result = stepVernierPhysics({ ...initial, propellant: 1.25 },
    { mainForce: 2, rcsForce: { x: 0, y: 1 }, torqueFraction: 0.5 }, 1, parameters);
  expect(result.state.propellant).toBe(0);
  expect(result.state.vel.x).toBeCloseTo(0.1, 14);
  expect(result.state.vel.y).toBeCloseTo(0.05, 14);
  expect(result.state.pos.x).toBeCloseTo(0.1, 14);
  expect(result.state.pos.y).toBeCloseTo(0.05, 14);
  expect(result.state.angVel).toBeCloseTo(0.05, 14);
  expect(result.state.heading).toBeCloseTo(0.05, 14);
  expect(result.fuelUsed).toEqual({ main: 0.5, rcsTranslation: 0.5, rcsRotation: 0.25 });
});

it('coasts with the actual spin when no actuator is powered', () => {
  const result = stepVernierPhysics({ ...initial, angVel: 0.2, vel: { x: 0.3, y: -0.1 } },
    { mainForce: 0, rcsForce: { x: 0, y: 0 }, torqueFraction: 0 }, 1, parameters);
  expect(result.state.pos).toEqual({ x: 0.3, y: -0.1 });
  expect(result.state.heading).toBeCloseTo(0.2, 14);
  expect(result.state.angVel).toBe(0.2);
  expect(result.state.propellant).toBe(10);
});

it('clears a sub-resolution residual after the physical torque step', () => {
  const spin = 0.10000000000000002;
  const result = stepVernierPhysics({ ...initial, angVel: spin },
    { mainForce: 0, rcsForce: { x: 0, y: 0 }, torqueFraction: -0.5 }, 1, parameters);
  expect(result.state.angVel).toBe(0);
});

it('integrates variable mass from physical forces with distinct nozzle exhaust speeds', () => {
  const result = stepVernierPhysics(initial,
    { mainForce: 2, rcsForce: { x: 0, y: 1 }, torqueFraction: 0.5 }, 1,
    { ...parameters, variableMass: true });
  // Kick-drift Euler samples the same initial mass for both forces. It then
  // debits the shared tank, so the next tick uses the smaller mass.
  expect(result.state.vel.x).toBeCloseTo(2 / 10, 14);
  expect(result.state.vel.y).toBeCloseTo(1 / 10, 14);
  expect(result.state.pos.x).toBeCloseTo(2 / 10, 14);
  expect(result.state.pos.y).toBeCloseTo(1 / 10, 14);
  expect(result.state.propellant).toBe(7.5);
});

it('does not let a damping request erase unfunded angular momentum after propagation', () => {
  const model = new ConstantMassVernier({
    thrust: 0, exhaustVelocity: 2, dryMass: 10, propellantCapacity: 10,
    rcsThrust: 2000, rcsExhaustVelocity: 1, dryInertia: 20,
    propellantInertiaPerTonne: 0, maxTorque: 8, maxTurnRate: 1,
  });
  const spin = 1e-5;
  const fuelToStop = model.rcsFullFlow / 2 * spin / model.angularAccelNow(1);
  // A measurable shortfall stays above the explicit rest floor; damping cannot
  // silently erase angular momentum merely because the command wanted zero.
  const result = model.step({ ...initial, angVel: spin, propellant: fuelToStop * 0.99 },
    { accel: { x: 0, y: 0 }, dampRotation: true }, 1);
  expect(result.state.propellant).toBe(0);
  expect(result.state.angVel).toBeGreaterThan(0);
});

it('solves the actual coupled endpoint equations for backward Euler', () => {
  const next = stepVernierPhysics(initial,
    { mainForce: 2, rcsForce: { x: 0, y: 1 }, torqueFraction: 0.5 }, 1,
    { ...parameters, variableMass: true, propellantInertiaPerTonne: 2 }, eIntegrationMethod.BackwardEuler).state;
  // q=2.5 t/s: m1=7.5 t, I1=15, torque=2 N m, omega1=theta1=2/15.
  const bearing = 2 / 15;
  expect(next.angVel).toBeCloseTo(bearing, 14);
  expect(next.heading).toBeCloseTo(bearing, 14);
  expect(next.vel.x).toBeCloseTo(2 * Math.cos(bearing) / 7.5, 14);
  expect(next.vel.y).toBeCloseTo((2 * Math.sin(bearing) + 1) / 7.5, 14);
  expect(next.pos).toEqual(next.vel);
});

it('uses stage inertia for experimental methods and preserves the same tank ledger', () => {
  const h = 0.1;
  const exactSpin = 2 / 5 * Math.log(20 / (20 - 5 * h));
  const error: number[] = [];
  for (const method of INTEGRATION_METHODS) {
    const next = stepVernierPhysics(initial,
      { mainForce: 2, rcsForce: { x: 0, y: 1 }, torqueFraction: 0.5 }, h,
      { ...parameters, variableMass: true, propellantInertiaPerTonne: 2 }, method);
    expect(next.state.propellant).toBe(9.75);
    expect(next.fuelUsed).toEqual({ main: 0.1, rcsTranslation: 0.1, rcsRotation: 0.05 });
    error.push(Math.abs(next.state.angVel - exactSpin));
  }
  // The tuple is SIE, backward Euler, Verlet, RK4. At this smooth interval,
  // the higher-order stage rules resolve the changing inertia more accurately.
  expect(error[2]).toBeLessThan(error[0]);
  expect(error[3]).toBeLessThan(error[2]);
});
