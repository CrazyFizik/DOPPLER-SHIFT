import { expect, test } from 'vitest';
import { comparisonLegGoal, comparePilotRoute, plotComparisonRoute } from '../../src/lab/flightComparison';
import {
  addRoutePoint, createFlightState, goToPoint, flightDeltaV, flightMaxAccel, stepFlightState, toggleKeepCourse,
} from '../../src/sim/ship/flightState';
import { SIM_DT } from '../../src/sim/clock';
import { KESTREL } from '../../src/sim/blueprints';
import { atGoal } from '../../src/sim/flight/flightPilot';
import { length, sub, vec } from '../../src/sim/vec';
import { ePilotKind, eFlightModelId } from '../../src/sim/flight/enums';

test('appending plotted waypoints and changing COURSE preserves the trial start and freezes M4 pass velocities', function () {
  const live = createFlightState(eFlightModelId.M4);
  const acceleration = flightMaxAccel(live);
  goToPoint(live, vec(2, 0));
  const first = plotComparisonRoute(live.model, live.s, live.tick, live.route!.points, false);
  const oldState = structuredClone(live.s);
  for (let i = 0; i < 200; i++) stepFlightState(live, SIM_DT);
  const waypoint = vec(5, 0);
  addRoutePoint(live, waypoint);
  toggleKeepCourse(live);
  const edited = plotComparisonRoute(live.model, first.state, first.startTick, live.route!.points, true);
  expect(edited.startTick).toBe(0);
  expect(edited.state).toEqual(oldState);
  expect(edited.goals[0]).toHaveProperty('via', true);
  expect(edited.goals[1]).not.toHaveProperty('via', true);
  // The rate-limited hull must fit a flip on the shorter adjacent leg.
  // The final COURSE still takes the unrestricted departure speed.
  const pass = edited.goals[0].arrive;
  expect(pass.x).toBeGreaterThan(0);
  expect(pass.y).toBe(0);
  expect(pass.x ** 2 / acceleration + pass.x * Math.PI / KESTREL.maxAngRate).toBeCloseTo(2, 13);
  expect(edited.goals[1].arrive.x).toBeCloseTo(Math.sqrt(acceleration * 3), 14);
  expect(first.goals[0].arrive).toEqual(vec(0, 0));
  waypoint.x = 100;
  expect(edited.goals[1].pos.x).toBe(5);
  expect(edited.state).toEqual(oldState);
});

test('a fresh experiment can start from motion partway through a flight', function () {
  const live = createFlightState(eFlightModelId.M4);
  live.s.pos = vec(3, 0);
  live.s.vel = vec(0.05, 0.01);
  live.tick = 700;
  const edited = plotComparisonRoute(live.model, live.s, live.tick, [vec(5, 0), vec(9, 0)], false);
  expect(edited.startTick).toBe(700);
  expect(edited.state.pos.x).toBe(3);
  expect(edited.state.vel).toEqual(live.s.vel);
  expect(edited.goals.map(function (goal) { return goal.pos.x; })).toEqual([5, 9]);
});

test.each([ePilotKind.Zem, ePilotKind.BangBang, ePilotKind.Reactive] as const)('%s comparison measures the executed M3 route, including the final pass', function (pilot: ePilotKind) {
  const live = createFlightState(eFlightModelId.M3, pilot);
  toggleKeepCourse(live);
  goToPoint(live, vec(1, 0));
  addRoutePoint(live, vec(2, 0.25));
  const route = plotComparisonRoute(live.model, live.s, live.tick, live.route!.points, live.keepCourse);
  const start = structuredClone(live.s);
  const result = comparePilotRoute(route, pilot, 100_000);
  expect(result.status).toBe('arrived');
  expect(result.leg).toBe(2);
  expect(live.s).toEqual(start);
  expect(live.tick).toBe(0);
  const goal = comparisonLegGoal(route, 1, live.flight, start);
  expect(length(goal.arrive)).toBeGreaterThan(0);
  const startDv = flightDeltaV(live);
  let measured = 0;
  let arrivalState = live.s;
  while (!live.route!.finished && live.tick < 100_000) {
    arrivalState = live.s;
    stepFlightState(live, SIM_DT);
    measured += length(sub(live.s.vel, arrivalState.vel));
  }
  expect(live.route!.finished).toBe(true);
  // The game observes the final pass at the start of the first unpowered tick.
  expect(result.elapsedSeconds).toBe((live.tick - 1) * SIM_DT);
  expect(result.deltaV).toBeCloseTo(measured, 13);
  expect(result.deltaV).toBeCloseTo(startDv - flightDeltaV(live), 9);
  expect(result.positionError).toBeCloseTo(length(sub(arrivalState.pos, goal.pos)), 12);
  expect(result.velocityError).toBeCloseTo(length(sub(arrivalState.vel, goal.arrive)), 12);
});

test('reports a measured tick limit and distinguishes an empty tank from a free fly-through', function () {
  const live = createFlightState(eFlightModelId.M4);
  goToPoint(live, vec(5, 0));
  const trial = plotComparisonRoute(live.model, live.s, live.tick, live.route!.points, false);
  const limited = comparePilotRoute(trial, ePilotKind.Zem, 3);
  expect(limited.status).toBe('limit');
  expect(limited.elapsedSeconds).toBe(3 * SIM_DT);
  trial.state.propellant = 0;
  const dry = comparePilotRoute(trial, ePilotKind.Zem);
  expect(dry.status).toBe('dry');
  expect(dry.elapsedSeconds).toBe(0);
  expect(dry.positionError).toBe(5);
  expect(dry.deltaV).toBe(0);
  trial.state.vel = vec(1, 0);
  trial.goals[0].arrive = vec(1, 0);
  const pass = comparePilotRoute(trial, ePilotKind.Zem);
  expect(pass.status).toBe('arrived');
  expect(pass.elapsedSeconds).toBe(5);
  expect(pass.deltaV).toBe(0);
});

test('a plotted reactive diversion inside its first braking radius hands off on the same tick in the lab and game', () => {
  const ship = createFlightState(eFlightModelId.M2, ePilotKind.Reactive);
  ship.s.vel = vec(0.3, 0);
  goToPoint(ship, vec(1, 0));
  addRoutePoint(ship, vec(50, 10));
  const route = plotComparisonRoute(ship.model, ship.s, 0, ship.route!.points, false);
  const result = comparePilotRoute(route, ePilotKind.Reactive, 100_000);
  expect(result.status).toBe('arrived');
  do {
    stepFlightState(ship, SIM_DT);
  } while (ship.tick < 100_000 && !ship.flight.pilot.hasArrived(ship.flight.view(ship.s), route.goals[1], SIM_DT));
  expect(result.elapsedSeconds).toBe(ship.tick * SIM_DT);
  expect(result.positionError).toBeCloseTo(length(sub(ship.s.pos, route.goals[1].pos)), 12);
});

test('a verified coast can reach its waypoint after more than one simulated day', function () {
  const seconds = 24 * 60 * 60 + 1;
  const live = createFlightState(eFlightModelId.M3);
  live.s.propellant = 0;
  live.s.vel = vec(1, 0);
  goToPoint(live, vec(seconds, 0));
  const trial = plotComparisonRoute(live.model, live.s, live.tick, live.route!.points, false);
  trial.goals[0].arrive = vec(1, 0);
  const result = comparePilotRoute(trial, ePilotKind.Zem);
  expect(result.status).toBe('arrived');
  expect(result.elapsedSeconds).toBe(seconds);
  expect(result.deltaV).toBe(0);
  // About 10 s alone; with four test workers and the game running beside it, 20 s was not enough.
}, 120_000);

test('an empty ship passes a moving waypoint at the relative closest approach', function () {
  const ship = createFlightState(eFlightModelId.M2);
  ship.s.propellant = 0;
  ship.s.vel = vec(1, 0);
  const route = plotComparisonRoute(ship.model, ship.s, 0, [vec(3, 0)], false);
  route.goals[0].vel = vec(-0.5, 0);
  route.goals[0].arrive = ship.s.vel;
  const result = comparePilotRoute(route, ePilotKind.Zem);
  expect(result.status).toBe('arrived');
  expect(result.elapsedSeconds).toBe(2);
  expect(result.positionError).toBeLessThan(1e-12);
  expect(result.deltaV).toBe(0);
});

test('changing trial hull preserves the captured hydrogen and motion', function () {
  const captured = createFlightState(eFlightModelId.M6).s;
  captured.pos = vec(7, 9);
  captured.propellant /= 2;
  for (const model of [eFlightModelId.M7, eFlightModelId.M8, eFlightModelId.M6] as const) {
    const trial = plotComparisonRoute(model, captured, 900, [vec(9, 10)], false);
    expect(trial.state).toEqual(captured);
    expect(trial.state.pos).not.toBe(captured.pos);
    expect(trial.startTick).toBe(900);
  }
});

for (const model of [eFlightModelId.M7, eFlightModelId.M8] as const) {
  test.each([ePilotKind.Zem, ePilotKind.BangBang, ePilotKind.Reactive] as const)(model + ' lab reconciles %s fuel use with the live ship', function (pilot) {
    const live = createFlightState(model, pilot);
    const point = vec(2, 1);
    goToPoint(live, point);
    const route = plotComparisonRoute(model, live.s, 0, [point], false);
    const result = comparePilotRoute(route, pilot, 60 * 600);
    expect(result.status).toBe('arrived');
    const goal = route.goals[0];
    while (live.tick < 60 * 600 && !atGoal({ ...live.s, accel: flightMaxAccel(live) }, goal, SIM_DT)) {
      stepFlightState(live, SIM_DT);
    }
    expect(live.tick * SIM_DT).toBe(result.elapsedSeconds);
    const use = result.fuelUsed!;
    expect(use.main).toBeGreaterThan(0);
    expect(use.rcsTranslation).toBeGreaterThan(0);
    expect(use.rcsRotation).toBeGreaterThan(0);
    expect(use.total).toBe(route.state.propellant - live.s.propellant);
    expect(use.main + use.rcsTranslation + use.rcsRotation).toBeCloseTo(use.total, 8);

    route.state.propellant = 0.00001;
    const dry = comparePilotRoute(route, pilot);
    expect(dry.status).toBe('dry');
    expect(dry.fuelUsed!.total).toBe(route.state.propellant);
    expect(dry.fuelUsed!.main + dry.fuelUsed!.rcsTranslation + dry.fuelUsed!.rcsRotation)
      .toBeCloseTo(route.state.propellant, 14);
  });
}
test('a trial with the retired rocket ID cannot be reported as an M6 flight', function () {
  const route = plotComparisonRoute(eFlightModelId.M6, createFlightState(eFlightModelId.M6).s, 0, [vec(0, 0)], false);
  // A worker receives plain data. TypeScript cannot check the incoming model ID.
  // @ts-expect-error Supply the retired ID to exercise that boundary.
  route.model = 'rocket';
  expect(function () { comparePilotRoute(route, ePilotKind.Zem); }).toThrow(RangeError);
});
