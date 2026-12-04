import { expect, test } from 'vitest';
import { createFlight, InertialFlight } from '../src/sim/flight/installed';
import { SIM_DT } from '../src/sim/clock';
import { attitudeCoastTicks } from '../src/sim/flight/attitude';
import { atGoal, type Goal } from '../src/sim/flight/flightPilot';
import { add, length, scale, sub, vec } from '../src/sim/vec';
import { eFlightModelId, ePilotKind } from '../src/sim/flight/enums';

test.each([eFlightModelId.M5, eFlightModelId.M6] as const)('%s budgets initial counterrotation and the flip; cloning during the slew preserves the plan', function (model) {
  const flight = createFlight(model, ePilotKind.BangBang);
  if (!(flight instanceof InertialFlight)) throw new Error('Expected inertial hull');
  const dt = SIM_DT;
  let state = { pos: vec(0, 0), vel: vec(0, 0), heading: Math.PI / 2, angVel: Math.PI / 30, propellant: 510 };
  const goal = { pos: vec(100, 0) };
  const view = flight.view(state);
  const limits = { rate: view.turnRate, accel: view.angularAccel, positionWeight: 1 };
  // SIE thrust uses the entry bearing, so the final slew interval is still dark.
  const initialTurn = attitudeCoastTicks(state.heading, state.angVel, 0, 0, limits, dt) + 1;
  const flip = attitudeCoastTicks(0, 0, Math.PI, 0, limits, dt) + 1;
  const burn = Math.ceil((Math.hypot(flip, 2 * Math.sqrt(100 / view.accel) / dt) - flip) / 2);
  const estimate = flight.estimate(state, goal, dt);
  expect(estimate.ticks).toBe(initialTurn + 2 * burn + flip);

  let clone: InertialFlight | undefined;
  let firstIgnition = -1;
  let tick = 0;
  let impulse = 0;
  for (; tick <= estimate.ticks; tick++) {
    if (tick === Math.floor(initialTurn / 2)) clone = flight.clone();
    const next = flight.step(state, goal, dt);
    if (clone && tick < Math.floor(initialTurn / 2) + 10) {
      expect(clone.step(state, goal, dt)).toEqual(next);
    }
    if (flight.pilot.arrived) break;
    if (firstIgnition < 0 && next.throttle > 0) firstIgnition = tick;
    impulse += length(sub(next.state.vel, state.vel));
    state = next.state;
  }
  expect(firstIgnition).toBe(initialTurn);
  expect(flight.pilot.arrived).toBe(true);
  expect(atGoal(flight.view(state), goal, dt)).toBe(true);
  if (model === eFlightModelId.M5) {
    expect(tick).toBe(estimate.ticks);
    expect(impulse).toBeCloseTo(estimate.deltaV, 9);
  } else {
    expect(tick).toBeLessThan(estimate.ticks);
  }
});

test.each([eFlightModelId.M5, eFlightModelId.M6] as const)('%s flies an oblique moving pass and a dry flyby', function (model) {
  const dt = SIM_DT;
  const ship = { pos: vec(0, 10), vel: vec(0.1, -0.05), heading: -1.4, angVel: -0.06, propellant: 510 };
  const moving: Goal = { pos: vec(90, 45), vel: vec(0.02, -0.03), arrive: vec(-0.005, 0.12) };
  const dry: Goal = { pos: add(ship.pos, scale(sub(ship.vel, moving.vel!), dt * 12)), vel: moving.vel, arrive: ship.vel };
  for (const goal of [moving, dry]) {
    const flight = createFlight(model, ePilotKind.BangBang);
    let state = { ...ship };
    if (goal === dry) state.propellant = 0;
    const estimate = flight.estimate(state, goal, dt);
    if (goal === dry) expect(estimate).toEqual({ ticks: 12, deltaV: 0 });
    for (let tick = 0; tick <= estimate.ticks; tick++) {
      const current = { ...goal, pos: add(goal.pos, scale(goal.vel!, tick * dt)) };
      const next = flight.step(state, current, dt);
      if (flight.pilot.arrived) {
        expect(atGoal(flight.view(state), current, dt)).toBe(true);
        break;
      }
      state = next.state;
    }
    expect(flight.pilot.arrived).toBe(true);
  }
});
