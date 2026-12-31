import { expect, test } from 'vitest';
import { createFlight } from '../../src/sim/flight/installed';
import { VernierFlight } from '../../src/sim/flight/installedVernier';
import { addRoutePoint, createFlightState, goToPoint, stepFlightState, toggleKeepCourse } from '../../src/sim/ship/flightState';
import { SIM_DT } from '../../src/sim/clock';
import { atGoal, tolerances } from '../../src/sim/flight/flightPilot';
import { VernierReactivePilot } from '../../src/sim/flight/vernier/reactive';
import { add, dot, normalize, length, scale, sub, vec } from '../../src/sim/vec';
import { eFlightModelId, ePilotKind } from '../../src/sim/flight/enums';

for (const model of [eFlightModelId.M7, eFlightModelId.M8] as const) {
  test(model + ' acquires a moving course line at the commanded relative velocity', () => {
    const ship = createFlightState(model, ePilotKind.Reactive);
    const flight = ship.flight;
    const drift = vec(0.01, -0.02), exit = vec(0.02, 0.006), axis = normalize(exit);
    const goal = { pos: vec(1, 0.4), vel: drift, arrive: add(drift, exit) };
    let state = { ...ship.s, vel: add(drift, vec(0.012, -0.003)) };
    let now = goal;
    expect(flight.estimate(state, goal, SIM_DT).ticks).toBe(Infinity);
    for (let tick = 0; tick < 18000; tick++) {
      now = { ...goal, pos: add(goal.pos, scale(drift, tick * SIM_DT)) };
      if (flight.pilot.hasArrived(flight.view(state), now, SIM_DT)) break;
      state = flight.step(state, now, SIM_DT).state;
    }
    const tol = tolerances(flight.view(state), now, SIM_DT);
    const r = sub(now.pos, state.pos);
    expect(Math.abs(r.x * axis.y - r.y * axis.x)).toBeLessThanOrEqual(tol.pos);
    expect(length(sub(state.vel, goal.arrive))).toBeLessThanOrEqual(tol.vel);
    expect(state.propellant).toBeLessThan(ship.s.propellant);
  });

  test.each(['STOP', 'COURSE'] as const)(model + ' turns before A, then holds %s using the shared tank', mode => {
    const ship = createFlightState(model, ePilotKind.Reactive);
    const a = vec(-86, -88), b = vec(151, -74), out = normalize(sub(b, a));
    goToPoint(ship, a);
    addRoutePoint(ship, b);
    if (mode === 'COURSE') toggleKeepCourse(ship);
    while (ship.route!.index === 0 && ship.tick < 100000) stepFlightState(ship, SIM_DT);
    expect(ship.route!.index).toBe(1);
    expect(dot(sub(a, ship.s.pos), normalize(a))).toBeGreaterThan(1);
    const plannedSpeed = length(ship.flight.pilot.goal!.arrive!);
    let closest = length(sub(a, ship.s.pos));
    while (!(ship.route!.finished || ship.flight.pilot.arrived) && ship.tick < 200000) {
      stepFlightState(ship, SIM_DT);
      closest = Math.min(closest, length(sub(a, ship.s.pos)));
    }
    expect(closest).toBeLessThan(5);
    expect(ship.s.propellant).toBeGreaterThan(0);
    if (mode === 'STOP') expect(atGoal(ship.flight.view(ship.s), { pos: b }, SIM_DT)).toBe(true);
    else {
      expect(ship.route!.finished).toBe(true);
      const r = sub(b, ship.s.pos);
      expect(Math.abs(r.x * out.y - r.y * out.x)).toBeLessThan(0.00005);
      expect(dot(ship.s.vel, out)).toBeCloseTo(plannedSpeed, 6);
    }
    const end = { ...ship.s };
    for (let tick = 0; tick < 600; tick++) stepFlightState(ship, SIM_DT);
    expect(ship.s.vel).toEqual(end.vel);
    expect(ship.s.angVel).toBe(0);
  });
  test(model + ' keeps successive sharp VIA turns close to their anchors while the nozzle slews', () =>
  {
    const ship = createFlightState(model, ePilotKind.Reactive);
    const anchors = [vec(-86, -88), vec(151, -74), vec(65, -162)];
    const end = vec(302, -148);
    goToPoint(ship, anchors[0]);
    for (const point of [...anchors.slice(1), end]) addRoutePoint(ship, point);
    const closest = anchors.map(() => Infinity);
    for (let tick = 0; tick < 3000 / SIM_DT; tick++)
    {
      stepFlightState(ship, SIM_DT);
      // Reactive starts the next leg before closest approach to this anchor.
      const previous = ship.route!.index - 1;
      if (previous >= 0)
      {
        closest[previous] = Math.min(closest[previous], length(sub(anchors[previous], ship.s.pos)));
      }
      if (ship.route!.index === anchors.length && ship.flight.pilot.arrived) break;
    }
    for (const distance of closest) expect(distance).toBeLessThan(5);
    expect(atGoal(ship.flight.view(ship.s), { pos: end }, SIM_DT)).toBe(true);
  });

  test(model + ' reports a provably unfunded velocity change before burning the shared tank', () => {
    const ship = createFlightState(model, ePilotKind.Reactive);
    const state = { ...ship.s, propellant: 0.001 };
    const goal = { pos: vec(0, 1), arrive: vec(0, 0.1) };
    expect(ship.flight.estimate(state, goal, SIM_DT).deltaV).toBe(Infinity);
    const step = ship.flight.step(state, goal, SIM_DT);
    expect(step.state.propellant).toBe(state.propellant);
    expect(ship.flight.pilot.arrived).toBe(false);
  });

  test(model + ' recognizes a dry course and detects a sideways displacement', () => {
    const ship = createFlightState(model, ePilotKind.Reactive);
    const state = { ...ship.s, propellant: 0, vel: vec(1, 0) };
    const goal = { pos: vec(1, 0), arrive: state.vel };
    const next = ship.flight.step(state, goal, SIM_DT).state;
    expect(ship.flight.pilot.arrived).toBe(true);
    const displaced = { ...next, pos: add(next.pos, vec(0, 0.001)) };
    expect(ship.flight.estimate(displaced, goal, SIM_DT).deltaV).toBe(Infinity);
    ship.flight.step(displaced, goal, SIM_DT);
    expect(ship.flight.pilot.arrived).toBe(false);
  });

  test(model + ' certifies one funded partial impulse below a full tick of rated flow', () => {
    const ship = createFlightState(model, ePilotKind.Reactive);
    const state = { ...ship.s, heading: 0, propellant: 0.001 };
    const impulse = vec(0.00001, 0);
    // A partial Euler impulse is applied before the whole tick's drift.
    const goal = { pos: scale(impulse, SIM_DT), arrive: impulse };
    expect(ship.flight.estimate(state, goal, SIM_DT).ticks).toBe(1);
    const next = ship.flight.step(state, goal, SIM_DT).state;
    expect(atGoal(ship.flight.view(next), goal, SIM_DT)).toBe(true);
  });
}

test('M8 prices the real mixed-flow impulse centroid for a moving one-tick waypoint', () => {
  const ship = createFlightState(eFlightModelId.M8, ePilotKind.Reactive);
  const flight = ship.flight;
  if (!(flight instanceof VernierFlight)) throw new Error('Missing M8 drive');
  const state = { ...ship.s, heading: 0 };
  const view = flight.view(state);
  const command = { accel: vec(view.accel, view.rcsAccel), dampRotation: true };
  const step = flight.propulsion.step(state, command, SIM_DT);
  expect(step.fuelUsed.main).toBeGreaterThan(0);
  expect(step.fuelUsed.rcsTranslation).toBeGreaterThan(0);
  expect(step.fuelUsed.rcsRotation).toBeGreaterThan(0);
  const exit = step.state.vel;
  const drift = scale(exit, 0.25);
  const goal = { vel: drift, arrive: exit, pos: sub(step.state.pos, scale(drift, SIM_DT)) };
  const midpoint = scale(exit, SIM_DT / 2);
  const falseGoal = { ...goal, pos: sub(midpoint, scale(drift, SIM_DT)) };
  expect(atGoal(flight.view(step.state), { ...falseGoal, pos: midpoint }, SIM_DT)).toBe(false);
  expect(flight.estimate(state, goal, SIM_DT).ticks).toBe(1);
  const live = flight.step(state, goal, SIM_DT);
  expect(atGoal(flight.view(live.state), { ...goal, pos: step.state.pos }, SIM_DT)).toBe(true);
  const retry = createFlight(eFlightModelId.M8, ePilotKind.Reactive);
  const ticks = retry.estimate(state, falseGoal, SIM_DT).ticks;
  expect(ticks).toBe(Infinity);
});

test('the vernier braking gate spends RCS impulse during an attitude change', () => {
  const pilot = new VernierReactivePilot();
  const view = { pos: vec(0, 0), vel: vec(0.3, 0), heading: Math.PI, angVel: 0,
    accel: 0.002, rcsAccel: 0.0002, turnRate: 0.1, angularAccel: 0.01 };
  const via = { pos: vec(28, 0), via: true, arrive: vec(0.15, 0.05) };
  expect(pilot.hasArrived(view, via, SIM_DT)).toBe(false);
  expect(pilot.hasArrived({ ...view, heading: 0 }, via, SIM_DT)).toBe(true);
  expect(pilot.hasArrived({ ...view, heading: 0, rcsAccel: view.accel }, via, SIM_DT)).toBe(false);
});
