import { expect, test } from 'vitest';
import { SIM_DT } from '../src/sim/clock';
import { ConstantMassPoint, VariableMassPoint, type VectorState } from '../src/sim/flight/vector/dynamics';
import { VectorZemPilot } from '../src/sim/flight/vector/zem';
import { add, length, scale, sub, vec, type Vec2 } from '../src/sim/vec';

const startVelocity = vec(0.174151, 0.055044);
// Same affine impulse schedule as the historical early window, with SIE endpoint drift.
const target = add(vec(1.029384, 0.311155), scale(sub(vec(0.181573, 0.050274), startVelocity), SIM_DT / 2));
const arrivalVelocity = vec(0.181573, 0.050274);

// Reference solution by summing the velocity and position moments of every tick.
// An affine profile a(k) = a0 + k * slope must meet both moment equations.
function referencePeak(ticks: number, displacement: Vec2, start: Vec2, arrival: Vec2): number {
  let count = 0, indexSum = 0, weightSum = 0, indexWeightSum = 0;
  for (let k = 0; k < ticks; k++) {
    const weight = ticks - k;
    count++;
    indexSum += k;
    weightSum += weight;
    indexWeightSum += k * weight;
  }
  function components(distance: number, initial: number, final: number): [number, number] {
    const dv = (final - initial) / SIM_DT;
    const dx = (distance - initial * ticks * SIM_DT) / (SIM_DT * SIM_DT);
    const slope = (dx - weightSum * dv / count) / (indexWeightSum - weightSum * indexSum / count);
    const first = (dv - slope * indexSum) / count;
    return [first, first + (ticks - 1) * slope];
  }
  const x = components(displacement.x, start.x, arrival.x);
  const y = components(displacement.y, start.y, arrival.y);
  return Math.max(Math.hypot(x[0], y[0]), Math.hypot(x[1], y[1]));
}

const m1 = new ConstantMassPoint({ mass: 1545, thrust: 3500, exhaustVelocity: 35 });
const m2 = new VariableMassPoint({ dryMass: 515, thrust: 3500, exhaustVelocity: 35 });

test('one tick reaches a compatible point and velocity, while a lateral position error takes longer', function () {
  const pilot = new VectorZemPilot();
  const ship = { pos: vec(0, 0), vel: vec(0.17, -0.035), propellant: 1030 };
  const view = { ...ship, accel: m1.accelNow(ship.propellant) };
  const arrival = add(view.vel, vec(view.accel * SIM_DT, 0));
  const goal = { pos: scale(arrival, SIM_DT), arrive: arrival };
  const estimate = pilot.estimate(view, goal, SIM_DT);
  expect(estimate.ticks).toBe(1);
  expect(estimate.deltaV).toBeCloseTo(view.accel * SIM_DT, 14);
  expect(pilot.estimate(view, { ...goal, pos: add(goal.pos, vec(0, 0.0001)) }, SIM_DT).ticks).toBeGreaterThan(1);
  const next = m1.step(ship, pilot.steer(view, goal, SIM_DT), SIM_DT).state;
  pilot.steer({ ...next, accel: m1.accelNow(next.propellant) }, goal, SIM_DT);
  expect(pilot.arrived).toBe(true);
  const excessive = add(view.vel, vec(1.01 * view.accel * SIM_DT, 0));
  const overLimit = { pos: scale(excessive, SIM_DT), arrive: excessive };
  expect(pilot.estimate(view, overLimit, SIM_DT).ticks).toBeGreaterThan(1);
});

test('a two-tick full-thrust push remains flyable after rounding the requested terminal state', function () {
  const pilot = new VectorZemPilot();
  const view = { pos: vec(0, 0), vel: vec(0.174, 0.17), accel: m1.accelNow(1030) };
  const time = 2 * SIM_DT;
  const arrival = add(view.vel, vec(view.accel * time, 0));
  const goal = { pos: add(scale(add(view.vel, arrival), time / 2), scale(sub(arrival, view.vel), SIM_DT / 2)), arrive: arrival };
  expect(pilot.estimate(view, goal, SIM_DT).ticks).toBe(2);
});

test('an independent enumeration finds a single early tick before another infeasible interval', function () {
  const windows: number[] = [];
  for (let n = 2; n <= 400; n++) {
    if (referencePeak(n, target, startVelocity, arrivalVelocity) <= 3.5 / 1545) {
      windows.push(n);
    }
  }
  expect(windows).toEqual([346]);
});

test.each([
  { name: 'M1', model: m1 },
  { name: 'M2', model: m2 },
])('flies the 5.77-second window on $name and pays for its burns', function ({ name, model }) {
  let ship: VectorState = { pos: vec(0, 0), vel: startVelocity, propellant: 1030 };
  const goal = { pos: target, arrive: arrivalVelocity };
  const pilot = new VectorZemPilot();
  const estimate = pilot.estimate({ ...ship, accel: model.accelNow(ship.propellant) }, goal, SIM_DT);
  expect(estimate.ticks).toBe(346);
  let deltaV = 0;
  let expectedFuel = 0;
  for (let tick = 0; tick < estimate.ticks; tick++) {
    const command = pilot.steer({ ...ship, accel: model.accelNow(ship.propellant) }, goal, SIM_DT);
    expect(pilot.arrived).toBe(false);
    expectedFuel += model.massOf(ship.propellant) * length(command.accel) * SIM_DT / 35;
    const next = model.step(ship, command, SIM_DT).state;
    deltaV += length(sub(next.vel, ship.vel));
    ship = next;
  }
  pilot.steer({ ...ship, accel: model.accelNow(ship.propellant) }, goal, SIM_DT);
  expect(pilot.arrived).toBe(true);
  expect(pilot.retimes).toBe(0);
  expect(length(sub(ship.pos, target))).toBeLessThan(2e-7);
  expect(length(sub(ship.vel, arrivalVelocity))).toBeLessThan(4e-8);
  expect(deltaV).toBeCloseTo(0.01008379457, 8);
  expect(estimate.deltaV).toBeCloseTo(deltaV, 5);
  if (name === 'M1') expect(expectedFuel).toBeCloseTo(1545 * deltaV / 35, 10);
  expect(1030 - ship.propellant).toBeCloseTo(expectedFuel, 8);
});

test('the search matches whole-tick enumeration for different directions and thrust limits', function () {
  const pilot = new VectorZemPilot();
  const zero = vec(0, 0);
  const displacements = [vec(0.000015, 0), vec(-0.000024, 0.000016), vec(0.00016, -0.0001)];
  const velocities = [zero, vec(0.0004, 0.0001), vec(-0.0001, 0.0003)];
  for (const r of displacements) {
    for (const w of velocities) {
      for (const u of velocities) {
        for (const accel of [0.001, 0.004, 0.02]) {
          let first = 2;
          while (referencePeak(first, r, w, u) > accel) {
            first++;
          }
          expect(pilot.estimate({ pos: zero, vel: w, accel }, { pos: r, arrive: u }, SIM_DT).ticks).toBe(first);
        }
      }
    }
  }
});

test('a clone follows a moving point and recovers from a knock in its own flight', function () {
  let ship: VectorState = { pos: vec(0, 0), vel: startVelocity, propellant: 1030 };
  const pilot = new VectorZemPilot();
  const drift = vec(0.02, -0.035);
  const goal = { pos: target, vel: drift, arrive: add(arrivalVelocity, drift) };
  ship.vel = add(ship.vel, drift);
  let tick = 0;
  function advance(flight: VectorZemPilot, state: VectorState): VectorState {
    const moved = { ...goal, pos: add(goal.pos, scale(drift, tick * SIM_DT)) };
    const command = flight.steer({ ...state, accel: m1.accelNow(state.propellant) }, moved, SIM_DT);
    return m1.step(state, command, SIM_DT).state;
  }
  for (; tick < 100; tick++) {
    ship = advance(pilot, ship);
  }
  const copy = pilot.clone();
  let copyShip = ship;
  for (; tick < 150; tick++) {
    ship = advance(pilot, ship);
    copyShip = advance(copy, copyShip);
  }
  expect(copyShip).toEqual(ship);
  copyShip = { ...copyShip, vel: add(copyShip.vel, vec(0.0007, -0.0007)) };
  let nominalArrival = 0;
  for (; tick < 35000; tick++) {
    if (!pilot.arrived) {
      ship = advance(pilot, ship);
      if (pilot.arrived) {
        nominalArrival = tick;
      }
    }
    copyShip = advance(copy, copyShip);
    if (copy.arrived) {
      break;
    }
  }
  expect(nominalArrival).toBe(346);
  expect(copy.arrived).toBe(true);
});
