import { KESTREL } from '../src/sim/blueprints';
import { expect, test } from 'vitest';
import { KESTREL_BLUEPRINT, inertialRatingsFromBlueprint } from '../src/sim/blueprints';
import { SIM_DT } from '../src/sim/clock';
import { ConstantMassInertial, VariableMassInertial, type InertialState } from '../src/sim/flight/inertial/dynamics';
import { deg, fromAngle, vec, wrapAngle } from '../src/sim/vec';

const ratings = inertialRatingsFromBlueprint(KESTREL_BLUEPRINT);
const m5 = new ConstantMassInertial(ratings);
const m6 = new VariableMassInertial(ratings);

function rest(propellant: number): InertialState {
  return { pos: vec(0, 0), vel: vec(0, 0), heading: 0, angVel: 0, propellant };
}

test('without slew authority the inertial hull can burn only on its existing heading', () => {
  for (const Hull of [ConstantMassInertial, VariableMassInertial]) {
    for (const limits of [{ maxTorque: 0 }, { maxTurnRate: 0 }]) {
      const hull = new Hull({ ...ratings, ...limits });
      const state = rest(100);
      const side = hull.step(state, { accel: vec(0, 0.0003) }, SIM_DT);
      expect(side.state.heading).toBe(0);
      expect(side.state.angVel).toBe(0);
      expect(side.state.vel).toEqual(state.vel);
      expect(side.state.propellant).toBe(state.propellant);
      const aligned = hull.step(state, { accel: vec(0.0003, 0) }, SIM_DT);
      expect(aligned.state.vel.x).toBeCloseTo(0.0003 * SIM_DT, 15);
    }
    const free = new Hull({ ...ratings, maxTorque: 0 });
    const spinning = free.step({ ...rest(100), angVel: 0.04 }, { accel: vec(0, 0.0003) }, SIM_DT);
    expect(spinning.state.angVel).toBe(0.04);
    expect(spinning.state.heading).toBeCloseTo(0.04 * SIM_DT, 15);
    expect(spinning.throttle).toBe(0);
  }
});

test('Kestrel wet handling matches the installed rating, and only M6 sheds tank inertia', function () {
  const geometry = KESTREL_BLUEPRINT.massGeometry;
  const dryInertia = KESTREL.dryMass * 1000 * geometry.dryLength_m ** 2 / 12;
  const fullFuelInertia = KESTREL.propellantCapacity * 1000 * (geometry.tankLength_m ** 2 + 3 * geometry.tankRadius_m ** 2) / 12;
  const wetInertia = dryInertia + fullFuelInertia;
  const torque = wetInertia * KESTREL.maxAngAccel;
  for (const model of [m5, m6]) {
    expect(model.inertiaOf(KESTREL.propellantCapacity)).toBeCloseTo(wetInertia, 5);
    expect(model.angularAccelNow(KESTREL.propellantCapacity)).toBeCloseTo(KESTREL.maxAngAccel, 14);
    expect(model.maxTurnRate).toBe(KESTREL.maxAngRate);
  }
  for (const fuel of [0, 515, KESTREL.propellantCapacity]) {
    const remainingInertia = dryInertia + fullFuelInertia * fuel / KESTREL.propellantCapacity;
    expect(m5.inertiaOf(fuel)).toBeCloseTo(wetInertia, 5);
    expect(m6.inertiaOf(fuel)).toBeCloseTo(remainingInertia, 5);
    expect(m6.angularAccelNow(fuel) * remainingInertia).toBeCloseTo(torque, 6);
  }
});

test('free spin crosses the angle seam, while commanded damping applies a bounded RCS torque', function () {
  for (const model of [m5, m6]) {
    const state = rest(100);
    state.heading = Math.PI;
    state.angVel = deg(4);
    state.vel = vec(0.12, -0.05);
    const free = model.step(state, { accel: vec(0, 0) }, SIM_DT);
    expect(free.state.angVel).toBe(state.angVel);
    expect(free.state.heading).toBe(wrapAngle(state.heading + state.angVel * SIM_DT));
    const commanded = model.step(state, { accel: vec(0, 0), dampRotation: true }, SIM_DT);
    const slowedRate = state.angVel - model.angularAccelNow(100) * SIM_DT;
    expect(commanded.state.angVel).toBeCloseTo(slowedRate, 14);
    expect(commanded.state.heading).toBeCloseTo(wrapAngle(Math.PI + slowedRate * SIM_DT), 14);
    for (const step of [free, commanded]) {
      expect(step.throttle).toBe(0);
      expect(step.state.vel).toEqual(state.vel);
      expect(step.state.propellant).toBe(state.propellant);
    }
  }
});

test('an inertial slew respects authority, stays dark and reaches its burn with zero terminal spin', function () {
  for (const model of [m5, m6]) {
    const fuel = 200;
    const alpha = model.angularAccelNow(fuel);
    const rate = model.maxTurnRate;
    // A capped rest-to-rest half-turn takes pi/rate + rate/alpha.
    const turnTicks = Math.ceil((Math.PI / rate + rate / alpha) / SIM_DT);
    // A half-turn can finish on either side of the angle seam. Budget
    // one rounding at the angle scale per update, and one at the rate
    // scale for the difference of consecutive angular velocities.
    const angleRoundoff = turnTicks * Number.EPSILON * Math.PI;
    const rateRoundoff = Number.EPSILON * rate;
    const command = { accel: vec(-0.001, 0), spin: 0 };
    let state = rest(fuel);
    for (let i = 1; i <= turnTicks; i++) {
      const before = state;
      const result = model.step(before, { ...command, ticks: turnTicks - i }, SIM_DT);
      state = result.state;
      expect(Math.abs(state.angVel)).toBeLessThanOrEqual(rate + rateRoundoff);
      expect(Math.abs(state.angVel - before.angVel)).toBeLessThanOrEqual(alpha * SIM_DT + rateRoundoff);
      if (i < turnTicks) {
        expect(state.vel).toEqual(vec(0, 0));
        expect(state.propellant).toBe(fuel);
      } else {
        expect(result.throttle).toBeGreaterThan(0);
        expect(Math.abs(wrapAngle(before.heading - Math.PI))).toBeLessThanOrEqual(angleRoundoff);
        expect(Math.abs(wrapAngle(state.heading - Math.PI))).toBeLessThanOrEqual(angleRoundoff);
        expect(state.vel.x).toBeCloseTo(-0.001 * SIM_DT, 14);
        expect(Math.abs(state.vel.y)).toBeLessThanOrEqual(0.001 * SIM_DT * angleRoundoff);
        expect(state.angVel).toBe(0);
      }
    }
  }
});

test('a main tank exhausted partway through a tick burns axially then drifts', function () {
  // This test engine expels 1 t/s at 2 km/s, with a 1 t dry ship and a 3 t tank.
  const drive = { ...ratings, thrust: 2000, exhaustVelocity: 2, dryMass: 1, propellantCapacity: 3 };
  const constant = new ConstantMassInertial(drive);
  const variable = new VariableMassInertial(drive);
  const command = { accel: vec(0, 10) };
  const start = rest(1);
  start.heading = Math.PI / 2;
  const first = constant.step(start, command, 1.5);
  const second = variable.step(start, command, 1.5);
  for (const result of [first, second]) {
    expect(result.throttle).toBeCloseTo(2 / 3, 14);
    expect(result.state.propellant).toBe(0);
    expect(result.state.pos.x).toBeCloseTo(0, 14);
    expect(result.state.vel.x).toBeCloseTo(0, 14);
  }
  expect(first.state.vel.y).toBeCloseTo(0.5, 14);
  expect(first.state.pos.y).toBeCloseTo(0.75, 14);
  expect(second.state.vel.y).toBeCloseTo(1, 14);
  expect(second.state.pos.y).toBeCloseTo(1.5, 14);
  expect(variable.accelNow(1)).toBeGreaterThan(variable.accelNow(3));
  expect(variable.accelNow(0)).toBe(0);
  // The continuum budget remains a model estimate; a single coarse Euler burn is a different quadrature.
  expect(variable.deltaVLeft(1)).toBeCloseTo(2 * Math.log(2), 14);
  expect(variable.burnFuel(2, variable.deltaVLeft(1))).toBeCloseTo(1, 14);
});

test('symmetric mass discharge on a spinning ship carries away the expelled share of angular momentum', function () {
  const initial = rest(KESTREL.propellantCapacity);
  initial.angVel = deg(2);
  const burn = { accel: fromAngle(initial.angVel * SIM_DT, 1), spin: initial.angVel };
  const result = m6.step(initial, burn, SIM_DT);
  expect(result.throttle).toBe(1);
  expect(result.state.angVel).toBeCloseTo(initial.angVel, 14);
  const before = m6.inertiaOf(initial.propellant) * initial.angVel;
  const after = m6.inertiaOf(result.state.propellant) * result.state.angVel;
  const ejected = (initial.propellant - result.state.propellant) * ratings.propellantInertiaPerTonne * initial.angVel;
  expect(ejected).toBeGreaterThan(0);
  expect(before - after).toBeCloseTo(ejected, 7);
});
