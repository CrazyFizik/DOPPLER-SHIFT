import { expect, test } from 'vitest';
import { createFlight, VernierFlight } from '../src/sim/flight/installed';
import { SIM_DT } from '../src/sim/clock';
import { atGoal } from '../src/sim/flight/flightPilot';
import { ConstantMassVernier, VariableMassVernier } from '../src/sim/flight/vernier/dynamics';
import { VernierZemPilot } from '../src/sim/flight/vernier/zem';
import { vec } from '../src/sim/vec';
import { eFlightModelId, ePilotKind } from '../src/sim/flight/enums';

test.each([eFlightModelId.M7, eFlightModelId.M8] as const)('%s ZEM does not retry a dark slew that the remaining hydrogen cannot start', model => {
  const flight = createFlight(model, ePilotKind.Zem);
  const state = { pos: vec(0, 0), vel: vec(0, 0), heading: Math.PI / 2,
    angVel: 0, propellant: 0.00001 };
  const goal = { pos: vec(2, 1) };
  // The existing actuator reserves enough hydrogen to arrest the next spin.
  // If it refuses this initial slew, the RCS translation alternative must
  // consume the tiny tank rather than repeating the same stationary plan.
  const next = flight.step(state, goal, SIM_DT);
  expect(next.state.propellant).toBe(0);
  expect(next.fuelUsed?.rcsTranslation).toBeGreaterThan(0);
});

for (const model of [eFlightModelId.M7, eFlightModelId.M8] as const) {
  function noJets() {
    const ratings = { ...createFlight(model, ePilotKind.Zem).propulsion.ratings, rcsThrust: 0 };
    let drive;
    if (model === eFlightModelId.M7) {
      drive = new ConstantMassVernier(ratings);
    } else {
      drive = new VariableMassVernier(ratings);
    }
    const flight = new VernierFlight(drive, new VernierZemPilot());
    const state = { pos: vec(0, 0), vel: vec(0, 0), heading: 0, angVel: 0,
      propellant: ratings.propellantCapacity };
    return { flight, state };
  }

  test(model + ' ZEM preserves a feasible fixed-axis flyby when the jet force rating is zero', () => {
    const { flight, state } = noJets();
    const goal = { pos: vec(1, 0), arrive: vec(0.04, 0) };
    const estimate = flight.estimate(state, goal, SIM_DT);
    expect(Number.isFinite(estimate.ticks)).toBe(true);
    let current = state;
    for (let tick = 0; tick < estimate.ticks; tick++) {
      current = flight.step(current, goal, SIM_DT).state;
    }
    expect(atGoal(flight.view(current), goal, SIM_DT)).toBe(true);
  });

  test(model + ' ZEM rejects a sideways slew with zero jet force despite nominal torque', () => {
    const { flight, state } = noJets();
    expect(flight.view(state).angularAccel).toBeGreaterThan(0);
    expect(flight.view(state).rcsAccel).toBe(0);
    const goal = { pos: vec(0, 1), arrive: vec(0, 0.04) };
    expect(flight.estimate(state, goal, SIM_DT).ticks).toBe(Infinity);
  });

  test(model + ' ZEM rejects a spinning hull without jet force despite nominal torque', () => {
    const { flight, state } = noJets();
    const spinning = { ...state, angVel: 0.03 };
    expect(flight.estimate(spinning, { pos: vec(1, 0) }, SIM_DT).ticks).toBe(Infinity);
  });

  test(model + ' ZEM retries an impossible fixed-axis plan after a heading disturbance', () => {
    const { flight, state } = noJets();
    const goal = { pos: vec(0, 1), arrive: vec(0, 0.04) };
    expect(flight.estimate(state, goal, SIM_DT).ticks).toBe(Infinity);
    const held = flight.step(state, goal, SIM_DT).state;
    const turned = { ...held, heading: Math.PI / 2 };
    const fresh = flight.withPilot(ePilotKind.Zem);
    const expected = fresh.estimate(turned, goal, SIM_DT);
    expect(Number.isFinite(expected.ticks)).toBe(true);
    expect(flight.estimate(turned, goal, SIM_DT)).toEqual(expected);
    expect(flight.step(turned, goal, SIM_DT)).toEqual(fresh.step(turned, goal, SIM_DT));
  });
}
