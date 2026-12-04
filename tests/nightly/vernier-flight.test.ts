import { expect, test } from 'vitest';
import {
  addRoutePoint, createFlightForecast, createFlightState, goToPoint,
  flightWorldView, stepFlightState, type FlightState,
} from '../../src/sim/ship/flightState';
import { SIM_DT } from '../../src/sim/clock';
import { add, deg, fromAngle, length, sub, vec } from '../../src/sim/vec';
import { atGoal } from '../../src/sim/flight/flightPilot';
import { VernierZemPilot } from '../../src/sim/flight/vernier/zem';
import { flightTrackExtension } from '../../src/game/plotForecast';
import { ePilotKind, eFlightModelId } from '../../src/sim/flight/enums';

function flyOrder(ship: FlightState, limitSeconds: number): void {
  for (let tick = 0; tick < limitSeconds / SIM_DT; tick++) {
    stepFlightState(ship, SIM_DT);
    const route = ship.route;
    if (route?.finished) return;
    if (route && route.index === route.points.length - 1 && ship.flight.pilot.arrived) return;
  }
  throw new Error(`${ship.model} failed to arrive within ${limitSeconds}s: ${JSON.stringify(ship.s)}`);
}

test('M8 ZEM captures the first waypoint on its return from a 183 m/s outbound drift', function () {
  const ship = createFlightState(eFlightModelId.M8, ePilotKind.Zem);
  ship.s.vel = fromAngle(deg(90 - 5), 0.183);
  ship.s.heading = deg(90 - 185);
  ship.s.propellant = 939.02; // Total hydrogen shown in the original two-gauge flight report.
  const first = fromAngle(deg(90 - 185), 64);
  const last = add(first, vec(353, 70));
  goToPoint(ship, first);
  addRoutePoint(ship, last);
  stepFlightState(ship, SIM_DT);
  const goal = ship.flight.pilot.goal!;
  const deadline = ship.tick + ship.flight.pilot.ticksLeft;
  let farthest = 0;
  let before = ship.s;
  while (ship.route!.index === 0 && ship.tick <= deadline) {
    before = ship.s;
    stepFlightState(ship, SIM_DT);
    farthest = Math.max(farthest, length(sub(first, before.pos)));
  }
  expect(farthest).toBeGreaterThan(64); // Already moving away when the order was issued.
  expect(ship.route!.index).toBe(1);
  expect(atGoal(ship.flight.view(before), goal, SIM_DT)).toBe(true);
  flyOrder(ship, 1200);
  expect(atGoal(ship.flight.view(ship.s), { pos: last }, SIM_DT)).toBe(true);
  expect(ship.s.propellant).toBeGreaterThan(0);
});

for (const model of [eFlightModelId.M7, eFlightModelId.M8] as const) {
  test.each([ePilotKind.Zem, ePilotKind.BangBang, ePilotKind.Reactive] as const)(model + ' with %s completes a spinning diversion on the remaining 483.8 tonnes', function (pilot) {
    const ship = createFlightState(model, pilot);
    ship.s.propellant = 483.8;
    ship.s.vel = fromAngle(deg(90 - 236), 0.578);
    ship.s.heading = deg(90 - 167);
    ship.s.angVel = deg(3); // Angular speed is not displayed in the original report.
    goToPoint(ship, fromAngle(deg(90 - 263), 48));
    const last = vec(-800, -80);
    addRoutePoint(ship, last);
    const track = createFlightForecast().updateWithEnd(ship, ship.version, 600);
    expect(track.end.s.propellant).toBeLessThan(ship.s.propellant);
    if (pilot === ePilotKind.Zem) {
      // A scheduled axial turn can occupy this first ten-second preview.
      // It must advance the attitude, even when translation is still coasting.
      expect(track.end.s.heading).not.toBe(ship.s.heading);
    } else {
      expect(track.end.s.vel).not.toEqual(ship.s.vel);
    }
    expect(flightWorldView(track.end).status).toBe('active');
    // A reactive pilot can already be inside the first anchor's braking range.
    expect(flightTrackExtension(track)?.waypoints).toEqual(track.end.route!.points.slice(track.end.route!.index));
    for (let tick = 0; tick < track.end.tick; tick++) stepFlightState(ship, SIM_DT);
    expect(ship.s).toEqual(track.end.s);
    flyOrder(ship, 3600);
    expect(ship.route!.index).toBe(1);
    expect(atGoal(ship.flight.view(ship.s), { pos: last }, SIM_DT)).toBe(true);
    expect(ship.s.propellant).toBeGreaterThan(0);
  });
}

for (const model of [eFlightModelId.M7, eFlightModelId.M8] as const) {
  // ZEM may select a coast/turn phase; its fresh-order and clone contract is
  // covered separately in vernier-zem-plans.test.ts. These pilots retain the
  // immediate mixed-thrust policy exercised here.
  test.each([ePilotKind.BangBang, ePilotKind.Reactive] as const)(model + ' redirects thrust on the next tick during a turn with %s', function (pilot) {
    const ship = createFlightState(model, pilot);
    goToPoint(ship, vec(1, 1));
    for (let tick = 0; tick < 6; tick++) stepFlightState(ship, SIM_DT);
    expect(ship.s.vel.x).toBeGreaterThan(0);
    expect(Math.abs(ship.s.angVel)).toBeGreaterThan(0);

    const before = ship.s;
    goToPoint(ship, vec(-1, 1));
    stepFlightState(ship, SIM_DT);
    const impulse = sub(ship.s.vel, before.vel);
    expect(impulse.x).toBeLessThan(0);
    expect(impulse.y).toBeGreaterThan(0);
    expect(ship.thrust).toBeGreaterThan(0);
    expect(ship.rcsTranslation).toBeGreaterThan(0);
    expect(Math.abs(ship.rcsTorque)).toBeGreaterThan(0);
  });

  test.each([ePilotKind.Zem, ePilotKind.BangBang, ePilotKind.Reactive] as const)(model + ' flies an oblique route with %s', function (pilot) {
    const ship = createFlightState(model, pilot);
    goToPoint(ship, vec(1, 1));
    addRoutePoint(ship, vec(2, 0.5));
    stepFlightState(ship, SIM_DT);
    expect(ship.flight.pilot.kind).toBe(pilot);
    if (pilot === ePilotKind.Zem) {
      expect(ship.thrust).toBe(0);
      expect(ship.rcsTranslation).toBe(0);
      expect(ship.s.vel).toEqual(vec(0, 0));
    } else {
      expect(ship.thrust).toBeGreaterThan(0);
      expect(ship.rcsTranslation).toBeGreaterThan(0);
    }
    expect(Math.abs(ship.rcsTorque)).toBeGreaterThan(0);
    flyOrder(ship, 500);
    expect(ship.route!.index).toBe(1);
    if (ship.flight.pilot instanceof VernierZemPilot) {
      // The final braking turn must fit the scheduled leg on the first approach.
      expect(ship.flight.pilot.retimes).toBe(0);
    }
    expect(length(sub(ship.s.pos, vec(2, 0.5)))).toBeLessThan(1e-5);
    expect(length(ship.s.vel)).toBeLessThan(1e-7);
  });
}
