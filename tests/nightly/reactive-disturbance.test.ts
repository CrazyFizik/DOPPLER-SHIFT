import { expect, test } from 'vitest';
import { createFlight } from '../../src/sim/flight/installed';
import { KESTREL } from '../../src/sim/blueprints';
import { SIM_DT } from '../../src/sim/clock';
import type { HullState } from '../../src/sim/flight/hull';
import { goalFrame, tolerances, type Goal } from '../../src/sim/flight/flightPilot';
import { createRng } from '../../src/sim/rng';
import { add, length, scale, sub, vec, type Vec2 } from '../../src/sim/vec';
import { eFlightModelId, ePilotKind } from '../../src/sim/flight/enums';

const models: eFlightModelId[] = [eFlightModelId.M1, eFlightModelId.M2, eFlightModelId.M3, eFlightModelId.M4, eFlightModelId.M5, eFlightModelId.M6, eFlightModelId.M7, eFlightModelId.M8];

function orders(n: number, seed: number) {
  const rng = createRng(seed);
  const r = (k: number): number => (rng() - 0.5) * 2 * k;
  return Array.from({ length: n }, (_, i) => {
    const goal: Goal = { pos: vec(r(300), r(300)), vel: vec(0, 0) };
    if (i % 3 === 1) goal.arrive = vec(r(0.4), r(0.4));
    if (i % 3 === 2) goal.vel = goal.arrive = vec(r(0.2), r(0.2));
    const s: HullState = { pos: vec(r(50), r(50)), vel: vec(r(0.5), r(0.5)), heading: r(Math.PI), propellant: KESTREL.propellantCapacity, angVel: 0 };
    return { s, goal };
  });
}

/** Check the actual terminal state and return its tick. */
function fly(model: eFlightModelId, start: HullState, goal: Goal, kick?: { at: number; dv: Vec2 }) {
  const flight = createFlight(model, ePilotKind.Reactive);
  const q = goal.vel ?? vec(0, 0);
  let s = start;
  for (let k = 0; k < 200_000; k++) {
    const now = { ...goal, pos: add(goal.pos, scale(q, k * SIM_DT)) };
    const result = flight.step(s, now, SIM_DT);
    if (flight.pilot.arrived) {
      // STOP and formation slots require a point. Reactive COURSE requires its
      // line and speed, so distance along that line is not an arrival error.
      const tolerance = tolerances(flight.view(s), now, SIM_DT);
      const frame = goalFrame(s, now);
      let positionError = length(frame.r);
      if (!flight.pilot.schedulesArrival && length(frame.u) > 0) {
        positionError = Math.abs(frame.r.x * frame.u.y - frame.r.y * frame.u.x) / length(frame.u);
      }
      expect(positionError, `${model}/reactive position at tick ${k}`).toBeLessThanOrEqual(tolerance.pos);
      expect(length(sub(s.vel, goal.arrive ?? q)), `${model}/reactive velocity at tick ${k}`).toBeLessThanOrEqual(tolerance.vel);
      return k;
    }
    s = kick?.at === k ? { ...result.state, vel: add(result.state.vel, kick.dv) } : result.state;
  }
  throw new Error(`${model}/reactive: no arrival`);
}

test.each(models)('Reactive Pilot on %s recovers from a 1 m/s knock halfway along', (model) => {
  for (const { s, goal } of orders(3, 3)) {
    // Observe an undisturbed flight first. Reactive guidance has no promised
    // arrival time, and its robustness test must not create an ETA requirement.
    const reference = fly(model, s, goal);
    const half = Math.floor(reference / 2);
    fly(model, s, goal, { at: half, dv: vec(0.0007, -0.0007) });
  }
});
