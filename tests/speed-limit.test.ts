import { describe, expect, it } from 'vitest';
import { blueprintSummary, SHIPS } from '../src/sim/blueprints';
import { CRUISE_DISTANCE_km, escapeSpeed, orderSpeedLimit, pursuitReach, solarEscapeExcess, viewSpeedLimit } from '../src/sim/flight/speedLimit';
import { createRoute, routeGoalForStep } from '../src/sim/flight/route';
import { atGoal } from '../src/sim/flight/flightPilot';
import { eFlightModelId, ePilotKind } from '../src/sim/flight/enums';
import {
  addRoutePoint, createDefaultFlight, createFlightForecast, createFlightState, flightDeltaV, goToPoint, setAccelLimit, setFlightStep, stepFlightState,
} from '../src/sim/ship/flightState';
import { flightTrackExtension } from '../src/game/plotForecast';
import { applyOrder } from '../src/sim/ship/spaceShip';
import { createCeresRun, createSectorRun } from '../src/game/sector';
import { Passage } from '../src/game/ceres/Passage';
import { CERES } from '../src/game/ceres/tuning';
import { TORPEDOES } from '../src/sim/weapons/catalog/TorpedoCatalogue';
import { add, deg, dot, fromAngle, length, normalize, sub, type Vec2 } from '../src/sim/vec';

const bearing = (degrees: number, magnitude: number) => fromAngle(deg(90 - degrees), magnitude);

/** The moving-order geometry is laid out for a helm commanding 2.869 m/s², whatever the fleet's designs. */
const SCENARIO_ACCEL = 0.002869;

function movingOrder(distance: number, course: number, speed: number, destination: number, limit: number) {
  const ship = createDefaultFlight();
  setFlightStep(ship, 1);
  setAccelLimit(ship, SCENARIO_ACCEL);
  ship.keepCourse = true;
  ship.s.heading = deg(90 - course);
  ship.s.vel = bearing(course, speed);
  const point = bearing(destination, distance);
  goToPoint(ship, point, limit);
  return { ship, point };
}

function checkFirstPass(ship: ReturnType<typeof createDefaultFlight>, point: Vec2) {
  const direction = normalize(sub(point, ship.s.pos));
  let peak = length(ship.s.vel);
  const remaining = () => dot(sub(point, ship.s.pos), direction);
  for (let i = 0; i < 12_000 && remaining() > 0; i++) {
    stepFlightState(ship);
    peak = Math.max(peak, length(ship.s.vel));
  }
  expect(remaining()).toBeLessThanOrEqual(0);
  const { vel, propellant } = ship.s;
  expect(dot(vel, direction)).toBeGreaterThan(0);
  stepFlightState(ship);
  expect(ship.route?.finished).toBe(true);
  for (let i = 0; i < 2_300; i++) stepFlightState(ship);
  expect(ship.s.vel).toEqual(vel);
  // The rotation jets may still arrest the last slew.
  expect(propellant - ship.s.propellant).toBeLessThan(0.01);
  expect(peak).toBeLessThanOrEqual(ship.route!.speedLimit + 1e-9);
  return peak;
}

describe('order speed limits', () => {
  const start = createDefaultFlight();
  setAccelLimit(start, SCENARIO_ACCEL);
  const viewLimit = viewSpeedLimit(start.flight.view(start.s).accel, 10_000 * 1270 / (2 * 1624));

  it('leaves every step of a sub-limit oblique KEEP transfer unchanged', () => {
    const { ship, point } = movingOrder(3_500, 43, 1.262, 46, viewLimit);
    const free = movingOrder(3_500, 43, 1.262, 46, Infinity).ship;
    let peak = 0;
    for (let i = 0; i < 1_500; i++) {
      stepFlightState(free);
      stepFlightState(ship);
      peak = Math.max(peak, length(free.s.vel));
      expect(ship.s).toEqual(free.s);
      expect(ship.flight.pilot.goal?.pos).toEqual(point);
    }
    expect(peak).toBeLessThan(viewLimit);
    expect(ship.route?.finished).toBe(true);
  });

  it.each([[4_000, 43, 1.262, 46], [4_500, 223, 1, 220], [30_000, 0, 0, 222]])(
    'limits a %i km KEEP transfer from %i degrees without a return burn', (distance, course, speed, destination) => {
      const { ship, point } = movingOrder(distance, course, speed, destination, viewLimit);
      stepFlightState(ship);
      expect(ship.flight.pilot.goal?.pos).toEqual(point);
      expect(checkFirstPass(ship, point)).toBeCloseTo(viewLimit, 5);
    });

  it('flies through an oblique replot from a departure burn without chasing the old marker', () => {
    const ship = createDefaultFlight();
    setFlightStep(ship, 1);
    goToPoint(ship, bearing(222, 6_000), 4.75);
    for (let i = 0; i < 2_160; i++) stepFlightState(ship);
    const point = bearing(221, 7_525);
    ship.keepCourse = true;
    goToPoint(ship, point, viewSpeedLimit(ship.flight.view(ship.s).accel, 3_910));
    checkFirstPass(ship, point);
  });

  it.each([0, 45, 90])('meets a capped VIA on the first pass through a %i degree bend', turn => {
    const { ship, point } = movingOrder(10_000, 43, 0, 43, 3.35);
    const end = add(point, bearing(43 + turn, 8_000));
    addRoutePoint(ship, end, 3.35);
    let peak = 0;
    let closest = Infinity;
    let backwards = false;
    for (let i = 0; i < 4_500 && ship.route!.index === 0; i++) {
      stepFlightState(ship);
      peak = Math.max(peak, length(ship.s.vel));
      closest = Math.min(closest, length(sub(ship.s.pos, point)));
      if (dot(ship.s.vel, point) < 0) backwards = true;
    }
    expect(backwards).toBe(false);
    expect(closest).toBeLessThan(0.002);
    expect(ship.route!.index).toBe(1);
    expect(peak).toBeLessThanOrEqual(3.35 + 1e-9);
    checkFirstPass(ship, end);
  });

  it.each([ePilotKind.BangBang, ePilotKind.Zem])('flies all three capped VIA turns on the first pass and stops with fuel (%s)', pilot =>
  {
    const ship = createFlightState(eFlightModelId.M8, pilot, undefined, SHIPS.pike);
    setFlightStep(ship, 1);
    ship.s.heading = 0;
    const side = 30_000;
    const limit = 3;
    goToPoint(ship, { x: side, y: 0 }, limit);
    addRoutePoint(ship, { x: side, y: side }, limit);
    addRoutePoint(ship, { x: 0, y: side }, limit);
    addRoutePoint(ship, { x: 0, y: 0 }, limit);

    const route = ship.route!;
    const passages: number[] = [];
    let peak = 0;
    let minimumProgress = Infinity;
    const timeout = 2 * route.points.length * side / limit;
    for (let t = 0; t < timeout && ship.s.propellant > 0; t++)
    {
      stepFlightState(ship);
      peak = Math.max(peak, length(ship.s.vel));
      const start = route.index === 0 ? route.start : route.points[route.index - 1];
      const along = dot(ship.s.vel, sub(route.points[route.index], start)) / side;
      minimumProgress = Math.min(minimumProgress, along);
      if (route.cruise?.turn?.left === 0)
      {
        const goal = route.legOrder!.goal;
        expect(atGoal(ship.flight.view(ship.s), goal, ship.dt), `VIA ${route.index + 1} at ${ship.tick} s`).toBe(true);
        passages.push(route.index);
      }
      if (route.index === 3 && !route.cruise?.active && ship.flight.pilot.arrived) break;
    }
    expect(passages).toEqual([0, 1, 2]);
    expect(peak).toBeLessThanOrEqual(limit + 1e-9);
    expect(minimumProgress).toBeGreaterThanOrEqual(-1e-9);
    expect(atGoal(ship.flight.view(ship.s), { pos: { x: 0, y: 0 } }, ship.dt)).toBe(true);
    expect(ship.s.propellant).toBeGreaterThan(0);
  });

  it('joins the forward course instead of reversing after an unreachable late turn', () => {
    const { ship } = movingOrder(6_000, 0, 0, 222, 4.75);
    for (let i = 0; i < 2_500; i++) stepFlightState(ship);
    const point = bearing(221, 7_525);
    const direction = normalize(sub(point, ship.s.pos));
    const side = { x: -direction.y, y: direction.x };
    goToPoint(ship, point, viewSpeedLimit(ship.flight.view(ship.s).accel, 3_910));
    expect(length(ship.s.vel)).toBeGreaterThan(ship.route!.speedLimit);
    let minProgress = Infinity;
    let crossed = false;
    for (let i = 0; i < 4_000 && !ship.route!.finished; i++) {
      stepFlightState(ship);
      minProgress = Math.min(minProgress, dot(ship.s.vel, direction));
      if (!crossed && dot(sub(ship.s.pos, point), direction) > 0) {
        crossed = true;
        expect(Math.abs(dot(sub(ship.s.pos, point), side))).toBeGreaterThan(50);
        expect(ship.route!.finished).toBe(false);
      }
    }
    expect(crossed).toBe(true);
    expect(minProgress).toBeGreaterThan(0);
    expect(ship.route!.finished).toBe(true);
    expect(Math.abs(dot(sub(ship.s.pos, point), side))).toBeLessThan(0.01);
    expect(Math.abs(dot(ship.s.vel, side))).toBeLessThan(1e-5);
  });

  function plotEast(distance: number, keep: boolean) {
    const { duel: { player, encounter } } = createCeresRun(undefined, 7);
    const ship = player.helm;
    setFlightStep(ship, 1);
    ship.keepCourse = keep;
    const point = { x: ship.s.pos.x + distance, y: ship.s.pos.y };
    // A 20,000 km NAV view on a 776 by 670 pixel plot.
    const viewRadius_km = 20_000 * 670 / (2 * 776);
    applyOrder(player, { kind: 'goTo', point, viewRadius_km }, 0, encounter.cruiseDistance_km);
    return { ship, point };
  }

  it.each([6_000, 9_500])('flies through the first KEEP crossing at %i km and coasts', distance => {
    const { ship, point } = plotEast(distance, true);
    for (let i = 0; i < 4_000 && ship.s.pos.x < point.x; i++) stepFlightState(ship);
    expect(ship.s.pos.x).toBeGreaterThanOrEqual(point.x);
    expect(ship.s.pos.y).toBeCloseTo(point.y, 3);
    expect(ship.s.vel.x).toBeGreaterThan(0);
    stepFlightState(ship);
    expect(ship.route?.finished).toBe(true);
    const { propellant, vel } = ship.s;
    for (let i = 0; i < 120; i++) stepFlightState(ship);
    expect(ship.s.vel).toEqual(vel);
    expect(ship.s.propellant).toBe(propellant);
  });

  it('credits a pilot that meets the capped KEEP velocity exactly at the marker', () => {
    const pos = { x: 9_500, y: 0 };
    const vel = { x: 4, y: 0 };
    const route = createRoute({ x: 0, y: 0 }, [pos], 4);
    const pilot = {
      kind: ePilotKind.BangBang, goal: { pos, arrive: vel },
      routeVelocity: () => ({ x: 5, y: 0 }), hasArrived: atGoal,
    };
    const ship = { pos, vel, accel: 0.003 };
    expect(routeGoalForStep(route, pilot, ship.accel, ship, false, 1)).toBeNull();
    expect(route.finished).toBe(true);
  });

  it('does not count flying past the KEEP marker far off its course', () => {
    const { ship, point } = plotEast(9_500, true);
    stepFlightState(ship);
    ship.s.pos = { x: point.x - 1, y: point.y + 100 };
    ship.s.vel = { x: 4, y: 0 };
    stepFlightState(ship);
    expect(ship.s.pos.x).toBeGreaterThan(point.x);
    stepFlightState(ship);
    expect(ship.route?.finished).toBe(false);
    const track = createFlightForecast().updateWithEnd(ship, ship.version, 2);
    expect(flightTrackExtension(track)?.waypoints).toEqual([]);
    addRoutePoint(ship, add(point, { x: 5_000, y: 0 }), ship.route!.speedLimit);
    expect(ship.route?.index).toBe(1);
  });

  it('forecasts the actual stop at 20,000 km through the coast at the speed limit', () => {
    const { ship, point } = plotEast(20_000, false);
    const { end, stopped } = createFlightForecast().updateWithEnd(ship, ship.version, 8_000);
    expect(stopped).toBe(true);
    expect(end.s.pos.x).toBeCloseTo(point.x, 3);
    expect(end.s.pos.y).toBeCloseTo(point.y, 3);
    expect(length(end.s.vel)).toBeLessThan(1e-3);
  });

  it('derives both Ceres anchors from celestial mechanics', () => {
    expect(escapeSpeed(CERES.mu, CERES.radius)).toBeCloseTo(0.516, 2);
    expect(solarEscapeExcess(CERES.sunMu, CERES.semiMajorAxis, CERES.eccentricity)).toBeCloseTo(7.0, 1);
    // Perihelion is the tightest point of the orbit: the mean distance needs more.
    expect(solarEscapeExcess(CERES.sunMu, CERES.semiMajorAxis, 0)).toBeGreaterThan(7.3);
  });

  it('lets a ship accelerate and stop within the view radius, never beyond the cruise distance', () => {
    expect(viewSpeedLimit(0.002869, 10_000)).toBeCloseTo(5.36, 2);
    expect(orderSpeedLimit(0.002869, 10_000, 20_000)).toBeCloseTo(5.36, 2);
    expect(orderSpeedLimit(0.002869, 100_000, 10_000)).toBeCloseTo(5.36, 2);
    expect(orderSpeedLimit(0.002869, undefined, 10_000)).toBeCloseTo(5.36, 2);
    expect(orderSpeedLimit(0.002869, undefined, Infinity)).toBe(Infinity);
    expect(orderSpeedLimit(0, undefined, 10_000)).toBe(0);
  });

  it('takes the cruise distance from Enceladus', () => {
    // Clear chord across Enceladus's Hill sphere: orbit 237,948 km, e 0.0047, masses in kg, radius 252 km.
    const hill = 237_948 * (1 - 0.0047) * Math.cbrt(1.08e20 / (3 * 5.683e26));
    expect(2 * Math.sqrt(hill ** 2 - 252 ** 2) / CRUISE_DISTANCE_km).toBeCloseTo(1, 1);
  });

  it('keeps the cruise distance within reach of a SARH round and the fuel of a formation ship', () => {
    const { deltaV_kms, accel_kms2 } = TORPEDOES.sarh.motor;
    // Kinematic upper bound. The actual controller and fuse are exercised by the flight budget tests.
    const reach = pursuitReach(deltaV_kms, accel_kms2, 0.00981);
    expect(reach).toBeGreaterThan(CRUISE_DISTANCE_km);
    expect(reach).toBeLessThan(2 * CRUISE_DISTANCE_km);
    // There and back, two inspections and one reversal: five times 2v.
    for (const bp of [SHIPS.swift, SHIPS.pike, SHIPS.ravenIIB]) {
      expect(Passage.Budget(bp, 1), bp.name).toBeGreaterThan(10 * Passage.Ceiling(bp));
    }
  });

  it('gives the greatest gap a torpedo closes on a ship running from matched speed', () => {
    const [impulse, boost] = [6, 0.06];
    for (const flight of [0.001, 0.005, 0.00981]) {
      let [round, target, roundSpeed, targetSpeed, closed] = [0, 0, 0, 0, 0];
      for (let t = 0; t < 1.2 * impulse / flight; t++) {
        const next = Math.min(impulse, roundSpeed + boost);
        round += (roundSpeed + next) / 2;
        target += targetSpeed + flight / 2;
        roundSpeed = next;
        targetSpeed += flight;
        closed = Math.max(closed, round - target);
      }
      expect(pursuitReach(impulse, boost, flight) / closed).toBeCloseTo(1, 3);
    }
    expect(pursuitReach(impulse, boost, boost)).toBe(0);
    expect(pursuitReach(impulse, boost, 0)).toBe(Infinity);
  });

  it('brakes on the first approach when the limit clips the last part of the acceleration burn', () =>
  {
    const ship = createDefaultFlight(SHIPS.burevestnik);
    setFlightStep(ship, 1);
    ship.s.heading = 0;
    const point = { x: 2_000, y: 0 };
    const limit = 4;
    const budget = flightDeltaV(ship);
    goToPoint(ship, point, limit);
    let peak = 0;
    let farthest = 0;
    for (let tick = 0; tick < 1_200 && !ship.flight.pilot.arrived; tick++)
    {
      stepFlightState(ship);
      peak = Math.max(peak, length(ship.s.vel));
      farthest = Math.max(farthest, ship.s.pos.x);
    }
    expect(peak).toBeCloseTo(limit, 9);
    expect(farthest - point.x).toBeLessThan(0.001);
    expect(atGoal(ship.flight.view(ship.s), { pos: point }, ship.dt)).toBe(true);
    // Two burns and pointing, with less than a third burn's worth of propellant spent.
    expect(budget - flightDeltaV(ship)).toBeLessThan(3 * limit);
  });

  it('flies a long leg burn, coast, burn at the limit and stops on the point', () => {
    for (const [distance, limit] of [[3_000, 2], [20_000, 7]] as const) {
      const ship = createDefaultFlight();
      setFlightStep(ship, 1);
      goToPoint(ship, { x: distance, y: 0 }, limit);
      const accel = ship.flight.view(ship.s).accel;
      let peak = 0;
      let farthest = 0;
      let t = 0;
      for (; t < 20_000; t++) {
        stepFlightState(ship);
        if (t === 0) expect(ship.flight.pilot.goal?.pos).toEqual({ x: distance, y: 0 });
        peak = Math.max(peak, length(ship.s.vel));
        farthest = Math.max(farthest, ship.s.pos.x);
        if (ship.flight.pilot.arrived && ship.route?.cruise?.active === false) break;
      }
      expect(length(ship.s.vel)).toBeLessThan(1e-3);
      expect(Math.abs(ship.s.pos.x - distance)).toBeLessThan(1);
      expect(farthest - distance).toBeLessThan(1);
      expect(peak).toBeLessThanOrEqual(limit + 1e-9);
      // Within 2 % of the ideal burn, coast, burn time d/V + V/A, plus the one flip between the burns.
      expect(t).toBeLessThan(1.02 * (distance / limit + limit / accel) + blueprintSummary(ship.blueprint).flipTime_s);
    }
  });

  it('leaves a leg the transfer flies below the limit to its own point', () => {
    const ship = createDefaultFlight();
    setFlightStep(ship, 1);
    goToPoint(ship, { x: 500, y: 0 }, 7);
    stepFlightState(ship);
    expect(ship.route?.cruise?.active).toBe(false);
    expect(ship.flight.pilot.goal?.pos).toEqual({ x: 500, y: 0 });
  });

  it('fixes the limit of a plotted order from the view and the cruise distance', () => {
    const run = createSectorRun();
    const cruise = run.duel.encounter.cruiseDistance_km!;
    expect(cruise).toBe(CRUISE_DISTANCE_km);
    const player = run.duel.player;
    const accel = player.helm.flight.view(player.helm.s).accel;
    applyOrder(player, { kind: 'goTo', point: { x: 5_000, y: 0 }, viewRadius_km: 1_000 }, 0, cruise);
    expect(player.helm.route?.speedLimit).toBeCloseTo(Math.sqrt(accel * 1_000), 9);
    applyOrder(player, { kind: 'addPoint', point: { x: 9_000, y: 0 } }, 0, cruise);
    expect(player.helm.route?.speedLimit).toBeCloseTo(Math.sqrt(accel * cruise), 9);
  });
});
