import { expect, test } from 'vitest';
import { createFlight, RateLimitedFlight } from '../../src/sim/flight/installed';
import { ConstantMassAxial, VariableMassAxial } from '../../src/sim/flight/axial/dynamics';
import { createFlightState, stepFlightState, orderStop, setAccelLimit } from '../../src/sim/ship/flightState';
import { KESTREL } from '../../src/sim/blueprints';
import { SIM_DT } from '../../src/sim/clock';
import { waypointProfile } from '../../src/sim/flight/axial/profile';
import { RateLimitedZemPilot } from '../../src/sim/flight/axial/zem';
import { atGoal, goalFrame } from '../../src/sim/flight/flightPilot';
import { scale, sub, vec } from '../../src/sim/vec';
import { eFlightModelId, ePilotKind } from '../../src/sim/flight/enums';

// Numerical regression cases below were constructed for the original 35 km/s reference hull.
// Keep their exact timing and geometry independent of changes to the playable ship blueprint.
function referenceAxialFlight(model: eFlightModelId.M3 | eFlightModelId.M4): RateLimitedFlight {
  const drive = { thrust: 3500, exhaustVelocity: 35, maxTurnRate: Math.PI / 30 };
  const propulsion = model === eFlightModelId.M3
    ? new ConstantMassAxial({ ...drive, mass: 1235 })
    : new VariableMassAxial({ ...drive, dryMass: 515 });
  return new RateLimitedFlight(propulsion, new RateLimitedZemPilot());
}

test('a locked nose can still complete a one-tick burn along its current heading', () => {
  const pilot = new RateLimitedZemPilot();
  const view = { pos: vec(0, 0), vel: vec(0, 0), heading: 0, turnRate: 0, accel: 0.002 };
  const speed = 0.001 * SIM_DT;
  const goal = { pos: vec(speed * SIM_DT, 0), arrive: vec(speed, 0) };
  expect(pilot.estimate(view, goal, SIM_DT).ticks).toBe(1);
  expect(pilot.steer(view, goal, SIM_DT).accel.x).toBeCloseTo(0.001, 14);
  const sideways = { pos: vec(0, speed * SIM_DT), arrive: vec(0, speed) };
  expect(pilot.estimate(view, sideways, SIM_DT).deltaV).toBe(Infinity);
});

test.each([ePilotKind.Zem, ePilotKind.BangBang, ePilotKind.Reactive] as const)('M4 %s recognizes its last funded STOP impulse and a one-kilogram shortfall', function (kind) {
  const impulse = KESTREL.maxThrust / 1000 * SIM_DT;
  let count = Math.ceil(KESTREL.dryMass * Math.exp(1 / KESTREL.exhaustVelocity) / impulse);
  let required = KESTREL.dryMass * Math.expm1(-count * Math.log1p(-1 / (count * KESTREL.exhaustVelocity)));
  // Solve the entry-thrust limit independently of the pilot, including an integer-tick boundary.
  while (KESTREL.dryMass + required > count * impulse) {
    count++;
    required = KESTREL.dryMass * Math.expm1(-count * Math.log1p(-1 / (count * KESTREL.exhaustVelocity)));
  }
  for (const shortage of [0, 0.001]) {
    const ship = createFlightState(eFlightModelId.M4, kind);
    setAccelLimit(ship, Infinity); // The count above uses the full rated thrust.
    ship.s.vel = vec(1, 0);
    ship.s.heading = Math.PI;
    ship.s.propellant = required - shortage;
    orderStop(ship);
    const goal = { pos: ship.route!.points[0] };
    const estimate = ship.flight.estimate(ship.s, goal, SIM_DT);
    expect(Number.isFinite(estimate.ticks)).toBe(shortage === 0);
    const burnTicks = Math.ceil(1 / (ship.flight.propulsion.accelNow(ship.s.propellant) * SIM_DT));
    for (let k = 0; k <= burnTicks; k++) stepFlightState(ship, SIM_DT);
    expect(ship.s.propellant).toBe(0);
    expect(ship.flight.pilot.arrived).toBe(shortage === 0);
    expect(ship.flight.pilot.clone().hasArrived({ ...ship.s, accel: 0 }, goal, SIM_DT)).toBe(shortage === 0);
  }
});

test.each([eFlightModelId.M3, eFlightModelId.M4] as const)('the reference %s pilot flies the early braking-turn window', function (model) {
  const flight = referenceAxialFlight(model);
  let ship = { pos: vec(0, 0), vel: vec(1, 0), heading: 0, angVel: 0, propellant: 720 };
  const goal = { pos: vec(42.2561, 0), arrive: vec(1.001, 0) };
  const estimate = flight.estimate(ship, goal, SIM_DT);
  expect(estimate.ticks).toBe(2504);
  for (let tick = 0; tick < estimate.ticks; tick++) {
    ship = flight.step(ship, goal, SIM_DT).state;
  }
  expect(atGoal({ ...ship, accel: flight.propulsion.accelNow(ship.propellant) }, goal, SIM_DT)).toBe(true);
  // Five millimetres at this 42 km waypoint, independent of the simulator tolerance helper.
  expect(Math.abs(ship.pos.x - goal.pos.x)).toBeLessThan(0.000005);
  expect(ship.pos.y).toBeCloseTo(goal.pos.y, 12);
  expect(ship.vel.x).toBeCloseTo(goal.arrive.x, 10);
  expect(ship.vel.y).toBeCloseTo(goal.arrive.y, 12);
});

test('a reference 100 km transfer from rest flies the affine guidance law with an initial quarter-turn', function () {
  const flight = referenceAxialFlight(eFlightModelId.M3);
  let ship = { pos: vec(0, 0), vel: vec(0, 0), heading: Math.PI / 2, angVel: 0, propellant: 720 };
  const goal = { pos: vec(100, 0) };
  const estimate = flight.estimate(ship, goal, SIM_DT);
  expect(estimate.ticks).toBe(28511);
  expect(estimate.deltaV).toBeCloseTo(0.649, 3);
  let spent = 0;
  for (let i = 0; i < estimate.ticks; i++) {
    const next = flight.step(ship, goal, SIM_DT).state;
    spent += Math.hypot(next.vel.x - ship.vel.x, next.vel.y - ship.vel.y);
    ship = next;
  }
  expect(atGoal({ ...ship, accel: flight.propulsion.accelNow(ship.propellant) }, goal, SIM_DT)).toBe(true);
  expect(spent).toBeCloseTo(estimate.deltaV, 6);
});

test('M4 advances a reachable arrival while fuel burns, and keeps the engine dark through its braking turn', function () {
  const flight = createFlight(eFlightModelId.M4, ePilotKind.Zem);
  const dt = SIM_DT;
  let ship = { pos: vec(0, 0), vel: vec(0, 0), heading: Math.PI / 2, angVel: 0, propellant: KESTREL.propellantCapacity };
  const goal = { pos: vec(1000, 0) };
  const estimate = flight.estimate(ship, goal, dt);
  const initialAccel = flight.propulsion.accelNow(ship.propellant);
  let previousArrival = estimate.ticks;
  let earlier = 0;
  let largestSlip = 0;
  let starts = 0;
  let firing = false;
  let peakAcceleration = 0;
  let seenTurn = false;
  for (let k = 0; k <= estimate.ticks; k++) {
    const before = ship;
    const step = flight.step(before, goal, dt);
    ship = step.state;
    if (flight.pilot.arrived) {
      expect(k).toBeLessThan(estimate.ticks);
      break;
    }
    const arrival = k + 1 + flight.pilot.ticksLeft;
    largestSlip = Math.max(largestSlip, arrival - previousArrival);
    if (arrival < previousArrival) earlier++;
    previousArrival = arrival;
    if (step.throttle > 0) {
      if (!firing) starts++;
      firing = true;
      peakAcceleration = Math.max(peakAcceleration, Math.abs(ship.vel.x - before.vel.x) / dt);
    } else {
      if (starts === 1) seenTurn = true;
      firing = false;
    }
  }
  expect(flight.pilot.arrived).toBe(true);
  expect(earlier).toBeGreaterThan(1);
  expect(largestSlip).toBe(0);
  expect(peakAcceleration).toBeGreaterThan(initialAccel);
  expect(starts).toBe(2);
  expect(seenTurn).toBe(true);
  expect(Math.abs(ship.pos.x - 1000)).toBeLessThan(0.0002);
  expect(Math.abs(ship.vel.x)).toBeLessThan(1e-9);
});

test('interval pruning returns the first executable affine candidate from an exhaustive tick scan', function () {
  const pilot = new RateLimitedZemPilot();
  const initial = { pos: vec(0, 0), vel: vec(0.03, 0.01), heading: 0.7, turnRate: Math.PI, accel: 0.01 };
  const goals = [
    { pos: vec(0.4, 0.06), arrive: vec(0.03, -0.01) },
    { pos: vec(-0.08, 0.12), arrive: vec(0, 0) },
    { pos: vec(0.1, 0.1), vel: vec(0.01, -0.02) },
  ];
  for (const goal of goals) {
    const raw = goalFrame(initial, goal);
    const frame = { ...raw, r: sub(raw.r, scale(sub(raw.u, raw.w), SIM_DT / 2)) };
    const estimate = pilot.estimate(initial, goal, SIM_DT);
    expect(estimate.ticks).toBeGreaterThan(1);
    expect(estimate.ticks).toBeLessThan(2000);
    for (let n = 2; n < estimate.ticks; n++) {
      expect(waypointProfile(frame, n, SIM_DT, initial.heading, initial.turnRate, initial.accel)).toBeNull();
    }
    expect(waypointProfile(frame, estimate.ticks, SIM_DT, initial.heading, initial.turnRate, initial.accel)).not.toBeNull();
  }
});

test('a reversal next to an endpoint keeps room for the final or initial burn', function () {
  // With u = -w/2 the affine push goes through zero near the end; u = -2w moves it near the start.
  // Mirror both cases about the origin to exercise both nose directions.
  for (const direction of [-1, 1]) {
    for (const exit of [-0.5, -2]) {
      const flight = createFlight(eFlightModelId.M3, ePilotKind.Zem);
      const goal = { pos: vec(-direction, 0), arrive: vec(direction * exit, 0) };
      let heading = 0;
      if (direction > 0) {
        heading = Math.PI;
      }
      let ship = { pos: vec(0, 0), vel: vec(direction, 0), heading, angVel: 0, propellant: KESTREL.propellantCapacity };
      const estimate = flight.estimate(ship, goal, SIM_DT);
      expect(estimate.ticks).toBeGreaterThan(0);
      expect(estimate.ticks).toBeLessThan(160000);
      for (let i = 0; i < estimate.ticks; i++) {
        ship = flight.step(ship, goal, SIM_DT).state;
      }
      expect(atGoal({ ...ship, accel: flight.propulsion.accelNow(ship.propellant) }, goal, SIM_DT)).toBe(true);
    }
  }
});

test('an early reversal can shorten the initial slew when its moments are solved again', function () {
  const w = vec(0.3493701320963632, -0.13603532157333553);
  const u = vec(-0.6987402641927271, 0.27207064314666923);
  const r = vec(7.864869916925552, -3.41719272725679);
  for (const direction of [-1, 1]) {
    const frame = { r: vec(direction * r.x, direction * r.y), w: vec(direction * w.x, direction * w.y), u: vec(direction * u.x, direction * u.y) };
    let heading = 3.709080700247637;
    if (direction < 0) {
      heading += Math.PI;
    }
    expect(waypointProfile(frame, 64000, SIM_DT, heading, Math.PI / 30, 3.5 / 1545)).not.toBeNull();
    const flight = createFlight(eFlightModelId.M3, ePilotKind.Zem);
    let ship = { pos: vec(0, 0), vel: frame.w, heading, angVel: 0, propellant: KESTREL.propellantCapacity };
    const goal = { pos: frame.r, arrive: frame.u };
    const estimate = flight.estimate(ship, goal, SIM_DT);
    expect(estimate.ticks).toBeGreaterThan(0);
    expect(estimate.ticks).toBeLessThanOrEqual(64000);
    for (let tick = 0; tick < estimate.ticks; tick++) {
      ship = flight.step(ship, goal, SIM_DT).state;
    }
    expect(atGoal({ ...ship, accel: flight.propulsion.accelNow(ship.propellant) }, goal, SIM_DT)).toBe(true);
  }
});
