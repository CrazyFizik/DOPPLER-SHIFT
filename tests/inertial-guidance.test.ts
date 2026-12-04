import { KESTREL } from '../src/sim/blueprints';
import { HYDROGEN_REFERENCE_BLUEPRINT } from './fixtures/referenceHulls';
import { expect, test } from 'vitest';
import { createFlight, InertialFlight } from '../src/sim/flight/installed';
import { SIM_DT } from '../src/sim/clock';
import { atGoal } from '../src/sim/flight/flightPilot';
import { length, sub, vec } from '../src/sim/vec';
import { eFlightModelId, ePilotKind } from '../src/sim/flight/enums';

test.each([eFlightModelId.M5, eFlightModelId.M6] as const)('%s ZEM prices and executes one attainable axial tick', model => {
  const flight = createFlight(model, ePilotKind.Zem);
  if (!(flight instanceof InertialFlight)) throw new Error('expected an inertial hull');
  const state = { pos: vec(0, 0), vel: vec(0, 0), heading: 0, angVel: 0, propellant: KESTREL.propellantCapacity };
  // Use the hull as an independent oracle: M6's finite burn has a different displacement.
  const direct = flight.propulsion.step(state, { accel: vec(0.002, 0) }, SIM_DT).state;
  const goal = { pos: direct.pos, arrive: direct.vel };
  expect(flight.estimate(state, goal, SIM_DT).ticks).toBe(1);
  const actual = flight.step(state, goal, SIM_DT).state;
  expect(atGoal(flight.view(actual), goal, SIM_DT)).toBe(true);
  expect(actual.propellant).toBeCloseTo(direct.propellant, 12);
  expect(flight.estimate({ ...state, heading: Math.PI / 2 }, goal, SIM_DT).ticks).not.toBe(1);
  expect(flight.estimate(state, { ...goal, pos: vec(goal.pos.x * 2, 0) }, SIM_DT).ticks).not.toBe(1);
});

// These two adaptive-guidance regressions were calibrated on the 35 km/s hydrogen hull:
// 515 t dry, 720 t departure load and its original inertia geometry. The current NSWR
// loses much less mass on this 100 km leg, so its peak need not exceed departure authority.
const hydrogenGuidanceBlueprint = {
  ...HYDROGEN_REFERENCE_BLUEPRINT,
  propellant: { ...HYDROGEN_REFERENCE_BLUEPRINT.propellant, capacity_t: 720 },
};

function flyToRest(model: eFlightModelId.M5 | eFlightModelId.M6, propellant: number) {
  const flight = createFlight(model, ePilotKind.Zem, undefined, 1, 1, hydrogenGuidanceBlueprint);
  let state = { pos: vec(0, 0), vel: vec(0, 0), heading: Math.PI / 2, angVel: 0, propellant };
  const goal = { pos: vec(100, 0), arrive: vec(0, 0) };
  const departure = flight.estimate(state, goal, SIM_DT);
  const departureAuthority = flight.propulsion.accelNow(propellant);
  let firstAdvance = Infinity;
  let lastAdvance = -Infinity;
  let maxDelivered = 0;
  for (let tick = 0; tick <= departure.ticks; tick++) {
    const previous = flight.pilot.ticksLeft;
    const next = flight.step(state, goal, SIM_DT);
    if (flight.pilot.arrived) {
      const view = { ...state, accel: flight.propulsion.accelNow(state.propellant) };
      expect(atGoal(view, goal, SIM_DT)).toBe(true);
      return { tick, departure, departureAuthority, firstAdvance, lastAdvance, maxDelivered, state };
    }
    if (tick > 0 && flight.pilot.ticksLeft < previous - 1) {
      firstAdvance = Math.min(firstAdvance, tick);
      lastAdvance = tick;
    }
    maxDelivered = Math.max(maxDelivered, length(sub(next.state.vel, state.vel)) / SIM_DT);
    state = next.state;
  }
  throw new Error(`${model} missed its departure ETA`);
}

test('historical 35 km/s M6 advances the wet departure during both burns and delivers its gained acceleration', function () {
  const fixed = flyToRest(eFlightModelId.M5, hydrogenGuidanceBlueprint.propellant.capacity_t);
  const variable = flyToRest(eFlightModelId.M6, hydrogenGuidanceBlueprint.propellant.capacity_t);
  expect(fixed.departure.ticks).toBe(variable.departure.ticks);
  expect(fixed.tick).toBe(fixed.departure.ticks);
  expect(fixed.firstAdvance).toBe(Infinity);
  expect(fixed.maxDelivered).toBeLessThanOrEqual(fixed.departureAuthority);
  expect(variable.maxDelivered).toBeGreaterThan(variable.departureAuthority);
  expect(variable.firstAdvance).toBeLessThan(variable.tick / 2);
  expect(variable.lastAdvance).toBeGreaterThan(variable.tick / 2);
  expect(variable.tick).toBeLessThan(fixed.tick);
});

test('historical 35 km/s M6 keeps a barely funded arrival executable while taking earlier feasible ticks', function () {
  // At 14.7 t the frozen departure profile fits the tank, while the fastest unfunded
  // remaining profiles would run the main engine dry before the end of the second burn.
  const fuel = 14.7;
  const result = flyToRest(eFlightModelId.M6, fuel);
  const flight = createFlight(eFlightModelId.M6, ePilotKind.Zem, undefined, 1, 1, hydrogenGuidanceBlueprint);
  expect(result.departure.deltaV).toBeLessThan(flight.propulsion.deltaVLeft(fuel));
  expect(result.tick).toBeLessThan(result.departure.ticks);
  expect(result.state.propellant).toBeGreaterThan(0);
});
