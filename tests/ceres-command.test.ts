import { expect, it } from 'vitest';
import { SHIPS } from '../src/sim/blueprints';
import { createSpaceShip } from '../src/sim/ship/spaceShip';
import { eSide } from '../src/sim/ship/enums';
import { ShipRating } from '../src/sim/ai/ShipRating';
import { CeresChart } from '../src/game/ceres/CeresChart';
import { CERES } from '../src/game/ceres/tuning';
import { SensorTuning } from '../src/sim/sensors/SensorTuning';
import { CeresCommand } from '../src/game/ceres/CeresCommand';

it('rates work a hull can do independently of class lettering and current damage', () => {
  const fresh = ShipRating.Design(SHIPS.burevestnik);
  expect(fresh).toBe(100);
  expect(ShipRating.Design(SHIPS.sentinel)).toBeGreaterThan(fresh * 1.5);
  expect(ShipRating.Design(SHIPS.swift)).toBeLessThan(ShipRating.Design(SHIPS.pike));
  expect(ShipRating.Design(SHIPS.trader)).toBe(0);
  expect(ShipRating.Design(SHIPS.bogatyr)).toBe(0);
  const ship = createSpaceShip(41, { side: eSide.Blue, hullNumber: 41 }, { orders: () => [] });
  expect(ShipRating.Available(ship)).toBe(fresh);
  ship.units.hull.structure.SetIntegrityFraction(30 / 100);
  expect(ShipRating.Available(ship)).toBeLessThan(fresh / 2);
  ship.helm.s.propellant = 0;
  expect(ShipRating.Available(ship)).toBe(0);
  expect(ShipRating.Design(ship.blueprint)).toBe(fresh);
});

it('derives berth positions from absolute time and keeps all long lanes usable', () => {
  for (let seed = 1; seed <= 80; seed++) {
    const chart = new CeresChart(seed);
    const replay = new CeresChart(seed);
    const home = chart.Map.bases[0];
    expect(home.pos).toEqual({ x: 0, y: 0 });
    const positions = chart.Map.bases.map(b => ({ ...b.pos }));
    for (const port of chart.Map.bases.slice(0, 4)) {
      const radius = Math.hypot(port.pos.x - chart.Center.x, port.pos.y - chart.Center.y);
      const [near, far] = port.side === eSide.Neutral ? CERES.civilRange : CERES.navyRange;
      expect(radius).toBeLessThanOrEqual(far);
      expect(radius).toBeGreaterThanOrEqual(near);
      // No station picture reaches the inner depots.
      expect(radius - CERES.orbits[1]).toBeGreaterThanOrEqual(SensorTuning.contactRange_km);
      expect(Math.hypot(port.pos.x, port.pos.y)).toBeLessThan(chart.Map.radius_km);
    }
    chart.Update(60);
    chart.Update(86_400);
    replay.Update(86_400);
    expect(chart.Map).toEqual(replay.Map);
    for (const orbit of chart.Orbits) {
      const b = chart.Map.bases[orbit.Base];
      expect(Math.hypot(b.pos.x - chart.Center.x, b.pos.y - chart.Center.y)).toBeCloseTo(orbit.Radius_km, 6);
      expect(b.pos).not.toEqual(positions[b.id]);
    }
    for (const lane of chart.Map.lanes) {
      const p = chart.Map.bases[lane.from].pos, q = chart.Map.bases[lane.to].pos;
      // Haulani may swing towards a station, but never into its berth's own approaches.
      expect(Math.hypot(p.x - q.x, p.y - q.y)).toBeGreaterThan(CERES.navyRange[0] - CERES.orbits[2]);
    }
  }
});

it('ramps commitment on the campaign clock, with a separate response to disruption', () => {
  const initial = CeresCommand.Pressure(0, 0);
  const oneDay = CeresCommand.Pressure(86_400, 0);
  expect(initial).toBeLessThan(oneDay);
  expect(CeresCommand.Pressure(3600, 0) - initial).toBeLessThan(0.1);
  expect(CeresCommand.Pressure(86_400, 1)).toBeGreaterThan(oneDay);
  expect(CeresCommand.Pressure(864_000, 0)).toBeGreaterThan(oneDay);
  expect(CeresCommand.Pressure(1e9, 1)).toBeLessThanOrEqual(1);
});
