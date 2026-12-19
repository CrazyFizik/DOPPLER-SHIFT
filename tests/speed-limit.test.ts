import { describe, expect, it } from 'vitest';
import { escapeSpeed, orderSpeedLimit, solarEscapeExcess, viewSpeedLimit } from '../src/sim/flight/speedLimit';
import { createRoute, routeGoalForStep } from '../src/sim/flight/route';
import { atGoal } from '../src/sim/flight/flightPilot';
import { ePilotKind } from '../src/sim/flight/enums';
import { createDefaultFlight, createFlightForecast, goToPoint, setFlightStep, stepFlightState } from '../src/sim/ship/flightState';
import { applyOrder } from '../src/sim/ship/spaceShip';
import { createCeresRun, createSectorRun } from '../src/game/sector';
import { CERES } from '../src/game/ceres/tuning';
import { length } from '../src/sim/vec';

describe('order speed limits', () => {
  function plotEast(distance: number, keep: boolean) {
    const { duel: { player, encounter } } = createCeresRun(undefined, 7);
    const ship = player.helm;
    setFlightStep(ship, 1);
    ship.keepCourse = keep;
    const point = { x: ship.s.pos.x + distance, y: ship.s.pos.y };
    // A 20,000 km NAV view on a 776 by 670 pixel plot.
    const viewRadius_km = 20_000 * 670 / (2 * 776);
    applyOrder(player, { kind: 'goTo', point, viewRadius_km }, 0, encounter.speedCeiling);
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
  });

  it('forecasts the actual stop at 20,000 km after matching the moving cruise reference', () => {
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

  it('lets a ship accelerate and stop within the view radius, never above the ceiling', () => {
    expect(viewSpeedLimit(0.002869, 10_000)).toBeCloseTo(5.36, 2);
    expect(orderSpeedLimit(0.002869, 10_000, 7)).toBeCloseTo(5.36, 2);
    expect(orderSpeedLimit(0.002869, 100_000, 7)).toBe(7);
    expect(orderSpeedLimit(0.002869, undefined, 7)).toBe(7);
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
        peak = Math.max(peak, length(ship.s.vel));
        farthest = Math.max(farthest, ship.s.pos.x);
        if (ship.flight.pilot.arrived && ship.route?.cruise?.active === false) break;
      }
      expect(length(ship.s.vel)).toBeLessThan(1e-3);
      expect(Math.abs(ship.s.pos.x - distance)).toBeLessThan(1);
      expect(farthest - distance).toBeLessThan(1);
      expect(peak).toBeLessThan(1.03 * limit);
      // Within 2 % of the ideal burn, coast, burn time d/V + V/A.
      expect(t).toBeLessThan(1.02 * (distance / limit + limit / accel));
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

  it('fixes the limit of a plotted order from the view and the level ceiling', () => {
    const run = createSectorRun();
    const ceiling = run.duel.encounter.speedCeiling!;
    expect(ceiling).toBeCloseTo(7.0, 1);
    const player = run.duel.player;
    const accel = player.helm.flight.view(player.helm.s).accel;
    applyOrder(player, { kind: 'goTo', point: { x: 5_000, y: 0 }, viewRadius_km: 2_000 }, 0, ceiling);
    expect(player.helm.route?.speedLimit).toBeCloseTo(Math.sqrt(accel * 2_000), 9);
    applyOrder(player, { kind: 'addPoint', point: { x: 9_000, y: 0 } }, 0, ceiling);
    expect(player.helm.route?.speedLimit).toBe(ceiling);
  });
});
