import { expect, it } from 'vitest';
import { massBudget, SHIPS } from '../src/sim/blueprints';
import { Passage } from '../src/game/ceres/Passage';

it('uses the fitted drive at departure mass, with a shared speed for a mixed group', () => {
  expect(Passage.Speed(SHIPS.trader)).toBeCloseTo(1.9028, 3);
  // Burevestnik's economic profile (7.8 km/s) lies above the level's escape ceiling.
  expect(Passage.Speed(SHIPS.burevestnik)).toBe(Passage.Ceiling);
  expect(Passage.Ceiling).toBeCloseTo(7.007, 3);
  expect(Passage.Speed(SHIPS.sentinel)).toBeCloseTo(2.600, 2);
  expect(Passage.Group([SHIPS.swift, SHIPS.pike])).toBeCloseTo(1.918, 2);
  expect(Passage.Group([SHIPS.swift, SHIPS.ravenIIB])).toBeCloseTo(2.660, 2);
});

it('reserves time for acceleration and braking as well as the distance between ports', () => {
  const time = Passage.Seconds(200_000, SHIPS.trader);
  expect(time).toBeGreaterThan(105_000);
  expect(time).toBeLessThan(115_000);
  expect(Passage.Seconds(0, SHIPS.trader)).toBe(0);
  expect(Passage.Seconds(2_000, SHIPS.trader)).toBeLessThan(4_000);
});

it('releases a fast courier to the ordinary helm when a return is affordable', () => {
  const hull = SHIPS.burevestnik;
  const normal = Passage.Speed(hull);
  expect(Passage.Dispatch(hull, 1, 200_000, normal, false)).toBe(normal);
  expect(Passage.Dispatch(hull, 1, 200_000, normal, true)).toBe(Infinity);
  expect(Passage.Dispatch(hull, 0.15, 200_000, normal, true)).toBe(normal);
  expect(Passage.Seconds(200_000, SHIPS.swift, Infinity)).toBeLessThan(Passage.Seconds(200_000, SHIPS.swift));
});

it('never plans a passage above the level ceiling, so a direct order is priced as it will be flown', () => {
  const hull = SHIPS.burevestnik;
  const cap = Passage.Ceiling;
  const accel = hull.thruster.engine.thrust_kN / massBudget(hull).wet / 1000;
  expect(Passage.Seconds(120_000, hull, Infinity)).toBe(Math.ceil(120_000 / cap + cap / accel));
  expect(Passage.Cost(hull, 1, 120_000, Infinity)).toBeCloseTo(2 * cap, 9);
  expect(Passage.Seconds(5_000, hull, Infinity)).toBeLessThan(5_000 / Math.sqrt(accel * 5_000) * 2 + 1);
});

it('prices an out-and-back assignment against usable delta-v rather than a tank percentage', () => {
  expect(Passage.Budget(SHIPS.swift, 0.4)).toBeCloseTo(18.46, 1);
  expect(Passage.Budget(SHIPS.burevestnik, 0.4)).toBeGreaterThan(100);
  expect(Passage.Budget(SHIPS.burevestnik, 0)).toBe(0);
  const speed = Passage.Speed(SHIPS.swift);
  expect(Passage.Cost(SHIPS.swift, 1, 250_000, speed)).toBeCloseTo(2 * speed);
  expect(Passage.Cost(SHIPS.burevestnik, 0.4, 5_000, Infinity))
    .toBeGreaterThan(Passage.Cost(SHIPS.burevestnik, 1, 5_000, Infinity));
});
