import { expect, it } from 'vitest';
import { designAcceleration, massBudget, SHIPS } from '../src/sim/blueprints';
import { Passage } from '../src/game/ceres/Passage';
import { CRUISE_DISTANCE_km } from '../src/sim/flight/speedLimit';

it('flies no faster than it can stop within its own radar sight, with a shared speed for a mixed group', () => {
  for (const bp of Object.values(SHIPS)) {
    expect(Passage.Speed(bp)).toBeCloseTo(Math.sqrt(designAcceleration(bp) * Math.min(CRUISE_DISTANCE_km, Passage.Sight(bp))), 12);
    expect(Passage.Sight(bp)).toBeLessThanOrEqual(bp.radar.maxRange_km);
  }
  // A larger hull is seen farther, so the same radar allows more speed.
  expect(Passage.Sight(SHIPS.pike)).toBeGreaterThan(Passage.Sight(SHIPS.burevestnik));
  // Every hull shares one braking distance, so the weaker drive sets a group's pace.
  expect(Passage.Speed(SHIPS.burevestnik)).toBe(Passage.Ceiling(SHIPS.burevestnik));
  expect(Passage.Group([SHIPS.swift, SHIPS.pike])).toBe(Passage.Speed(SHIPS.pike));
  expect(Passage.Speed(SHIPS.trader)).toBeLessThan(Passage.Speed(SHIPS.pike));
});

it('reserves time for acceleration and braking as well as the distance between ports', () => {
  const time = Passage.Seconds(200_000, SHIPS.trader);
  const cruise = Passage.Speed(SHIPS.trader);
  expect(time).toBeGreaterThan(200_000 / cruise);
  expect(time).toBeLessThan(200_000 / cruise + 2 * cruise / designAcceleration(SHIPS.trader));
  expect(Passage.Seconds(0, SHIPS.trader)).toBe(0);
  expect(Passage.Seconds(2_000, SHIPS.trader)).toBeLessThan(4_000);
});

it('releases a fast courier to the ordinary helm when a return is affordable', () => {
  const hull = SHIPS.burevestnik;
  const normal = Passage.Speed(hull);
  expect(Passage.Dispatch(hull, 1, 200_000, normal, false)).toBe(normal);
  expect(Passage.Dispatch(hull, 1, 200_000, normal, true)).toBe(Infinity);
  expect(Passage.Dispatch(hull, 0.15, 200_000, normal, true)).toBe(normal);
  // The cruise distance bounds an urgent passage too.
  expect(Passage.Seconds(200_000, SHIPS.trader, Infinity)).toBe(Passage.Seconds(200_000, SHIPS.trader));
});

it('never plans a passage above the cruise speed, so a direct order is priced as it will be flown', () => {
  const hull = SHIPS.burevestnik;
  const cap = Passage.Ceiling(hull);
  const accel = hull.thruster.engine.thrust_kN / massBudget(hull).wet / 1000;
  expect(Passage.Seconds(120_000, hull, Infinity)).toBe(Math.ceil(120_000 / cap + cap / accel));
  expect(Passage.Cost(hull, 1, 120_000, Infinity)).toBeCloseTo(2 * cap, 9);
  expect(Passage.Seconds(1_500, hull, Infinity)).toBeLessThan(1_500 / Math.sqrt(accel * 1_500) * 2 + 1);
});

it('prices an out-and-back assignment against usable delta-v rather than a tank percentage', () => {
  const swift = massBudget(SHIPS.swift);
  expect(Passage.Budget(SHIPS.swift, 0.4)).toBeCloseTo(SHIPS.swift.thruster.engine.exhaustVelocity_kms * Math.log1p(0.4 * swift.propellant / swift.dry), 9);
  expect(Passage.Budget(SHIPS.burevestnik, 0.4)).toBeGreaterThan(100);
  expect(Passage.Budget(SHIPS.burevestnik, 0)).toBe(0);
  const speed = Passage.Speed(SHIPS.swift);
  expect(Passage.Cost(SHIPS.swift, 1, 250_000, speed)).toBeCloseTo(2 * speed);
  // A lighter departure does not buy a faster peak: the helm keeps its full-load ceiling.
  expect(Passage.Cost(SHIPS.burevestnik, 0.4, 5_000, Infinity))
    .toBe(Passage.Cost(SHIPS.burevestnik, 1, 5_000, Infinity));
});
