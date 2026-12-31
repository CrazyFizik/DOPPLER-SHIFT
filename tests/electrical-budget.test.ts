import { describe, expect, it } from 'vitest';
import { SHIPS, massBudget } from '../src/sim/blueprints';
import { electricalBudget, radiatorIntensity, radiatorIntensityRange } from '../src/sim/ship/electricalBudget';
import { rankOf } from '../src/sim/ship/registry';
import { eShipRank } from '../src/sim/ship/enums';

describe('installed electrical capacity', () => {
  it.each(Object.values(SHIPS))('$id sustains every fitted emitter and both identification bursts', (bp) => {
    const budget = electricalBudget(bp);
    // The loudest interrogator (Red: 36 W average / 0.3 + 30 kW) and a reply (10.8 W / 0.3 + 10 kW).
    expect(budget.burstReserve_MW).toBeCloseTo(0.03012 + 0.010036, 12);
    expect(budget.maximum_MW).toBeLessThanOrEqual(budget.available_MW);
  });

  it('prices the reference corvette independently of radar pulse timing', () => {
    const budget = electricalBudget(SHIPS.burevestnik);
    expect(budget.hotel_MW).toBe(3);
    // Each transmitter draws its average output over 30 % efficiency plus its hotel load:
    // NSR-400L 100/0.3 + 50 kW, FCR-200Ku 20/0.3 + 20 kW, the 0.5 kW jammer 0.5/0.3 + 40 kW.
    expect(budget.radar_MW).toBeCloseTo(0.1 / 0.3 + 0.05, 12);
    expect(budget.fireControl_MW).toBeCloseTo(0.02 / 0.3 + 0.02, 12);
    expect(budget.jammer_MW).toBeCloseTo(0.0005 / 0.3 + 0.04, 12);
    expect(budget.maximum_MW).toBeCloseTo(3.55);
    expect(budget.spare_MW).toBeCloseTo(6.45);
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

  it('Swift retains rank IV with its fitted electrical plant', () => {
    expect(rankOf(massBudget(SHIPS.swift).wet)).toBe(eShipRank.IV);
  });
});
