import { describe, expect, it } from 'vitest';
import { SHIPS, massBudget } from '../src/sim/blueprints';
import { electricalBudget, radiatorIntensity, radiatorIntensityRange } from '../src/sim/ship/electricalBudget';
import { rankOf } from '../src/sim/ship/registry';
import { eShipRank } from '../src/sim/ship/enums';

describe('installed electrical capacity', () => {
  it.each(Object.values(SHIPS))('$id sustains every fitted emitter and both identification bursts', (bp) => {
    const budget = electricalBudget(bp);
    // The loudest interrogator (Red: 4.5 kW average / 0.2 + 30 kW) and a reply (1.35 kW / 0.2 + 10 kW).
    expect(budget.burstReserve_MW).toBeCloseTo(0.0525 + 0.01675, 12);
    expect(budget.maximum_MW).toBeLessThanOrEqual(budget.available_MW);
  });

  it('prices the reference corvette independently of radar pulse timing', () => {
    const budget = electricalBudget(SHIPS.burevestnik);
    expect(budget.hotel_MW).toBe(3);
    // Each transmitter draws its average output over 20 % efficiency plus its hotel load:
    // MR-25 480/0.2 + 50 kW, Mk II 200/0.2 + 20 kW, the 2 kW jammer 2/0.2 + 40 kW.
    expect(budget.radar_MW).toBeCloseTo(2.45, 12);
    expect(budget.fireControl_MW).toBeCloseTo(1.02, 12);
    expect(budget.jammer_MW).toBeCloseTo(0.05, 12);
    expect(budget.maximum_MW).toBeCloseTo(6.59);
    expect(budget.spare_MW).toBeCloseTo(3.41);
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
