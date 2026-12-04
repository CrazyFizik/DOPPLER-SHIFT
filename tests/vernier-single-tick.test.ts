import { expect, test } from 'vitest';
import { createFlight } from '../src/sim/flight/installed';
import { createFlightState } from '../src/sim/ship/flightState';
import { VernierFlight } from '../src/sim/flight/installedVernier';
import { SIM_DT } from '../src/sim/clock';
import { atGoal } from '../src/sim/flight/flightPilot';
import { scale, sub, vec } from '../src/sim/vec';
import { eFlightModelId, ePilotKind } from '../src/sim/flight/enums';

for (const pilot of [ePilotKind.Zem, ePilotKind.BangBang] as const) {
  test('M8 ' + pilot + ' certifies the physical mixed-flow endpoint instead of its trapezoidal approximation', () => {
    const ship = createFlightState(eFlightModelId.M8, pilot);
    const flight = ship.flight;
    if (!(flight instanceof VernierFlight)) {
      throw new Error('Missing M8 drive');
    }
    const state = { ...ship.s, heading: 0 };
    const view = flight.view(state);
    const step = flight.propulsion.step(state, {
      accel: vec(view.accel, view.rcsAccel), dampRotation: true,
    }, SIM_DT);
    const exit = step.state.vel;
    const drift = scale(exit, 0.25);
    const goal = { vel: drift, arrive: exit, pos: sub(step.state.pos, scale(drift, SIM_DT)) };
    const midpoint = scale(exit, SIM_DT / 2);
    const falseGoal = { ...goal, pos: sub(midpoint, scale(drift, SIM_DT)) };

    expect(atGoal(flight.view(step.state), { ...falseGoal, pos: midpoint }, SIM_DT)).toBe(false);
    expect(flight.estimate(state, goal, SIM_DT).ticks).toBe(1);
    const live = flight.step(state, goal, SIM_DT);
    expect(atGoal(flight.view(live.state), { ...goal, pos: step.state.pos }, SIM_DT)).toBe(true);
    const retry = createFlight(eFlightModelId.M8, pilot);
    expect(retry.estimate(state, falseGoal, SIM_DT).ticks).toBeGreaterThan(1);
  });
}
