import { expect, test } from 'vitest';
import { createFlight, InertialFlight } from '../src/sim/flight/installed';
import { KESTREL } from '../src/sim/blueprints';
import { SIM_DT as dt } from '../src/sim/clock';
import { atGoal, ZERO, type Goal } from '../src/sim/flight/flightPilot';
import { InertialReactivePilot } from '../src/sim/flight/inertial/reactive';
import { add, dot, length, sub, vec } from '../src/sim/vec';
import { eFlightModelId, ePilotKind } from '../src/sim/flight/enums';

test('inertial pass speed prices torque as well as the yaw-rate cap', () => {
  const pilot = new InertialReactivePilot(), incoming = vec(100, 0), outgoing = vec(0, 100);
  const speed = (angularAccel: number) => length(pilot.routeVelocity(incoming, outgoing, 0.002,
    { turnRate: 0.1, angularAccel }));
  expect(speed(.01)).toBeLessThan(speed(.1));
  expect(pilot.routeVelocity(incoming, vec(-50, 0), .002)).toEqual(ZERO);
});

test('M6 slows to the geometric speed before releasing a near reversal', () => {
  const flight = createFlight(eFlightModelId.M6, ePilotKind.Reactive);
  const A = vec(50, 0), angle = 179.5 * Math.PI / 180;
  const outgoing = vec(50 * Math.cos(angle), 50 * Math.sin(angle));
  let s = { pos: ZERO, vel: ZERO, heading: Math.PI / 2, angVel: 0, propellant: KESTREL.propellantCapacity };
  const initial = flight.view(s);
  const arrive = flight.pilot.routeVelocity(A, outgoing, initial.accel, initial);
  const goal = { pos: A, arrive, via: true };
  expect(length(arrive)).toBeGreaterThan(0);
  for (let i = 0; i < 600 / dt; i++) {
    if (flight.pilot.hasArrived(flight.view(s), goal, dt)) {
      expect(length(sub(A, s.pos))).toBeLessThan(0.001);
      expect(Math.abs(length(s.vel) - length(arrive))).toBeLessThan(initial.accel * dt);
      return;
    }
    s = flight.step(s, goal, dt).state;
  }
  throw new Error('Near reversal did not hand off');
});

for (const model of [eFlightModelId.M5, eFlightModelId.M6] as const) {
  test(model + ' reactive finish uses the two SIE nodal impulses', () => {
    const installed = createFlight(model, ePilotKind.Reactive);
    const initial = { pos: ZERO, vel: ZERO, heading: Math.PI, angVel: 0, propellant: KESTREL.propellantCapacity };
    const acceleration = installed.view(initial).accel;
    let state = { ...initial, vel: vec(0.75 * acceleration * dt, 0) };
    const goal = { pos: vec(0.25 * acceleration * dt * dt, 0) };
    const first = installed.pilot.steer(installed.view(state), goal, dt);
    expect(first.accel.x).toBeCloseTo(-0.5 * acceleration, 14);
    state = installed.propulsion.step(state, first, dt).state;
    const second = installed.pilot.steer(installed.view(state), goal, dt);
    expect(second.accel.x).toBeCloseTo(-0.25 * acceleration, 14);
    state = installed.propulsion.step(state, second, dt).state;
    expect(atGoal(installed.view(state), goal, dt)).toBe(true);
  });

  test.each(['STOP', 'COURSE', 'oblique kick'])(model + ' reactive flight completes %s', mode => {
    const installed = createFlight(model, ePilotKind.Reactive);
    if (!(installed instanceof InertialFlight)) throw new Error(model);
    const pilot = installed.pilot;
    expect(pilot).toBeInstanceOf(InertialReactivePilot);
    let s = { pos: ZERO, vel: ZERO, heading: Math.PI / 2, angVel: 0, propellant: KESTREL.propellantCapacity };
    const A = vec(-86, -88), B = vec(151, -74), outgoing = sub(B, A);
    const initial = installed.view(s);
    const via = { pos: A, arrive: pilot.routeVelocity(A, outgoing, initial.accel, initial), via: true };
    let goal: Goal = via, handoff = 0, gateSpeed = 0, slowestInCorner = Infinity;
    if (mode === 'oblique kick') {
      s.vel = vec(0.012, -0.003);
      goal = { pos: vec(5, 2) };
    }
    for (let tick = 0; tick < 1800 / dt; tick++) {
      const view = installed.view(s);
      if (goal === via && pilot.hasArrived(view, via, dt)) {
        handoff = length(sub(A, s.pos));
        gateSpeed = length(s.vel);
        goal = { pos: B, arrive: mode === 'COURSE' ? pilot.routeVelocity(outgoing, undefined, view.accel, view) : ZERO };
      }
      if (goal !== via && length(sub(s.pos, A)) < length(A) / 10) slowestInCorner = Math.min(slowestInCorner, length(s.vel));
      if (goal !== via && pilot.hasArrived(view, goal, dt)) {
        if (mode !== 'oblique kick') {
          expect(handoff).toBeGreaterThan(1);
          expect(Math.abs(gateSpeed - length(via.arrive))).toBeLessThan(.002);
          expect(slowestInCorner).toBeGreaterThan(gateSpeed / 3);
        }
        if (mode === 'COURSE') {
          expect(dot(sub(B, s.pos), outgoing)).toBeGreaterThan(0);
          expect(length(sub(s.vel, goal.arrive!))).toBeLessThan(1e-7);
        } else expect(atGoal(view, goal, dt)).toBe(true);
        return;
      }
      s = installed.propulsion.step(s, pilot.steer(view, goal, dt), dt).state;
      if (mode === 'oblique kick' && tick === 2400) s.vel = add(s.vel, vec(.0007, -.0007));
    }
    throw new Error(JSON.stringify({ model, mode, s, goal, handoff }));
  });
}
