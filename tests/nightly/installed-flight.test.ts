import { expect, test } from 'vitest';
import { addRoutePoint, orderCoast, createFlightForecast, createFlightState, goToPoint, flightDeltaV,
  flightMassTonnes, flightMaxAccel, flightWorldView, setPilot, stepFlightState, orderStop,
  toggleKeepCourse, type FlightState } from '../../src/sim/ship/flightState';
import { PILOT_KINDS } from '../../src/sim/flight/installed';
import { SIM_DT } from '../../src/sim/clock';
import { comparePilotRoute } from '../../src/lab/flightComparison';
import { atGoal, tolerances } from '../../src/sim/flight/flightPilot';
import { deg, dot, fromAngle, length, scale, sub, vec } from '../../src/sim/vec';
import { eFlightModelId, ePilotKind, eOrderStatus } from '../../src/sim/flight/enums';

test.each([eFlightModelId.M1, eFlightModelId.M3, eFlightModelId.M5, eFlightModelId.M7] as const)('%s rejects the retired pilot ID on install and on switching', model => {
  const ship = createFlightState(model);
  const retired = 'closedBangBang' as ePilotKind;
  expect(() => createFlightState(model, retired)).toThrow(RangeError);
  expect(() => setPilot(ship, retired)).toThrow(RangeError);
  expect(ship.flight.pilot.kind).toBe('zem');
});

function flyUntilDone(ship: FlightState, seconds: number): void {
  for (let tick = 0; tick < seconds / SIM_DT; tick++) {
    stepFlightState(ship, SIM_DT);
    if ((ship.route?.finished || ship.flight.pilot.arrived || ship.orderKind === 'stop') &&
        flightWorldView(ship, null).status === eOrderStatus.Done) return;
  }
  throw new Error(ship.model + '/' + ship.flight.pilot.kind + ' still ' + flightWorldView(ship).status +
    ' at ' + JSON.stringify(ship.s));
}

// Exercise the same selection, order and forecast paths as the flight sandbox.
// A pilot that circles back after crossing the waypoint must fail this test
// even if its eventual position and speed satisfy the arrival tolerances.
for (const model of [eFlightModelId.M1, eFlightModelId.M2, eFlightModelId.M3, eFlightModelId.M4, eFlightModelId.M5, eFlightModelId.M6, eFlightModelId.M7, eFlightModelId.M8] as const) {
  test.each(PILOT_KINDS)(model + ' with %s obeys its actuators on the first tick of a sideways order', function (kind) {
    const ship = createFlightState(model, kind);
    const north = ship.s.heading;
    const initial = ship.flight.view(ship.s);
    goToPoint(ship, vec(100, 0));
    stepFlightState(ship, SIM_DT);
    if (model === eFlightModelId.M1 || model === eFlightModelId.M2) {
      expect(ship.s.vel.x).toBeGreaterThan(0);
      expect(ship.s.vel.y).toBe(0);
      return;
    }
    const turn = Math.abs(ship.s.heading - north);
    expect(turn).toBeGreaterThan(0);
    if (!('turnRate' in initial) || typeof initial.turnRate !== 'number') throw new Error('Missing turn rate for ' + model);
    expect(turn).toBeLessThanOrEqual(initial.turnRate * SIM_DT + Number.EPSILON);
    if (model !== eFlightModelId.M3 && model !== eFlightModelId.M4) {
      if (!('angularAccel' in initial) || typeof initial.angularAccel !== 'number') throw new Error('Missing angular acceleration for ' + model);
      expect(turn).toBeLessThanOrEqual(initial.angularAccel * SIM_DT * SIM_DT + Number.EPSILON);
    }
    if (model === eFlightModelId.M7 || model === eFlightModelId.M8) {
      if (kind === ePilotKind.Zem) {
        // The selected axial reference schedules a real coast while preparing
        // the first burn; the extra RCS channel does not require firing it.
        expect(ship.thrust).toBe(0);
        expect(ship.rcsTranslation).toBe(0);
        expect(ship.s.vel).toEqual(vec(0, 0));
      } else {
        expect(ship.s.vel.x).toBeGreaterThan(0);
        expect(ship.rcsTranslation).toBeGreaterThan(0);
      }
      expect(Math.abs(ship.rcsTorque)).toBeGreaterThan(0);
      expect(ship.rcsTranslation + Math.abs(ship.rcsTorque)).toBeLessThanOrEqual(1 + Number.EPSILON);
    } else {
      expect(ship.thrust).toBe(0);
      expect(ship.s.vel).toEqual(vec(0, 0));
    }
  });

  test.each(PILOT_KINDS)(model + ' with %s stops on its first approach in both radar and live flight', function (kind) {
    const ship = createFlightState(model);
    const heading = deg(90 - 11);
    const course = fromAngle(heading);
    const goal = { pos: scale(course, 98) };
    ship.s.vel = scale(course, 0.329);
    ship.s.heading = heading;
    setPilot(ship, kind);
    goToPoint(ship, goal.pos);
    expect(ship.flight.pilot.kind).toBe(kind);

    const initialMass = flightMassTonnes(ship);
    const initialAcceleration = flightMaxAccel(ship);
    const tolerance = tolerances(ship.flight.view(ship.s), goal, SIM_DT);
    const preview = createFlightForecast().updateWithEnd(ship, ship.version, 15 * 60 / SIM_DT);
    expect(preview.stopped).toBe(true);
    let overshoot = 0;
    while (ship.tick < preview.end.tick) {
      stepFlightState(ship, SIM_DT);
      overshoot = Math.max(overshoot, dot(sub(ship.s.pos, goal.pos), course));
    }
    expect(overshoot).toBeLessThanOrEqual(tolerance.pos);
    expect(atGoal(ship.flight.view(ship.s), goal, SIM_DT)).toBe(true);
    expect(ship.s).toEqual(preview.end.s);
    expect(flightWorldView(ship).status).toBe('done');

    if (model === eFlightModelId.M2 || model === eFlightModelId.M4 || model === eFlightModelId.M6 || model === eFlightModelId.M8) {
      expect(flightMassTonnes(ship)).toBeLessThan(initialMass);
      // The lighter drive could push harder; the helm still commands its full-load ceiling.
      expect(ship.flight.propulsion.ratings.thrust / (1000 * flightMassTonnes(ship))).toBeGreaterThan(ship.accelLimit);
      expect(ship.flight.propulsion.accelNow(ship.s.propellant)).toBe(ship.accelLimit);
    } else {
      expect(flightMassTonnes(ship)).toBe(initialMass);
      expect(flightMaxAccel(ship)).toBe(initialAcceleration);
    }
  });

  test.each(PILOT_KINDS)(model + ' with %s reverses a route at the waypoint and returns to rest', function (kind) {
    const ship = createFlightState(model, kind);
    const turn = vec(0, 80);
    const end = vec(0, -80);
    goToPoint(ship, turn);
    addRoutePoint(ship, end);
    let previous = ship.s;
    while (ship.route!.index === 0 && ship.tick < 1200 / SIM_DT) {
      previous = ship.s;
      stepFlightState(ship, SIM_DT);
    }
    expect(ship.route!.index).toBe(1);
    expect(atGoal(ship.flight.view(previous), { pos: turn }, SIM_DT)).toBe(true);
    flyUntilDone(ship, 1800);
    expect(atGoal(ship.flight.view(ship.s), { pos: end }, SIM_DT)).toBe(true);
  });

  test.each(PILOT_KINDS)(model + ' with %s establishes the final COURSE and continues beyond its marker', function (kind) {
    const ship = createFlightState(model, kind);
    ship.s.vel = vec(0.06, 0.03);
    ship.s.angVel = -0.05;
    toggleKeepCourse(ship);
    goToPoint(ship, vec(60, -90));
    stepFlightState(ship, SIM_DT);
    const goal = ship.flight.pilot.goal!;
    let previous = ship.s;
    while (!ship.route!.finished && ship.tick < 1800 / SIM_DT) {
      previous = ship.s;
      stepFlightState(ship, SIM_DT);
    }
    expect(ship.route!.finished).toBe(true);
    if (ship.flight.pilot.schedulesArrival) {
      expect(atGoal(ship.flight.view(previous), goal, SIM_DT)).toBe(true);
    } else {
      const tolerance = tolerances(ship.flight.view(previous), goal, SIM_DT);
      const offset = sub(previous.pos, goal.pos);
      const exit = goal.arrive!;
      const crossTrack = Math.abs(offset.x * exit.y - offset.y * exit.x) / length(exit);
      expect(crossTrack).toBeLessThanOrEqual(tolerance.pos);
      expect(length(sub(previous.vel, exit))).toBeLessThanOrEqual(tolerance.vel);
    }
    const passed = ship.s;
    const remaining = Math.max(0, dot(sub(goal.pos, passed.pos), passed.vel) / dot(passed.vel, passed.vel));
    const coastTicks = Math.ceil(remaining / SIM_DT) + 60;
    for (let tick = 0; tick < coastTicks; tick++) stepFlightState(ship, SIM_DT);
    expect(ship.s.vel).toEqual(passed.vel);
    expect(dot(sub(ship.s.pos, goal.pos), goal.arrive!)).toBeGreaterThan(0);
  });

  test.each(PILOT_KINDS)(model + ' with %s honours a diversion, COAST and a fresh STOP', function (kind) {
    const ship = createFlightState(model, kind);
    goToPoint(ship, vec(0, 80));
    for (let tick = 0; tick < 1200; tick++) stepFlightState(ship, SIM_DT);
    const target = vec(-8, 3);
    goToPoint(ship, target);
    const preview = createFlightForecast().updateWithEnd(ship, ship.version, 600);
    for (let tick = 0; tick < 600; tick++) stepFlightState(ship, SIM_DT);
    expect(ship.s).toEqual(preview.end.s);
    expect(ship.flight.pilot.goal!.pos).toEqual(target);
    orderCoast(ship);
    const drift = ship.s.vel;
    for (let tick = 0; tick < 60; tick++) stepFlightState(ship, SIM_DT);
    expect(ship.s.vel).toEqual(drift);
    orderStop(ship);
    flyUntilDone(ship, 300);
    expect(length(ship.s.vel)).toBeLessThan(1e-9);
  });

  test.each(PILOT_KINDS)(model + ' with %s distinguishes an exactly funded STOP from a shortfall', function (kind) {
    for (const shortage of [0, 0.001]) {
      const ship = createFlightState(model, kind);
      ship.s.heading = Math.PI;
      ship.s.propellant = 1;
      let speed = flightDeltaV(ship);
      if (model === eFlightModelId.M2 || model === eFlightModelId.M4 || model === eFlightModelId.M6) {
        const count = Math.ceil(speed / (ship.flight.propulsion.accelNow(1) * SIM_DT));
        // Equal-impulse SIE budget, independently derived from dry/wet mass.
        const drive = ship.flight.propulsion;
        const exhaust = drive.ratings.exhaustVelocity;
        speed = -count * exhaust * Math.expm1(Math.log(drive.massOf(0) / drive.massOf(1)) / count);
      }
      if (model === eFlightModelId.M8) {
        // M8 direct STOP uses the main force the ceiling allows; independently sum its Euler kicks.
        const drive = ship.flight.propulsion;
        const exhaust = drive.ratings.exhaustVelocity;
        let fuel = 1;
        speed = 0;
        while (fuel > 0) {
          const flow = Math.min(drive.ratings.thrust / 1000, ship.accelLimit * drive.massOf(fuel)) / exhaust;
          const used = Math.min(fuel, flow * SIM_DT);
          speed += exhaust * used / drive.massOf(fuel);
          fuel -= used;
        }
      }
      ship.s.vel = vec(speed, 0);
      ship.s.propellant -= shortage;
      orderStop(ship);
      // At the ceiling the burn takes speed / ceiling; allow twice that for the final ticks.
      const seconds = 2 * speed / ship.accelLimit + 10;
      for (let tick = 0; tick < seconds / SIM_DT; tick++) stepFlightState(ship, SIM_DT);
      if (shortage === 0) {
        expect(length(ship.s.vel)).toBeLessThan(1e-10);
        expect(flightWorldView(ship).status).toBe('done');
      } else {
        expect(ship.s.propellant).toBe(0);
        expect(length(ship.s.vel)).toBeGreaterThan(1e-8);
        expect(flightWorldView(ship).status).toBe('noPropellant');
      }
    }
  });

  test.each(PILOT_KINDS)(model + ' with %s completes a mid-flight diversion on both sides of the plot', function (kind) {
    for (const direction of [-1, 1]) {
      const ship = createFlightState(model, kind);
      ship.s.heading = -direction * 0.37;
      ship.s.vel = vec(-0.15, direction * 0.07);
      ship.s.angVel = direction * 0.085;
      goToPoint(ship, vec(-45, direction * 40));
      for (let tick = 0; tick < 100 / SIM_DT; tick++) stepFlightState(ship, SIM_DT);
      const end = vec(-68, -direction * 36);
      goToPoint(ship, vec(23, direction * 47));
      addRoutePoint(ship, end);
      flyUntilDone(ship, 1800);
      expect(ship.route!.index).toBe(1);
      expect(atGoal(ship.flight.view(ship.s), { pos: end }, SIM_DT)).toBe(true);
    }
  });

  test.each(PILOT_KINDS)(model + ' with %s can coast dry through a moving waypoint but cannot stop there', function (kind) {
    const ship = createFlightState(model, kind);
    ship.s.propellant = 0;
    ship.s.vel = vec(1, 0);
    const goal = { pos: vec(0.3, 0), vel: vec(0.25, 0), arrive: ship.s.vel };
    let acceptedTick = 24;
    if (!ship.flight.pilot.schedulesArrival) {
      acceptedTick = 0;
    }
    expect(ship.flight.estimate(ship.s, goal, SIM_DT)).toEqual({ ticks: acceptedTick, deltaV: 0 });
    const replay = { model, state: ship.s, startTick: 0, goals: [goal] };
    const pass = comparePilotRoute(replay, kind);
    expect(pass.status).toBe('arrived');
    expect(pass.elapsedSeconds).toBe(acceptedTick * SIM_DT);
    expect(pass.deltaV).toBe(0);
    const stop = comparePilotRoute({ ...replay, goals: [{ ...goal, arrive: vec(0, 0) }] }, kind);
    expect(stop.status).toBe('dry');
  });
}
