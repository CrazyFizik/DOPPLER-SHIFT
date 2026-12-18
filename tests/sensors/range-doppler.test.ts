// Doppler in the search and LOCK receivers: the filter bank, the incoherent wide filter, the
// chirp's range–Doppler coupling and the LOCK's velocity gate.
import { expect, test } from 'vitest';
import type { Environment } from '../../src/sim/environment';
import { createRng } from '../../src/sim/rng';
import { eRadarProcessing, eRangeDoppler } from '../../src/sim/sensors/enums';
import { RADARS, type RadarBlueprint } from '../../src/sim/sensors/radarBlueprints';
import { createRadar, searchDopplerResponse, searchRangeDopplerCoupling, stepLockDwell, stepRadar, type RadarPlot } from '../../src/sim/sensors/radar';
import { Waveform } from '../../src/sim/sensors/Waveform';
import { REFERENCE_RADAR } from '../fixtures/radar';
import { at } from '../fixtures/sensors';

const open: Environment = { fields: [], objects: [], nextId: 2000 };
const fitted = (set: (typeof RADARS)[keyof typeof RADARS]): RadarBlueprint => ({ ...set, fireControl: REFERENCE_RADAR.fireControl });
/** The search bank's filter spacing in RV, km/s: half the bandwidth. */
const spacing = (spec: RadarBlueprint) => Waveform.Bandwidth_Hz(spec.rangeResolution_km) / 2 / Waveform.DopplerShift_Hz(1, spec.emission.band_GHz);

test('the coupling is 2·τ·f₀·ΔR / c: km of range per km/s of RV; a plain pulse has none', () =>
{
  expect(Waveform.RangeDopplerCoupling_s(20, 9.4, 2)).toBeCloseTo(2 * 20e-6 * 9.4e9 * 2 / 299_792.458, 9);
  expect(searchRangeDopplerCoupling(fitted(RADARS.mr25))).toBeCloseTo(2.508, 3);
  expect(searchRangeDopplerCoupling(fitted(RADARS.mr20))).toBe(0);
  expect([RADARS.mr25.rangeDoppler, RADARS.mr30.rangeDoppler]).toEqual([eRangeDoppler.Corrected, eRangeDoppler.Corrected]);
  expect([RADARS.mr20.processing, RADARS.mr25.processing, RADARS.mr30.processing])
    .toEqual([eRadarProcessing.Incoherent, eRadarProcessing.Doppler, eRadarProcessing.Doppler]);
});

test('a filter bank keeps an echo on a filter whole, straddles at most 2.5 dB inside its span, and loses it one bandwidth beyond', () =>
{
  const spec = fitted(RADARS.mr25);
  const step = spacing(spec);
  expect(searchDopplerResponse(spec, 5 * step).gain).toBeCloseTo(1, 12);
  expect(searchDopplerResponse(spec, 5.5 * step).gain).toBeCloseTo(0.5625, 12);
  for (let v = -12; v <= 12; v += 0.01) expect(searchDopplerResponse(spec, v).gain).toBeGreaterThanOrEqual(0.5625 - 1e-12);
  // The outermost filter sits at the multiple of the spacing nearest 12 km/s; past it, one bandwidth (two spacings) to nothing.
  const edge = Math.round(12 / step) * step;
  expect(searchDopplerResponse(spec, edge + 2 * step).gain).toBeCloseTo(0, 12);
  expect(searchDopplerResponse(spec, -(edge + 2 * step)).gain).toBeCloseTo(0, 12);
  expect(edge + 2 * step).toBeGreaterThan(13);
  expect(edge + 2 * step).toBeLessThan(13.5);
});

test('an incoherent wide filter passes its window whole at its noise price, and nothing a bandwidth beyond', () =>
{
  const spec = fitted(RADARS.mr20);
  const width = Waveform.Bandwidth_Hz(spec.rangeResolution_km) / Waveform.DopplerShift_Hz(1, spec.emission.band_GHz);
  expect(searchDopplerResponse(spec, 9.9).gain).toBe(1);
  expect(searchDopplerResponse(spec, -10 - width / 2).gain).toBeCloseTo(0.5, 12);
  expect(searchDopplerResponse(spec, 10 + width).gain).toBe(0);
  expect(10 * Math.log10(spec.filterLoss)).toBeCloseTo(6.5, 1);
});

/** Plots of a target 10,000 km out moving radially at `rv` km/s seen by `spec`, over `frames` sweeps. */
function plotsOf(spec: RadarBlueprint, rv: number, rcs: number, wanted = 3_000): RadarPlot[]
{
  const radar = { ...createRadar(0, spec), on: true };
  const own = at(1, 0, 0);
  const target = at(2, 10_000, 0, { rcs, vel: { x: rv, y: 0 } });
  const random = createRng(9);
  const out: RadarPlot[] = [];
  for (let s = 0; s < 40_000 && out.length < wanted; s++)
  {
    for (const plot of stepRadar(radar, own, [target], open, 1, 1, random) as RadarPlot[]) if (plot.objectId === 2) out.push(plot);
  }
  return out;
}

const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
const sd = (values: number[]) => Math.sqrt(mean(values.map((value) => (value - mean(values)) ** 2)));

test('uncorrected: the plot keeps the coupling times the RV its filter left, opening farther and closing nearer, and leaves the bias out of its error', () =>
{
  const spec = { ...REFERENCE_RADAR, rangeDoppler: eRangeDoppler.Uncorrected };
  const k = searchRangeDopplerCoupling(spec);
  for (const rv of [3.2, -3.2])
  {
    const left = rv - searchDopplerResponse(spec, rv).filter_kms;
    expect(Math.abs(left)).toBeLessThanOrEqual(spacing(spec) / 2 + 1e-9);
    const plots = plotsOf(spec, rv, 1e4);
    expect(mean(plots.map((plot) => plot.range - 10_000))).toBeCloseTo(k * left, 1);
    expect(Math.sign(k * left)).toBe(Math.sign(rv));
    expect(plots[0].errAlong).toBeLessThan(Math.abs(k * left));
  }
});

test('corrected: no bias whatever the RV; the residual is the coupling times the RV error, and the plot reports it', () =>
{
  for (const rv of [-3, 0, 3])
  {
    const plots = plotsOf(REFERENCE_RADAR, rv, 300);
    const errors = plots.map((plot) => plot.range - 10_000);
    const reported = plots[0].errAlong;
    expect(Math.abs(mean(errors))).toBeLessThan(4 * reported / Math.sqrt(errors.length));
    expect(sd(errors) / reported).toBeGreaterThan(0.85);
    expect(sd(errors) / reported).toBeLessThan(1.15);
  }
});

test('a source faster than the bank never answers; an incoherent set measures no RV', () =>
{
  expect(plotsOf(REFERENCE_RADAR, 11, 1e4, 50)).toHaveLength(50);
  expect(plotsOf(REFERENCE_RADAR, 14, 1e4, 50)).toHaveLength(0);
  const incoherent = { ...REFERENCE_RADAR, processing: eRadarProcessing.Incoherent, rangeDoppler: eRangeDoppler.None, filterLoss: 1 };
  const plots = plotsOf(incoherent, 3, 1e4, 50);
  expect(plots).toHaveLength(50);
  expect(plots.every((plot) => plot.radial === undefined && plot.errRadial === undefined)).toBe(true);
});

test('the LOCK velocity gate: half the power at 0.443/τ off, none at 1/τ; an RV off the track breaks the lock', () =>
{
  const pulse_s = 5e-6;
  expect(Waveform.PulseMismatch(Waveform.PulseHalfPower_Hz(pulse_s), pulse_s)).toBeCloseTo(0.5, 3);
  expect(Waveform.PulseMismatch(1 / pulse_s, pulse_s)).toBeCloseTo(0, 12);
  const own = at(1, 0, 0);
  const target = at(2, 4_000, 0, { vel: { x: 2, y: 0 } });
  const dwell = (radial: number) => stepLockDwell({ ...createRadar(0, REFERENCE_RADAR), fireControlOn: true, lockPhase: 10 }, own, [target], 1,
    () => 0.5, target.id, { pos: target.pos, uncertainty: 1, radial, radialSigma: 0.01 });
  expect(dwell(2)).toHaveLength(1);
  const fc = REFERENCE_RADAR.fireControl.emission;
  const null_kms = 1 / (fc.pulse_us * 1e-6) / Waveform.DopplerShift_Hz(1, fc.band_GHz);
  expect(dwell(2 - null_kms)).toHaveLength(0);
  // A track whose RV is unsure steps its gate over ±2σ: it finds the echo, at a share of the dwell.
  const unsure = stepLockDwell({ ...createRadar(0, REFERENCE_RADAR), fireControlOn: true, lockPhase: 10 }, own, [target], 1,
    () => 0.5, target.id, { pos: target.pos, uncertainty: 1, radial: 2 - null_kms, radialSigma: null_kms });
  expect(unsure).toHaveLength(1);
  expect(unsure[0].snr).toBeLessThan(dwell(2)[0].snr);
});
