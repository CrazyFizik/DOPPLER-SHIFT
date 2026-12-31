import { expect, test } from 'vitest';
import { createFlight } from '../../src/sim/flight/installed';
import { KESTREL, SHIPS, specFromBlueprint } from '../../src/sim/blueprints';
import { createFlightState, goToPoint, setFlightStep, stepFlightState } from '../../src/sim/ship/flightState';
import { SIM_DT } from '../../src/sim/clock';
import type { HullState } from '../../src/sim/flight/hull';
import { atGoal, goalFrame, tolerances, type Goal } from '../../src/sim/flight/flightPilot';
import { createRng } from '../../src/sim/rng';
import { add, fromAngle, length, scale, sub, vec, type Vec2 } from '../../src/sim/vec';
import { eFlightModelId, ePilotKind } from '../../src/sim/flight/enums';
import { CRUISE_DISTANCE_km, orderSpeedLimit } from '../../src/sim/flight/speedLimit';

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

test.each(models)('Reactive Pilot on %s settles both axes and stays at rest after an uncapped oblique approach', model =>
{
  for (const [hull, distance, angle, forward, lateral, dt] of [
    [SHIPS.burevestnik, 1, 0, 0.002, -0.001, 1],
    [SHIPS.herald, 300, Math.PI / 6, 0, 0.08, 1],
    [SHIPS.herald, 300, Math.PI / 6, 0, 0.08, SIM_DT],
  ] as const)
  {
    const ship = createFlightState(model, ePilotKind.Reactive, undefined, hull);
    setFlightStep(ship, dt);
    ship.s.pos = fromAngle(angle, -distance);
    ship.s.vel = add(fromAngle(angle, forward), fromAngle(angle + Math.PI / 2, lateral));
    ship.s.heading = angle + 35 * Math.PI / 180;
    const point = vec(0, 0);
    goToPoint(ship, point);
    for (let tick = 0; tick < 6_000 / dt && !ship.flight.pilot.arrived; tick++) stepFlightState(ship);
    expect(ship.flight.pilot.arrived, hull.name).toBe(true);
    expect(atGoal(ship.flight.view(ship.s), { pos: point }, ship.dt)).toBe(true);
    const position = ship.s.pos;
    for (let tick = 0; tick < 300 / dt; tick++) stepFlightState(ship);
    expect(ship.s.pos).toEqual(position);
    expect(ship.s.vel).toEqual(vec(0, 0));
    expect(ship.flight.pilot.arrived).toBe(true);
  }
});

test.each([eFlightModelId.M7, eFlightModelId.M8])('%s Reactive settles its pointing after a diversion at cruise speed', model =>
{
    const hull = SHIPS.burevestnik;
    const rate = specFromBlueprint(hull).maxAngRate;
    for (const dt of [1, SIM_DT])
    {
        const ship = createFlightState(model, ePilotKind.Reactive, undefined, hull);
        setFlightStep(ship, dt);
        ship.s.propellant *= 0.8;
        ship.s.heading = 0;
        const limit = orderSpeedLimit(ship.flight.view(ship.s).accel, undefined, CRUISE_DISTANCE_km);
        ship.s.vel = vec(0.96 * limit, 0);
        const point = fromAngle(97 * Math.PI / 180, 2_600);
        goToPoint(ship, point, limit);
        let angularImpulse = 0;
        for (let tick = 0; tick < 3_000 / dt && !ship.flight.pilot.arrived; tick++)
        {
            const before = ship.s.angVel;
            stepFlightState(ship);
            angularImpulse += Math.abs(ship.s.angVel - before);
        }
        expect(ship.flight.pilot.arrived).toBe(true);
        expect(atGoal(ship.flight.view(ship.s), { pos: point }, dt)).toBe(true);
        // Each rest-to-rest slew needs at most two rate changes of full
        // magnitude. Allow entry, braking and one complete correction.
        // Repeatedly accelerating and arresting the nose also costs fuel
        // when the angle per tick is tiny at the finer step.
        expect(angularImpulse).toBeLessThanOrEqual(3 * 2 * rate);
    }
});

test.each([eFlightModelId.M7, eFlightModelId.M8])('%s reserves time for lateral braking on an oblique approach', model =>
{
  for (const [distance, forward, lateral, heading] of [[2_200, 0.5, 0.5, 90], [3_500, 1, 1, -90]])
  {
    const ship = createFlightState(model, ePilotKind.Reactive, undefined, SHIPS.herald);
    setFlightStep(ship, 1);
    ship.s.heading = heading * Math.PI / 180;
    ship.s.vel = vec(forward, lateral);
    const point = vec(distance, 0);
    goToPoint(ship, point);
    let farthest = 0;
    for (let i = 0; i < 3_000 && !ship.flight.pilot.arrived; i++)
    {
      stepFlightState(ship);
      farthest = Math.max(farthest, ship.s.pos.x);
    }
    const view = ship.flight.view(ship.s);
    expect(farthest - distance).toBeLessThanOrEqual(tolerances(view, { pos: point }, ship.dt).pos);
    expect(ship.flight.pilot.arrived).toBe(true);
    expect(atGoal(view, { pos: point }, ship.dt)).toBe(true);
  }
});
