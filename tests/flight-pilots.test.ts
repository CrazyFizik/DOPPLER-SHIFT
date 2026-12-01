import { expect, test } from 'vitest';
import { createFlight, PILOT_KINDS, type FlightModelId } from '../src/sim/flight/installed';
import { KESTREL } from '../src/sim/blueprints';
import { SIM_DT } from '../src/sim/clock';
import type { HullState } from '../src/sim/flight/hull';
import { atGoal, copyGoal, FLOAT32_EPSILON, goalFrame, sameGoal, tolerances, type Goal, type PilotKind } from '../src/sim/flight/flightPilot';
import { createRng } from '../src/sim/rng';
import { add, length, scale, sub, vec, wrapAngle, type Vec2 } from '../src/sim/vec';

const dt = SIM_DT;
test('goal identity includes the waypoint completion mode', () => {
  const endpoint = { pos: vec(1, 0), arrive: vec(0.1, 0) };
  const via = { ...endpoint, via: true };
  expect(sameGoal(copyGoal(via), endpoint, 0)).toBe(false);
  expect(sameGoal(endpoint, via, 0)).toBe(false);
  expect(sameGoal(copyGoal(via), via, 0)).toBe(true);
  expect(sameGoal(endpoint, { ...endpoint, via: false }, 0)).toBe(true);
});
const hulls: FlightModelId[] = ['m1', 'm2', 'm3', 'm4', 'm5', 'm6'];

interface Flight { ticks: number; s: HullState; turned: number; deltaV: number; retimes: number }

/** Fly one goal (moving with its velocity) until the pilot reports arrival. */
function fly(model: FlightModelId, kind: PilotKind, s: HullState, goal: Goal, kick?: { at: number; dv: Vec2 }): Flight {
  const flight = createFlight(model, kind);
  const q = goal.vel ?? vec(0, 0);
  let turned = 0, deltaV = 0;
  for (let k = 0; k < 400_000; k++) {
    const now = { ...goal, pos: add(goal.pos, scale(q, k * dt)) };
    const next = flight.step(s, now, dt).state;
    if (flight.pilot.arrived) {
      // Verify the law's task independently: a scheduled endpoint or a reactive
      // course line. Both require the requested velocity; a stop also requires position.
      const tolerance = tolerances(flight.view(s), now, dt);
      const frame = goalFrame(s, now);
      let positionError = length(frame.r);
      if (!flight.pilot.schedulesArrival && length(frame.u) > 0) {
        positionError = Math.abs(frame.r.x * frame.u.y - frame.r.y * frame.u.x) / length(frame.u);
      }
      expect(positionError, `${model}/${kind} position at tick ${k}`).toBeLessThanOrEqual(tolerance.pos);
      expect(length(sub(s.vel, goal.arrive ?? q)), `${model}/${kind} velocity at tick ${k}`).toBeLessThanOrEqual(tolerance.vel);
      let retimes = 0;
      if (flight.pilot.kind === 'zem') {
        retimes = flight.pilot.retimes;
      }
      return { ticks: k, s, turned, deltaV, retimes };
    }
    turned += Math.abs(wrapAngle(next.heading - s.heading));
    deltaV += length(sub(next.vel, s.vel));
    s = kick?.at === k ? { ...next, vel: add(next.vel, kick.dv) } : next;
  }
  throw new Error(`${model}/${kind}: no arrival`);
}

const start = (pos: Vec2, vel: Vec2, heading = Math.PI / 2): HullState => ({ pos, vel, heading, propellant: KESTREL.propellantCapacity, angVel: 0 });

function randomCases(n: number, seed: number, far = 0) {
  const rng = createRng(seed);
  const r = (k: number): number => (rng() - 0.5) * 2 * k;
  return Array.from({ length: n }, (_, i) => {
    const o = vec(r(far), r(far));
    const goal: Goal = { pos: add(o, vec(r(300), r(300))), vel: vec(0, 0) };
    if (i % 3 === 1) goal.arrive = vec(r(0.4), r(0.4));
    if (i % 3 === 2) goal.vel = goal.arrive = vec(r(0.2), r(0.2));
    return { s: start(add(o, vec(r(50), r(50))), vec(r(0.5), r(0.5)), r(Math.PI)), goal };
  });
}

test.each(hulls)('ZEM/ZEV flies stops, pass velocities and moving formation slots on %s', (model) => {
  for (const { s, goal } of randomCases(12, 7)) {
    const f = fly(model, 'zem', s, goal);
    expect(f.retimes).toBe(0);
  }
});

test.each(['m1', 'm2'] as const)('bang-bang flies the same orders on the vector hull %s', (model) => {
  for (const { s, goal } of randomCases(12, 7)) fly(model, 'bangBang', s, goal);
});

test.each(['m5', 'm6'] as const)('%s bang-bang stops on the first approach to a point 98 km ahead', function (model) {
  const heading = (90 - 11) * Math.PI / 180;
  const axis = vec(Math.cos(heading), Math.sin(heading));
  const goal = { pos: scale(axis, 98) };
  const flight = createFlight(model, 'bangBang');
  let state = start(vec(0, 0), scale(axis, 0.329), heading);
  state.propellant = 1530.6 - KESTREL.dryMass;
  const estimate = flight.estimate(state, goal, dt);
  const tolerance = tolerances(flight.view(state), goal, dt);
  let farthest = 0;
  let turningTicks = 0;
  for (let tick = 0; tick <= estimate.ticks; tick++) {
    const next = flight.step(state, goal, dt);
    if (flight.pilot.arrived) break;
    if (next.throttle === 0 && next.state.angVel !== 0) turningTicks++;
    state = next.state;
    farthest = Math.max(farthest, axis.x * state.pos.x + axis.y * state.pos.y);
  }
  expect(turningTicks).toBeGreaterThan(0);
  expect(flight.pilot.arrived).toBe(true);
  expect(farthest - 98).toBeLessThanOrEqual(tolerance.pos);
  expect(length(sub(state.pos, goal.pos))).toBeLessThanOrEqual(tolerance.pos);
  expect(atGoal(flight.view(state), goal, dt)).toBe(true);
});

test.each(['m3', 'm4'] as const)('selecting bang-bang on %s budgets the initial turn and flies the forecast', function (model) {
  const ship = start(vec(0, 0), vec(0, 0), 0);
  const destination = { pos: vec(100, 0) };
  const flight = createFlight(model, 'zem').withPilot('bangBang');
  const ahead = flight.estimate(ship, destination, dt);
  const behind = flight.estimate({ ...ship, heading: Math.PI }, destination, dt);
  // A 180° turn at 6°/s takes 30 s. Euler thrust starts at the next boundary, after the full slew.
  const halfTurn = Math.round(Math.PI / (KESTREL.maxAngRate * dt));
  expect(behind.ticks - ahead.ticks).toBe(halfTurn);
  expect(behind.deltaV).toBeCloseTo(ahead.deltaV, 10);
  const flown = fly(model, 'bangBang', ship, destination);
  if (model === 'm3') {
    expect(flown.ticks).toBe(ahead.ticks);
    expect(flown.deltaV).toBeCloseTo(ahead.deltaV, 6);
  } else {
    expect(flown.ticks).toBeLessThan(ahead.ticks);
    expect(flown.deltaV).toBeLessThan(flight.propulsion.deltaVLeft(ship.propellant));
  }
  expect(flown.s.pos.x).toBeCloseTo(100, 5);
  expect(length(flown.s.vel)).toBeLessThan(1e-9);
});

test.each(['m5', 'm6'] as const)('the inertial pilot on %s flies the separate early pass window', function (model) {
  const state = start(vec(0, 0), vec(1, 0), 0);
  const goal = { pos: vec(42.2561, 0), arrive: vec(1.0001, 0) };
  const estimate = createFlight(model, 'zem').estimate(state, goal, dt);
  // The old bracket picked tick 160707 (44 min 38 s) for this 42 km pass.
  expect(estimate.ticks).toBe(2517);
  const flown = fly(model, 'zem', state, goal);
  expect(flown.ticks).toBe(estimate.ticks);
  expect(flown.retimes).toBe(0);
  expect(flown.s.pos.x).toBeCloseTo(goal.pos.x, 5);
  expect(flown.s.vel.x).toBeCloseTo(goal.arrive.x, 9);

  // The original regression used a larger speed change at the same point.
  const other = { ...goal, arrive: vec(1.001, 0) };
  const flight = fly(model, 'zem', state, other);
  expect(flight.ticks).toBeLessThanOrEqual(2522);
  expect(atGoal({ ...flight.s, accel: createFlight(model, 'zem').propulsion.accelNow(flight.s.propellant) }, other, dt)).toBe(true);
});

for (const kind of PILOT_KINDS) {
  test.each(hulls)(`a dry %s with ${kind} recognizes ballistic passage or its already acquired course`, function (model) {
    const flight = createFlight(model, kind);
    let state = { ...start(vec(0, 0), vec(1, 0)), propellant: 0 };
    const target = { pos: vec(0.3, 0), vel: vec(0.25, 0), arrive: vec(1, 0) };
    const ticks = 24; // 0.3 km at 0.75 km/s relative speed and 60 Hz.
    let acceptedTick = ticks;
    if (!flight.pilot.schedulesArrival) {
      acceptedTick = 0;
    }
    expect(flight.estimate(state, target, dt)).toEqual({ ticks: acceptedTick, deltaV: 0 });
    for (let tick = 0; tick <= ticks; tick++) {
      const goal = { ...target, pos: add(target.pos, scale(target.vel, tick * dt)) };
      const next = flight.step(state, goal, dt);
      expect(next.throttle).toBe(0);
      expect(flight.pilot.arrived).toBe(tick >= acceptedTick);
      expect(flight.pilot.ticksLeft).toBe(Math.max(0, acceptedTick - tick - 1));
      state = next.state;
    }
  });

  test.each(hulls)(`a dry %s with ${kind} distinguishes point misses from an acquired course`, function (model) {
    const flight = createFlight(model, kind);
    const state = { ...start(vec(0, 0), vec(1, 0)), propellant: 0 };
    for (const goal of [
      { pos: vec(1, 0.01), arrive: vec(1, 0) },
      { pos: vec(-1, 0), arrive: vec(1, 0) },
      { pos: vec(dt / 2, 0), arrive: vec(1, 0) },
      { pos: vec(1, 0), arrive: vec(0, 0) },
    ]) {
      const courseAcquired = !flight.pilot.schedulesArrival && goal.pos.y === 0 && goal.arrive.x === 1;
      let deltaV = Infinity;
      if (courseAcquired) {
        deltaV = 0;
      }
      expect(flight.estimate(state, goal, dt)).toEqual({ ticks: 0, deltaV });
      const next = flight.step(state, goal, dt);
      expect(next.throttle).toBe(0);
      expect(flight.pilot.arrived).toBe(courseAcquired);
      expect(flight.pilot.ticksLeft).toBe(0);
    }
  });
}

test('a dry forecast at large coordinates reports entry into the capture radius', function () {
  const state = { ...start(vec(1e7, 0), vec(1, 0)), propellant: 0 };
  const goal = { pos: vec(1e7 + 5, 0), arrive: vec(1, 0) };
  const estimate = createFlight('m6', 'zem').estimate(state, goal, dt);
  const flight = fly('m6', 'zem', state, goal);
  expect(estimate.deltaV).toBe(0);
  expect(estimate.ticks).toBe(flight.ticks);
  expect(flight.ticks).toBeLessThan(300);
});

test('tolerances are two float32 roundings of the largest magnitude in play', () => {
  const step = Math.SQRT2 * FLOAT32_EPSILON;
  const A = 3.5 / 1545;
  // Far out the coordinates dominate.
  const far = tolerances({ pos: vec(2e7, -3e7), vel: vec(0.1, 0), accel: A }, { pos: vec(2e7, -3e7) }, dt);
  expect(far.pos).toBe(step * 3e7);
  expect(far.vel).toBe(step * 0.1);
  // At rest on the origin, one tick of full thrust sets the scale: A·dt for velocity, A·dt² for position.
  const origin = tolerances({ pos: vec(0, 0), vel: vec(0, 0), accel: A }, { pos: vec(0, 0) }, dt);
  expect(origin.vel / (step * A * dt)).toBeCloseTo(1, 14);
  expect(origin.pos / (step * A * dt * dt)).toBeCloseTo(1, 14);
});

test('far from the origin ZEM/ZEV still arrives within those tolerances', () => {
  for (const { s, goal } of randomCases(6, 11, 2e7)) fly('m4', 'zem', s, goal);
});

test('an arrival state rounded to single precision still counts as arrived', () => {
  for (const { s, goal } of randomCases(6, 5, 1e5)) {
    const { s: end, ticks } = fly('m2', 'zem', s, goal);
    const q = goal.vel ?? vec(0, 0);
    const point = add(goal.pos, scale(q, ticks * dt));
    const f32 = (v: Vec2): Vec2 => vec(Math.fround(v.x), Math.fround(v.y));
    const accel = createFlight('m2', 'zem').propulsion.accelNow(end.propellant);
    expect(atGoal({ pos: f32(end.pos), vel: f32(end.vel), accel }, { ...goal, pos: point, vel: q }, dt)).toBe(true);
  }
});

test.each(hulls)('ZEM/ZEV on %s recovers from a 1 m/s knock halfway along', (model) => {
  for (const { s, goal } of randomCases(6, 3)) {
    const half = Math.floor(createFlight(model, 'zem').estimate(s, goal, dt).ticks / 2);
    fly(model, 'zem', s, goal, { at: half, dv: vec(0.0007, -0.0007) });
  }
});

test('an axial hull turns its nose no more than the geometry needs: one flip rest to rest', () => {
  const ahead = fly('m3', 'zem', start(vec(0, 0), vec(0, 0)), { pos: vec(0, 100), arrive: vec(0, 0) });
  // Point along +y (no turn), flip once to brake.
  expect(ahead.turned).toBeLessThan(Math.PI * 1.01);
  const abeam = fly('m3', 'zem', start(vec(0, 0), vec(0, 0)), { pos: vec(100, 0), arrive: vec(0, 0) });
  expect(abeam.turned).toBeLessThan(Math.PI * 1.5 * 1.01);
});

test.each(['m3', 'm4', 'm5', 'm6'] as const)('on %s arrival follows the mass law and a clone follows the original', function (model) {
  const flight = createFlight(model, 'zem');
  const pilot = flight.pilot;
  let s = start(vec(0, 0), vec(0.5, 0), 0);
  const goal: Goal = { pos: vec(-50, 0), arrive: vec(0, 0) };
  let arrival = -1;
  let firstArrival = -1;
  for (let k = 0; k < 400_000 && !pilot.arrived; k++) {
    if (k === 600) {
      const copy = flight.clone();
      let a = s, b = s;
      for (let i = 0; i < 600; i++) {
        a = flight.step(a, goal, dt).state;
        b = copy.step(b, goal, dt).state;
      }
      expect(b).toEqual(a);
      s = a;
      k += 600;
    }
    s = flight.step(s, goal, dt).state;
    const planned = k + pilot.ticksLeft;
    if (pilot.ticksLeft > 0) {
      if (firstArrival < 0) {
        firstArrival = planned;
      }
      if (model === 'm3' || model === 'm5') {
        expect(planned).toBeGreaterThanOrEqual(arrival);
      }
      arrival = planned;
    }
  }
  expect(pilot.arrived).toBe(true);
  if (model === 'm4' || model === 'm6') {
    expect(arrival).toBeLessThan(firstArrival);
  }
});

test.each(['zem', 'bangBang'] as PilotKind[])('the scheduled %s estimate matches the velocity change it flies on M1', (kind) => {
  for (const { s, goal } of randomCases(6, 4)) {
    if (goal.vel!.x !== 0) continue;
    const estimate = createFlight('m1', kind).estimate(s, goal, dt);
    const f = fly('m1', kind, s, goal);
    expect(f.ticks).toBe(estimate.ticks);
    expect(f.deltaV).toBeCloseTo(estimate.deltaV, 2);
  }
});

test('the M1 seed-21 fixtures trade shorter bang-bang flights for greater impulse', () => {
  let zem = 0, two = 0, zemDv = 0, twoDv = 0;
  for (const { s, goal } of randomCases(9, 21)) {
    const a = fly('m1', 'zem', s, goal), b = fly('m1', 'bangBang', s, goal);
    zem += a.ticks; two += b.ticks; zemDv += a.deltaV; twoDv += b.deltaV;
  }
  expect(two).toBeLessThan(zem);
  expect(zemDv).toBeLessThan(twoDv);
});

test.each(['m3', 'm4', 'm5', 'm6'] as const)('a short hop on %s plans its mid-course flip and arrives on the first plan', (model) => {
  // Shorter than two flips: the brake needs the nose turned round in the middle of the flight.
  // A plan that left the flip out looped around the point for ever.
  for (const distance of [0.05, 0.5, 3]) {
    for (const heading of [0, Math.PI / 2, Math.PI]) {
      const f = fly(model, 'zem', start(vec(0, 0), vec(0, 0), heading), { pos: vec(distance, 0), arrive: vec(0, 0) });
      expect(f.retimes).toBe(0);
      // At most a half turn to face the point and one flip: 2π with the nose facing away.
      expect(f.turned).toBeLessThanOrEqual(2 * Math.PI * (1 + 1e-12));
    }
  }
});

test.each(['m3', 'm4', 'm5', 'm6'] as const)('D1 regressions on %s: a pass point and a formation slot arrive on the first plan', (model) => {
  // Seed-17 sweep cases 28 and 8. The first once lost the race at full thrust when the final
  // approach switched its push direction faster than the nose; the second lost a burn tick to a
  // two-cycle in the count of turning ticks.
  const pass = fly(model, 'zem', { pos: vec(22.805026127025485, -8.454299299046397), vel: vec(-0.31365228118374944, 0.26226359559223056), heading: -1.0354094163182255, propellant: 1030, angVel: 0 },
    { pos: vec(35.152740916237235, 138.33056380972266), vel: vec(0, 0), arrive: vec(0.32897842656821014, 0.00663758795708418) });
  expect(pass.retimes).toBe(0);
  const slot = fly(model, 'zem', { pos: vec(-47.615666151978076, 26.80432831402868), vel: vec(0.42874617921188474, -0.09039810090325773), heading: 2.5461513569897445, propellant: 1030, angVel: 0 },
    { pos: vec(33.8529909029603, -214.00933437980711), vel: vec(-0.01034529972821474, 0.11595934769138694), arrive: vec(-0.01034529972821474, 0.11595934769138694) });
  expect(slot.retimes).toBe(0);
});
