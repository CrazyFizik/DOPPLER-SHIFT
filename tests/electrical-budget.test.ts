import { describe, expect, it } from 'vitest';
import { SHIPS, massBudget } from '../src/sim/blueprints';
import { electricalBudget, radiatorIntensity, radiatorIntensityRange } from '../src/sim/ship/electricalBudget';
import { rankOf } from '../src/sim/ship/registry';

describe('installed electrical capacity', () => {
  it.each(Object.values(SHIPS))('$id sustains every fitted emitter and both identification bursts', (bp) => {
    const budget = electricalBudget(bp);
    expect(budget.burstReserve_MW).toBeCloseTo(0.07);
    expect(budget.maximum_MW).toBeLessThanOrEqual(budget.available_MW);
  });

  it('prices the reference corvette independently of radar pulse timing', () => {
    const budget = electricalBudget(SHIPS.burevestnik);
    expect(budget.hotel_MW).toBe(3);
    expect(budget.maximum_MW).toBeCloseTo(9.07);
    expect(budget.spare_MW).toBeCloseTo(0.93);
    const changedPulse = { ...SHIPS.burevestnik, radar: { ...SHIPS.burevestnik.radar,
      emission: { ...SHIPS.burevestnik.radar.emission, prf_kHz: 4, pulse_us: 5 } } };
    expect(electricalBudget(changedPulse)).toEqual(budget);
  });

  it.each(Object.values(SHIPS))('$id uses the same electrical loads for its IR envelope and active signature', (bp) => {
    const [minimum, maximum] = radiatorIntensityRange(bp);
    expect(radiatorIntensity(bp)).toBe(minimum);
    expect(radiatorIntensity(bp, { radar: true, fireControl: true, jammer: true, iff: true, transponder: true })).toBeCloseTo(maximum, 12);
    expect(radiatorIntensity(bp, { iff: true, transponder: true })).toBeGreaterThan(minimum);
  });

  it.each([
    ['swift', 186], ['chibis', 284], ['wayfarer', 1557], ['filin', 1637], ['beacon', 4550],
  ] as const)('%s retains its registered rank after generator sizing', (id, previousWetMass) => {
    expect(rankOf(massBudget(SHIPS[id]).wet)).toBe(rankOf(previousWetMass));
  });
});
