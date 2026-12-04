import { expect, test } from 'vitest';
import { createFlight } from '../src/sim/flight/installed';
import { KESTREL } from '../src/sim/blueprints';
import { SIM_DT } from '../src/sim/clock';
import type { HullState } from '../src/sim/flight/hull';
import { VernierZemPilot } from '../src/sim/flight/vernier/zem';
import { vec } from '../src/sim/vec';
import { eFlightModelId, ePilotKind } from '../src/sim/flight/enums';

function initialState(): HullState {
  return { pos: vec(0, 0), vel: vec(0, 0), heading: 0, angVel: 0,
    propellant: KESTREL.propellantCapacity };
}

for (const model of [eFlightModelId.M7, eFlightModelId.M8] as const) {
  test(model + ' reprices a disturbed RCS reference before issuing an infeasible acceleration', () => {
    const flight = createFlight(model, ePilotKind.Zem);
    const goal = { pos: vec(0.001, 0) };
    let state = flight.step(initialState(), goal, SIM_DT).state;
    const original = flight.estimate(state, goal, SIM_DT);
    state = { ...state, vel: vec(state.vel.x, 0.1) };
    const replacement = flight.withPilot(ePilotKind.Zem).estimate(state, goal, SIM_DT);
    expect(replacement.ticks).toBeGreaterThan(original.ticks);
    expect(flight.estimate(state, goal, SIM_DT)).toEqual(replacement);
    const tick = flight.step(state, goal, SIM_DT);
    expect((flight.pilot as VernierZemPilot).retimes).toBe(1);
    expect(tick.saturation).toBe(0);
  });

  test(model + ' reprices an axial reference when an attitude disturbance removes its thrust bearing', () => {
    const flight = createFlight(model, ePilotKind.Zem);
    const goal = { pos: vec(1, 0) };
    let state = flight.step(initialState(), goal, SIM_DT).state;
    const original = flight.estimate(state, goal, SIM_DT);
    state = { ...state, heading: Math.PI / 2 };
    const replacement = flight.withPilot(ePilotKind.Zem).estimate(state, goal, SIM_DT);
    expect(replacement.ticks).toBeGreaterThan(original.ticks);
    expect(flight.estimate(state, goal, SIM_DT)).toEqual(replacement);
    const tick = flight.step(state, goal, SIM_DT);
    expect((flight.pilot as VernierZemPilot).retimes).toBe(1);
    expect(tick.saturation).toBe(0);
  });

  test(model + ' reprices a dark turn when its remaining phase cannot reach the next burn', () => {
    const flight = createFlight(model, ePilotKind.Zem);
    const goal = { pos: vec(1, 0) };
    const initial = { ...initialState(), heading: Math.PI / 2 };
    let state = flight.step(initial, goal, SIM_DT).state;
    expect(state.vel).toEqual(vec(0, 0));
    state = { ...state, heading: Math.PI, angVel: 0 };
    const replacement = flight.withPilot(ePilotKind.Zem).estimate(state, goal, SIM_DT);
    expect(flight.estimate(state, goal, SIM_DT)).toEqual(replacement);
    const tick = flight.step(state, goal, SIM_DT);
    expect((flight.pilot as VernierZemPilot).retimes).toBe(1);
    expect(tick.saturation).toBe(0);
  });
}
