import { expect, test } from 'vitest';
import { VectorBangBangPilot } from '../src/sim/flight/vector/bangBang';
import { ConstantMassPoint } from '../src/sim/flight/vector/dynamics';
import { add, scale, vec } from '../src/sim/vec';
import { SIM_DT } from '../src/sim/clock';

test('a single bounded impulse reaches the requested point and terminal velocity on its first tick', () => {
  const hull = new ConstantMassPoint({ mass: 1, thrust: 2, exhaustVelocity: 35 });
  const state = { pos: vec(0, 0), vel: vec(0, 0), propellant: 1 };
  const view = { ...state, accel: hull.accelNow(state.propellant) };
  const pilot = new VectorBangBangPilot();
  const arrival = scale(vec(0.6, 0.8), view.accel * SIM_DT);
  const goal = { pos: scale(arrival, SIM_DT), arrive: arrival };
  const estimate = pilot.estimate(view, goal, SIM_DT);
  expect(estimate.ticks).toBe(1);
  expect(estimate.deltaV).toBeCloseTo(view.accel * SIM_DT, 14);
  const next = hull.step(state, pilot.steer(view, goal, SIM_DT), SIM_DT).state;
  expect(pilot.hasArrived({ ...next, accel: view.accel }, goal, SIM_DT)).toBe(true);
  expect(pilot.estimate(view, { ...goal, pos: add(goal.pos, vec(0, 1e-7)) }, SIM_DT).ticks).toBeGreaterThan(1);
  const faster = scale(arrival, 1.01);
  expect(pilot.estimate(view, { pos: scale(faster, SIM_DT), arrive: faster }, SIM_DT).ticks).toBeGreaterThan(1);
});

test('two perpendicular ticks use the circular thrust bound on each delivered vector', () => {
  const hull = new ConstantMassPoint({ mass: 1, thrust: 2, exhaustVelocity: 35 });
  let state = { pos: vec(0, 0), vel: vec(0, 0), propellant: 1 };
  const accel = hull.accelNow(state.propellant);
  const burn = 0.9 * accel;
  // East on tick one, north on tick two. Each peak belongs to a different tick.
  const goal = { pos: scale(vec(2, 1), burn * SIM_DT ** 2), arrive: scale(vec(1, 1), burn * SIM_DT) };
  const pilot = new VectorBangBangPilot();
  expect(pilot.estimate({ ...state, accel }, goal, SIM_DT).ticks).toBe(2);
  expect(pilot.estimate({ ...state, accel: burn / 1.01 }, goal, SIM_DT).ticks).toBeGreaterThan(2);
  for (const direction of [vec(1, 0), vec(0, 1)]) {
    const command = pilot.steer({ ...state, accel }, goal, SIM_DT);
    expect(command.accel.x).toBeCloseTo(direction.x * burn, 14);
    expect(command.accel.y).toBeCloseTo(direction.y * burn, 14);
    state = hull.step(state, command, SIM_DT).state;
  }
  expect(pilot.hasArrived({ ...state, accel }, goal, SIM_DT)).toBe(true);
});

test('a bang-bang forecast copies its moving goal and resumes in the same guidance phase', function () {
  const pilot = new VectorBangBangPilot();
  const view = { pos: { x: 0, y: 0 }, vel: { x: -0.1, y: 0.04 }, accel: 0.003 };
  const goal = { pos: { x: 10, y: 2 }, vel: { x: 0.1, y: 0 }, arrive: { x: 0.2, y: 0 } };
  const dt = 1 / 60;
  pilot.steer(view, goal, dt);
  const forecast = pilot.clone();
  const nextGoal = { ...goal, pos: { x: goal.pos.x + goal.vel.x * dt, y: goal.pos.y } };

  expect(forecast.steer(view, nextGoal, dt)).toEqual(pilot.steer(view, nextGoal, dt));
  expect(forecast.ticksLeft).toBe(pilot.ticksLeft);
  expect(forecast.goal).toEqual(goal);
  expect(forecast.goal?.pos).not.toBe(pilot.goal?.pos);
  expect(forecast.goal?.vel).not.toBe(pilot.goal?.vel);
  expect(forecast.goal?.arrive).not.toBe(pilot.goal?.arrive);
  forecast.steer(view, { pos: view.pos, arrive: view.vel }, dt);
  expect(forecast.arrived).toBe(true);
  expect(pilot.arrived).toBe(false);
  expect(pilot.ticksLeft).toBeGreaterThan(0);
});
