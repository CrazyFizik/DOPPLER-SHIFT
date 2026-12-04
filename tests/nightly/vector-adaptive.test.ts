import { expect, test } from 'vitest';
import { SIM_DT } from '../../src/sim/clock';
import type { VectorView } from '../../src/sim/flight/flightPilot';
import { rocketBrakingDistance } from '../../src/sim/flight/rocketBrake';
import { VectorBangBangPilot } from '../../src/sim/flight/vector/bangBang';
import { ConstantMassPoint, VariableMassPoint, type VectorState } from '../../src/sim/flight/vector/dynamics';
import { VectorZemPilot } from '../../src/sim/flight/vector/zem';
import { length, sub, vec } from '../../src/sim/vec';

const drive = { thrust: 3500, exhaustVelocity: 35 };
const fullTank = 1030;
const destination = { pos: vec(1000, 0) };

function observe(model: ConstantMassPoint | VariableMassPoint, state: VectorState): VectorView {
  const view: VectorView = { ...state, accel: model.accelNow(state.propellant) };
  if (model instanceof VariableMassPoint) {
    view.exhaustVelocity = drive.exhaustVelocity;
    view.availableDeltaV = model.deltaVLeft(state.propellant);
  }
  return view;
}

function fly(model: ConstantMassPoint | VariableMassPoint, pilot: VectorZemPilot | VectorBangBangPilot) {
  let state = { pos: vec(0, 0), vel: vec(0, 0), propellant: fullTank };
  const start = observe(model, state);
  const initialTicks = pilot.estimate(start, destination, SIM_DT).ticks;
  let deadline = initialTicks;
  let earlier = 0;
  let peak = 0;
  for (let tick = 0; tick <= initialTicks; tick++) {
    const command = pilot.steer(observe(model, state), destination, SIM_DT);
    if (pilot.arrived) {
      expect(length(sub(state.pos, destination.pos))).toBeLessThan(0.0002);
      expect(length(state.vel)).toBeLessThan(1e-8);
      return { tick, earlier, peak, initialTicks };
    }
    const nextDeadline = tick + 1 + pilot.ticksLeft;
    if (nextDeadline < deadline) {
      earlier++;
    }
    deadline = nextDeadline;
    const next = model.step(state, command, SIM_DT).state;
    peak = Math.max(peak, length(sub(next.vel, state.vel)) / SIM_DT);
    state = next;
  }
  throw new Error('The ship missed its original deadline.');
}

const vectorPilots = [ { Pilot: VectorZemPilot }, { Pilot: VectorBangBangPilot } ];

test.each(vectorPilots)('$Pilot.name brings arrival forward during fuel consumption', function ({ Pilot }) {
  const m1 = new ConstantMassPoint({ ...drive, mass: 1545 });
  const m2 = new VariableMassPoint({ ...drive, dryMass: 515 });
  const constant = fly(m1, new Pilot());
  const variable = fly(m2, new Pilot());

  expect(variable.initialTicks).toBe(constant.initialTicks);
  expect(constant.earlier).toBe(0);
  expect(constant.tick).toBe(constant.initialTicks);
  expect(variable.earlier).toBeGreaterThan(1);
  expect(variable.peak).toBeGreaterThan(m2.accelNow(fullTank));
  expect(variable.tick).toBeLessThan(constant.tick);
});

test.each([
  { Pilot: VectorZemPilot, fuel: 14.859 },
  { Pilot: VectorBangBangPilot, fuel: 24.2624 },
])('a faster $Pilot.name transfer must still have enough fuel to brake', function ({ Pilot, fuel }) {
  // These tanks fund a 100 km transfer with about one kilogram to spare. Accelerating
  // whenever thrust alone permits an earlier deadline strands both ships before the point.
  const m2 = new VariableMassPoint({ ...drive, dryMass: 515 });
  const pilot = new Pilot();
  let state = { pos: vec(0, 0), vel: vec(0, 0), propellant: fuel };
  const goal = { pos: vec(100, 0) };
  const initial = pilot.estimate(observe(m2, state), goal, SIM_DT);
  expect(initial.deltaV).toBeLessThanOrEqual(m2.deltaVLeft(fuel));
  for (let tick = 0; tick <= initial.ticks; tick++) {
    const command = pilot.steer(observe(m2, state), goal, SIM_DT);
    if (pilot.arrived) {
      break;
    }
    state = m2.step(state, command, SIM_DT).state;
  }
  expect(pilot.arrived).toBe(true);
  expect(length(sub(state.pos, goal.pos))).toBeLessThan(0.00002);
  expect(length(state.vel)).toBeLessThan(1e-8);
  expect(state.propellant).toBeGreaterThan(0);
  expect(state.propellant).toBeLessThan(0.002);
});

test.each(vectorPilots)('$Pilot.name distinguishes an exactly funded STOP from a one-kilogram shortfall', function ({ Pilot }) {
  const model = new VariableMassPoint({ ...drive, dryMass: 515 });
  // Equal SIE impulses: m_N = m_0 (1 - speed/(N Ve))^N; entry thrust needs N=9085.
  const exactFuel = 515 * Math.expm1(-9085 * Math.log1p(-1 / (9085 * drive.exhaustVelocity)));
  for (const missingFuel of [0, 0.001]) {
    const pilot = new Pilot();
    let state = { pos: vec(0, 0), vel: vec(1, 0), propellant: exactFuel - missingFuel };
    const distance = rocketBrakingDistance(1, model.accelNow(state.propellant), drive.exhaustVelocity, 0, SIM_DT);
    const goal = { pos: vec(distance, 0) };
    const quote = pilot.estimate(observe(model, state), goal, SIM_DT);
    expect(Number.isFinite(quote.ticks)).toBe(missingFuel === 0);
    // Best-effort propagation has a physical burn duration even without a certified ETA.
    const ticks = Math.ceil(1 / (model.accelNow(state.propellant) * SIM_DT));
    for (let tick = 0; tick < ticks; tick++) {
      const command = pilot.steer(observe(model, state), goal, SIM_DT);
      state = model.step(state, command, SIM_DT).state;
    }
    const final = observe(model, state);
    expect(final.availableDeltaV).toBe(0);
    expect(pilot.hasArrived(final, goal, SIM_DT)).toBe(missingFuel === 0);
    const forecast = pilot.clone();
    forecast.steer(final, goal, SIM_DT);
    pilot.steer(final, goal, SIM_DT);
    expect(pilot.arrived).toBe(missingFuel === 0);
    expect(forecast.arrived).toBe(pilot.arrived);
  }
});
