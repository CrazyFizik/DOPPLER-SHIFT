import { expect, test } from 'vitest';
import { KESTREL } from '../src/sim/blueprints';
import { SIM_DT as dt } from '../src/sim/clock';
import { atGoal, ZERO, type Goal, type VectorView } from '../src/sim/flight/flightPilot';
import { ConstantMassPoint, VariableMassPoint } from '../src/sim/flight/vector/dynamics';
import { VectorReactivePilot } from '../src/sim/flight/vector/reactive';
import { add, dot, length, normalize, scale, sub, vec } from '../src/sim/vec';

const A = vec(-86, -88), B = vec(151, -74), AB = sub(B, A);

test('vector pilot derives its pass speeds from geometry and thrust at leg entry', () => {
  const pilot = new VectorReactivePilot();
  const incoming = vec(100, 0), a = 0.0025;
  expect(length(pilot.routeVelocity(incoming, vec(100, 0), a))).toBeCloseTo(0.5);
  expect(length(pilot.routeVelocity(incoming, vec(0, 25), a))).toBeCloseTo(0.25 / Math.SQRT2);
  expect(pilot.routeVelocity(incoming, vec(-200, 0), a)).toEqual(ZERO);
  expect(pilot.routeVelocity(incoming, ZERO, a)).toEqual(ZERO);
});

test('handoff uses relative radial speed and the discrete SIE braking gate', () => {
  const pilot = new VectorReactivePilot();
  const step = 0.25;
  const goal = { pos: vec(0.16, 0), vel: vec(0.5, 0), arrive: vec(0.6, 0), via: true };
  const view = { pos: ZERO, vel: vec(1.2, 0), accel: 1 };
  // Relative speed .7 becomes .45, .2, 0 under two full kicks and a final fractional kick.
  // Velocity-first drift is (.45 + .2)*.25 = .1625, rather than the continuous .245.
  for (const current of [view, { ...view, exhaustVelocity: 0.2 }]) {
    expect(pilot.hasArrived(current, goal, step)).toBe(true);
    expect(pilot.hasArrived(current, { ...goal, pos: vec(0.17, 0) }, step)).toBe(false);
    expect(pilot.hasArrived({ ...current, vel: vec(0.5, 1) }, goal, step)).toBe(false);
    expect(pilot.hasArrived({ ...current, vel: ZERO }, goal, step)).toBe(false);
  }
});

test('SIE can cancel a funded relative velocity on the current point in one tick', () => {
  for (const plant of [
    new ConstantMassPoint({ thrust: 4000, exhaustVelocity: 2, mass: 4 }),
    new VariableMassPoint({ thrust: 4000, exhaustVelocity: 2, dryMass: 3 }),
  ]) {
    const pilot = new VectorReactivePilot();
    const step = 0.25;
    const state = { pos: vec(2, -1), vel: vec(0.3, -0.4), propellant: 1 };
    const goal = { pos: state.pos, vel: vec(0.2, -0.3) };
    const view: VectorView = { ...state, accel: plant.accelNow(state.propellant) };
    if (plant instanceof VariableMassPoint) {
      view.exhaustVelocity = plant.exhaustVelocity;
      view.availableDeltaV = plant.deltaVLeft(state.propellant);
    }
    const command = pilot.steer(view, goal, step);
    const next = plant.step(state, command, step).state;
    const movedGoal = { ...goal, pos: add(goal.pos, scale(goal.vel, step)) };
    expect(atGoal({ ...next, accel: plant.accelNow(next.propellant) }, movedGoal, step)).toBe(true);
    expect(next.propellant).toBeGreaterThan(0);
  }
});

for (const model of ['M1', 'M2']) {
  test.each(['STOP', 'COURSE'])(model + ' rounds A on its measured braking gate and holds %s', mode => {
    const drive = { thrust: KESTREL.maxThrust, exhaustVelocity: KESTREL.exhaustVelocity };
    const plant = model === 'M1'
      ? new ConstantMassPoint({ ...drive, mass: KESTREL.dryMass + KESTREL.propellantCapacity })
      : new VariableMassPoint({ ...drive, dryMass: KESTREL.dryMass });
    const pilot = new VectorReactivePilot();
    let state = { pos: ZERO, vel: ZERO, propellant: KESTREL.propellantCapacity };
    const initialAcceleration = plant.accelNow(state.propellant);
    const via = { pos: A, arrive: pilot.routeVelocity(A, AB, initialAcceleration), via: true };
    let goal: Goal = via;
    let nearest = Infinity, handoff = 0, gateSpeed = 0, held = 0;
    let exitPosition = ZERO, exitFuel = 0;
    for (let tick = 0; tick < 150_000; tick++) {
      const view: VectorView = { ...state, accel: plant.accelNow(state.propellant) };
      if (plant instanceof VariableMassPoint) {
        view.exhaustVelocity = plant.exhaustVelocity;
        view.availableDeltaV = plant.deltaVLeft(state.propellant);
      }
      const range = length(sub(A, state.pos));
      nearest = Math.min(nearest, range);
      if (goal === via && pilot.hasArrived(view, via, dt)) {
        handoff = range;
        gateSpeed = length(state.vel);
        goal = { pos: B, arrive: mode === 'STOP' ? ZERO : pilot.routeVelocity(AB, undefined, view.accel) };
      }
      const command = pilot.steer(view, goal, dt);
      if (goal !== via && pilot.arrived) {
        if (!held) {
          exitPosition = state.pos;
          exitFuel = state.propellant;
          if (mode === 'STOP') expect(atGoal(view, goal, dt)).toBe(true);
          else expect(dot(sub(B, state.pos), AB)).toBeGreaterThan(0);
        }
        held++;
        if (held === 1) expect(command.accel).toEqual(ZERO);
      }
      state = plant.step(state, command, dt).state;
      if (mode === 'STOP' && held >= 120) break;
      if (mode === 'COURSE' && held && dot(sub(state.pos, B), normalize(AB)) >= 50) break;
    }
    expect(handoff).toBeGreaterThan(6);
    expect(handoff).toBeLessThan(9);
    expect(Math.abs(gateSpeed - length(via.arrive))).toBeLessThan(2 * initialAcceleration * dt);
    expect(nearest).toBeGreaterThan(1);
    expect(nearest).toBeLessThan(3);
    if (mode === 'STOP') expect(held).toBe(120);
    else expect(dot(sub(state.pos, B), normalize(AB))).toBeGreaterThanOrEqual(50);
    expect(state.propellant).toBe(exitFuel);
    expect(length(sub(state.pos, add(exitPosition, scale(goal.arrive!, held * dt))))).toBeLessThan(1e-6);
    expect(dot(state.vel, normalize(AB))).toBeCloseTo(length(goal.arrive!), 7);
    if (model === 'M2') expect(plant.accelNow(state.propellant)).toBeGreaterThan(initialAcceleration);
  });
}
