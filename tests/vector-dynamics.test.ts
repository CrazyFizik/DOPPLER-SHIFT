import { expect, test } from 'vitest';
import { KESTREL } from '../src/sim/blueprints';
import { SIM_DT } from '../src/sim/clock';
import { ConstantMassPoint, VariableMassPoint, type VectorState } from '../src/sim/flight/vector/dynamics';
import { vec } from '../src/sim/vec';

// Both drives deliver 2,000 kN at Ve = 2 km/s, hence 1 tonne/s at full thrust.
const m1 = new ConstantMassPoint({ mass: 4, thrust: 2000, exhaustVelocity: 2 });
const m2 = new VariableMassPoint({ dryMass: 1, thrust: 2000, exhaustVelocity: 2 });

function atRest(propellant: number): VectorState {
  return { pos: vec(0, 0), vel: vec(0, 0), propellant };
}

test('M1 delivers capped thrust in the commanded direction and retains its inertia', function () {
  const initial = { pos: vec(5, 6), vel: vec(1, 2), propellant: 3 };
  const { state, throttle } = m1.step(initial, { accel: vec(-3, 4) }, 2);
  expect(throttle).toBe(1);
  expect(state.propellant).toBe(1);
  expect(m1.massOf(state.propellant)).toBe(4);
  expect(m1.accelNow(state.propellant)).toBe(0.5);
  expect(m1.deltaVLeft(state.propellant)).toBe(0.5);
  expect(state.vel.x).toBeCloseTo(0.4, 14);
  expect(state.vel.y).toBeCloseTo(2.8, 14);
  expect(state.pos.x).toBeCloseTo(5.8, 14);
  expect(state.pos.y).toBeCloseTo(11.6, 14);
  expect(initial).toEqual({ pos: vec(5, 6), vel: vec(1, 2), propellant: 3 });
});

test('M2 samples entry mass for a SIE constant-force step across a two-to-one mass change', function () {
  const { state, throttle } = m2.step(atRest(3), { accel: vec(10, 0) }, 2);
  expect(throttle).toBe(1);
  expect(m2.massOf(state.propellant)).toBe(2);
  expect(m2.accelNow(3)).toBe(0.5);
  expect(m2.accelNow(state.propellant)).toBe(1);
  expect(state.vel.x).toBe(1);
  // SIE kick uses F/m0; drift uses the kicked velocity.
  expect(state.pos.x).toBe(2);
  expect(m2.deltaVLeft(state.propellant)).toBeCloseTo(2 * Math.log(2), 14);
});

test('both drives can buy exactly the requested vector delta-v below the thrust limit', function () {
  const command = { accel: vec(-0.15, 0.2) };
  for (const model of [m1, m2]) {
    const { state, throttle } = model.step(atRest(3), command, 2);
    expect(state.vel.x).toBeCloseTo(-0.3, 14);
    expect(state.vel.y).toBeCloseTo(0.4, 14);
    expect(throttle).toBeGreaterThan(0);
    expect(throttle).toBeLessThan(1);
    expect(3 - state.propellant).toBeCloseTo(4 * 0.5 / 2, 14);
  }
});

test('an empty tank ends the burn partway through a tick and the ship coasts to its end', function () {
  const command = { accel: vec(10, 0) };
  const constant = m1.step(atRest(1), command, 1.5);
  expect(constant.throttle).toBe(2 / 3);
  expect(constant.state.vel.x).toBe(0.5);
  expect(constant.state.pos.x).toBe(0.75);

  const rocket = m2.step(atRest(1), command, 1.5);
  expect(rocket.throttle).toBe(2 / 3);
  expect(rocket.state.vel.x).toBe(1);
  expect(rocket.state.pos.x).toBe(1.5);
  expect(rocket.state.propellant).toBe(0);
  expect(constant.state.propellant).toBe(0);
});

test('both points coast at constant velocity on a zero command or with an empty tank', function () {
  for (const model of [m1, m2]) {
    const initial = { pos: vec(1, 2), vel: vec(0.25, -1), propellant: 2 };
    const coast = model.step(initial, { accel: vec(0, 0) }, 4);
    expect(coast).toEqual({ state: { ...initial, pos: vec(2, -2) }, throttle: 0, saturation: 0 });

    const dry = { ...initial, propellant: 0 };
    const command = model.step(dry, { accel: vec(1, 0) }, 4);
    // An empty tank is not saturation: there is nothing left to deliver.
    expect(command).toEqual({ state: { ...dry, pos: vec(2, -2) }, throttle: 0, saturation: 0 });
    expect(model.accelNow(0)).toBe(0);
    expect(model.deltaVLeft(0)).toBe(0);
  }
});

test('Kestrel ratings give the M1 and M2 tank budgets and preserve small impulses at 60 Hz', function () {
  const drive = { thrust: KESTREL.maxThrust, exhaustVelocity: KESTREL.exhaustVelocity };
  const tank = KESTREL.propellantCapacity;
  const constant = new ConstantMassPoint({ ...drive, mass: KESTREL.dryMass + tank });
  const rocket = new VariableMassPoint({ ...drive, dryMass: KESTREL.dryMass });
  const fullFlow = KESTREL.maxThrust / (1000 * KESTREL.exhaustVelocity); // tonnes/s
  expect(constant.accelNow(tank)).toBeCloseTo(KESTREL.maxThrust / (1000 * (KESTREL.dryMass + tank)), 15);
  expect(constant.deltaVLeft(tank)).toBeCloseTo(KESTREL.exhaustVelocity * tank / (KESTREL.dryMass + tank), 12);
  expect(rocket.massOf(tank)).toBe((KESTREL.dryMass + KESTREL.propellantCapacity));
  expect(rocket.massOf(0)).toBe(KESTREL.dryMass);
  expect(rocket.deltaVLeft(tank)).toBeCloseTo(KESTREL.exhaustVelocity * Math.log((KESTREL.dryMass + tank) / KESTREL.dryMass), 12);

  const initial = { ...atRest(tank), vel: vec(0.2, 0) };
  const A = constant.accelNow(tank);
  const acceleration = vec(0.3 * A, -0.4 * A);
  const half = constant.step(initial, { accel: acceleration }, SIM_DT);
  expect(half.throttle).toBeCloseTo(0.5, 12);
  expect(half.state.pos.x).toBeCloseTo(0.2 * SIM_DT + acceleration.x * SIM_DT ** 2, 15);
  expect(half.state.propellant).toBeCloseTo(tank - 0.5 * fullFlow * SIM_DT, 12);

  const deltaV = 0.25 * rocket.accelNow(tank) * SIM_DT;
  const small = rocket.step(atRest(tank), { accel: vec(deltaV / SIM_DT, 0) }, SIM_DT);
  expect(small.state.vel.x).toBeCloseTo(deltaV, 16);
  expect(tank - small.state.propellant).toBeCloseTo((KESTREL.dryMass + KESTREL.propellantCapacity) * deltaV / KESTREL.exhaustVelocity, 10);

  const quarterTankTick = fullFlow * SIM_DT / 4;
  const cutoff = rocket.step(atRest(quarterTankTick), { accel: vec(1, 0) }, SIM_DT);
  expect(cutoff.throttle).toBeCloseTo(0.25, 12);
  expect(cutoff.state.pos.x).toBeCloseTo(cutoff.state.vel.x * SIM_DT, 12);
});
