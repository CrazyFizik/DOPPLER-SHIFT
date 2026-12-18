import { expect, it } from 'vitest';
import { SHIPS } from '../src/sim/blueprints';
import { Passage } from '../src/game/ceres/Passage';

it('uses the fitted drive at departure mass, with a shared speed for a mixed group', () => {
  expect(Passage.Speed(SHIPS.trader)).toBeCloseTo(1.9028, 3);
  expect(Passage.Speed(SHIPS.burevestnik)).toBeCloseTo(7.798, 2);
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
  expect(Passage.Seconds(200_000, hull, Infinity)).toBeLessThan(Passage.Seconds(200_000, hull));
});

it('prices an out-and-back assignment against usable delta-v rather than a tank percentage', () => {
  expect(Passage.Budget(SHIPS.swift, 0.4)).toBeCloseTo(18.46, 1);
  expect(Passage.Budget(SHIPS.burevestnik, 0.4)).toBeGreaterThan(100);
  expect(Passage.Budget(SHIPS.burevestnik, 0)).toBe(0);
  const speed = Passage.Speed(SHIPS.swift);
  expect(Passage.Cost(SHIPS.swift, 1, 250_000, speed)).toBeCloseTo(2 * speed);
  expect(Passage.Cost(SHIPS.burevestnik, 0.4, 200_000, Infinity))
    .toBeGreaterThan(Passage.Cost(SHIPS.burevestnik, 1, 200_000, Infinity));
});
