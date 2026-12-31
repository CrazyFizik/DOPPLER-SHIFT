import { expect, test } from 'vitest';
import { Waveform } from '../../../src/sim/sensors/Waveform';

test('the search PRF leaves the search range unambiguous', () => {
  expect(Waveform.SearchPrf_Hz(20_000)).toBeCloseTo(7.5, 1);
  expect(Waveform.SearchPrf_Hz(60_000)).toBeCloseTo(2.5, 1);
});

test('an echo beyond the unambiguous range folds back into it', () => {
  expect(Waveform.FoldedRange_km(25_000, Waveform.SearchPrf_Hz(20_000))).toBeCloseTo(5_000, 6);
  expect(Waveform.FoldedRange_km(15_000, Waveform.SearchPrf_Hz(20_000))).toBeCloseTo(15_000, 6);
});

test('radial speed aliases at λ·PRF/4, and a target at a blind speed merges with the clutter', () => {
  const prf = 10_000, band = 3;
  const limit = 299_792.458 / (band * 1e9) * prf / 4;
  expect(Waveform.AliasedRadial(0.9 * limit, prf, band)).toBeCloseTo(0.9 * limit, 9);
  expect(Waveform.AliasedRadial(1.1 * limit, prf, band)).toBeCloseTo(-0.9 * limit, 9);
  expect(Waveform.BlindSpeedGap(4 * limit, 0, prf, band)).toBeCloseTo(0, 9);
  expect(Waveform.BlindSpeedGap(limit, 0, prf, band)).toBeCloseTo(limit, 9);
});

test('an echo returning during the pulse is eclipsed', () => {
  const prf = Waveform.SearchPrf_Hz(20_000);
  expect(Waveform.Eclipsed(20_000 + 10, prf, 0.01)).toBe(true);
  expect(Waveform.Eclipsed(10_000, prf, 0.01)).toBe(false);
});

test('coherent burst helpers compute CPI, Doppler resolution, time-bandwidth and MTI blind share consistently', () => {
  expect(Waveform.CoherentTime_s(1, 12_500, 20)).toBeCloseTo(20e-6, 12);
  expect(Waveform.CoherentTime_s(7, 12_500, 20)).toBeCloseTo(6 / 12_500 + 20e-6, 12);
  expect(Waveform.TimeBandwidth(20, 3)).toBeCloseTo(1, 2);
  expect(Waveform.TimeBandwidth(10, 1)).toBeCloseTo(1.5, 2);
  expect(Waveform.UnambiguousRange_km(12_500)).toBeCloseTo(299_792.458 / 25_000, 9);
  const res = Waveform.SearchDopplerResolution_kms(9.4, 3, 25_000, 10);
  const span = Waveform.RadialSpan_kms(25_000, 9.4);
  expect(Waveform.MtiBlindFraction(0.2 * res, 25_000, 9.4)).toBeCloseTo(0.4 * res / span, 12);
});
