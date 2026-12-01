import { expect, test } from 'vitest';
import { SIM_DT } from '../src/sim/clock';
import {
  ConstantMassAxial, VariableMassAxial, rateLimitedCoastTicks, type AxialState,
} from '../src/sim/flight/axial/dynamics';
import { deg, fromAngle, vec, wrapAngle } from '../src/sim/vec';

// Full flow = F / Ve = one tonne per second. Both ships weigh 4 t with 3 t aboard.
const drive = { thrust: 2000, exhaustVelocity: 2, maxTurnRate: deg(6) };
const m3 = new ConstantMassAxial({ ...drive, mass: 4 });
const m4 = new VariableMassAxial({ ...drive, dryMass: 1 });

function rest(heading: number, propellant: number): AxialState {
  return { pos: vec(0, 0), vel: vec(0, 0), heading, propellant };
}

test('both noses coast for the predicted number of ticks and fire after completing the turn', function () {
  const east = { accel: vec(0.1, 0) };
  for (const ship of [m3, m4]) {
    for (const heading of [deg(90), -deg(90), Math.PI]) {
      let state = rest(heading, 3);
      state.vel = vec(0.25, 0);
      const darkTicks = rateLimitedCoastTicks(ship.maxTurnRate, heading, SIM_DT);
      expect(darkTicks).toBe(Math.round(Math.abs(heading) / (ship.maxTurnRate * SIM_DT)));
      for (let i = 0; i < darkTicks; i++) {
        const next = ship.step(state, east, SIM_DT);
        expect(next.throttle).toBe(0);
        expect(next.state.propellant).toBe(3);
        expect(next.state.vel).toEqual(state.vel);
        expect(Math.abs(wrapAngle(next.state.heading - state.heading))).toBeCloseTo(ship.maxTurnRate * SIM_DT, 14);
        state = next.state;
      }
      expect(state.pos.x).toBeCloseTo(darkTicks * 0.25 * SIM_DT, 10);
      const ignition = ship.step(state, east, SIM_DT);
      expect(ignition.throttle).toBeGreaterThan(0);
      expect(ignition.state.heading).toBe(0);
      expect(ignition.state.vel.x - state.vel.x).toBeCloseTo(0.1 * SIM_DT, 14);
    }
  }
});

test('a planned coast turns across the angle seam and keeps an aligned engine dark', function () {
  const command = { accel: fromAngle(deg(-175), 0.1), ticks: 1 };
  for (const ship of [m3, m4]) {
    const first = ship.step(rest(deg(179), 3), command, 1);
    expect(first.throttle).toBe(0);
    expect(first.state.heading).toBeCloseTo(deg(-175), 14);
    const waiting = ship.step(first.state, command, 1);
    expect(waiting.state.pos).toEqual(first.state.pos);
    expect(waiting.state.vel).toEqual(first.state.vel);
    expect(waiting.state.propellant).toBe(first.state.propellant);
    // Subtracting the turn and adding it across the angle seam can round the attained
    // heading once more. Bound that angular arithmetic; the coast state stays exact.
    expect(Math.abs(waiting.state.heading - first.state.heading)).toBeLessThanOrEqual(Number.EPSILON * Math.PI);
    const ignition = ship.step(waiting.state, { accel: command.accel }, 1);
    expect(ignition.throttle).toBeGreaterThan(0);
    expect(ignition.state.vel.x).toBeCloseTo(command.accel.x, 14);
    expect(ignition.state.vel.y).toBeCloseTo(command.accel.y, 14);
  }
});

test('zero turn authority permits an aligned burn and never turns through a finite angle', function () {
  const ship = new ConstantMassAxial({ ...drive, maxTurnRate: 0, mass: 4 });
  const state = rest(0, 3);
  expect(rateLimitedCoastTicks(0, Math.PI, SIM_DT)).toBe(Infinity);
  expect(rateLimitedCoastTicks(0, 0, SIM_DT)).toBe(0);
  const blocked = ship.step(state, { accel: vec(0, 1) }, SIM_DT);
  expect(blocked.throttle).toBe(0);
  expect(blocked.state).toEqual(state);
  expect(ship.step(state, { accel: vec(1, 0) }, SIM_DT).throttle).toBe(1);
});

test('the same full axial thrust integrates constant and rocket mass, including position', function () {
  const start = rest(Math.PI / 2, 3);
  const burn = { accel: vec(0, 10) };
  const constant = m3.step(start, burn, 2);
  const rocket = m4.step(start, burn, 2);
  expect(constant.throttle).toBe(1);
  expect(rocket.throttle).toBe(1);
  expect(constant.state.propellant).toBe(1);
  expect(rocket.state.propellant).toBe(1);
  expect(m3.massOf(1)).toBe(4);
  expect(m4.massOf(1)).toBe(2);
  expect(m3.accelNow(1)).toBe(0.5);
  expect(m4.accelNow(1)).toBe(1);
  expect(constant.state.vel.y).toBe(1);
  expect(constant.state.pos.y).toBe(2);
  expect(rocket.state.vel.y).toBe(1);
  expect(rocket.state.pos.y).toBe(2);
  expect(m3.burnFuel(4, constant.state.vel.y)).toBe(2);
  // burnFuel remains the continuum estimate; it is not a discrete SIE inverse.
  expect(m4.burnFuel(4, 2 * Math.log(2))).toBeCloseTo(2, 14);
  expect(m3.deltaVLeft(1)).toBe(0.5);
  expect(m4.deltaVLeft(1)).toBeCloseTo(2 * Math.log(2), 14);
  expect(start).toEqual(rest(Math.PI / 2, 3));
});

test('tank cutoff splits a tick into powered motion and coasting along the same track', function () {
  const initial = rest(0, 1);
  const burn = { accel: vec(10, 0) };
  const constant = m3.step(initial, burn, 1.5);
  const rocket = m4.step(initial, burn, 1.5);
  expect(constant.throttle).toBe(2 / 3);
  expect(rocket.throttle).toBe(2 / 3);
  expect(constant.state.propellant).toBe(0);
  expect(rocket.state.propellant).toBe(0);
  expect(constant.state.vel.x).toBe(0.5);
  expect(constant.state.pos.x).toBe(0.75);
  expect(rocket.state.vel.x).toBe(1);
  expect(rocket.state.pos.x).toBe(1.5);
  const dry = m4.step(rocket.state, burn, 1);
  expect(dry.throttle).toBe(0);
  expect(dry.state.vel).toEqual(rocket.state.vel);
  expect(dry.state.pos.x).toBe(2.5);
});

test('M4 integrates a full tank burn from four tonnes to one and resolves a short impulse', function () {
  const burn = { accel: vec(10, 0) };
  const long = m4.step(rest(0, 3), burn, 3);
  expect(long.state.propellant).toBe(0);
  expect(long.state.vel.x).toBe(1.5);
  expect(long.state.pos.x).toBe(4.5);

  const dt = 1e-8;
  const short = m4.step(rest(0, 3), burn, dt);
  // The displacement integral starts a0*dt²/2 with a0 = 0.5 km/s².
  expect(short.state.pos.x / (dt * dt)).toBeCloseTo(0.5, 8);
});


test('an axial command can slew toward the next impulse while delivering the current entry-bearing impulse', function () {
  const start = rest(0, 3);
  const step = m3.step(start, { accel: vec(0.1, 0), heading: drive.maxTurnRate / 2 }, 1);
  expect(step.throttle).toBeCloseTo(0.2, 14);
  expect(step.state.vel).toEqual(vec(0.1, 0));
  expect(step.state.pos).toEqual(vec(0.1, 0));
  expect(step.state.heading).toBe(drive.maxTurnRate / 2);
  const next = m3.step(step.state, { accel: fromAngle(step.state.heading, 0.1) }, 1);
  expect(next.throttle).toBeCloseTo(0.2, 14);
  expect(next.state.vel.x - step.state.vel.x).toBeCloseTo(Math.cos(step.state.heading) * 0.1, 14);
  expect(next.state.vel.y - step.state.vel.y).toBeCloseTo(Math.sin(step.state.heading) * 0.1, 14);
});
