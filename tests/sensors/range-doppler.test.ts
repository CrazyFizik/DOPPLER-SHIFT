// Doppler in the search and LOCK receivers: the filter bank, the incoherent wide filter, the
// chirp's range–Doppler coupling and the LOCK's velocity gate.
import { expect, test } from 'vitest';
import type { Environment } from '../../src/sim/environment';
import { createRng } from '../../src/sim/rng';
import { eRadarProcessing, eRangeDoppler } from '../../src/sim/sensors/enums';
import { RadarBlueprints, type IRadarBlueprint } from '../../src/sim/sensors/catalog/RadarBlueprints';
import { RadarControls } from '../../src/sim/sensors/units/RadarControls';
import { RadarEcho, type IRadarPlot } from '../../src/sim/sensors/radar/RadarEcho';
import { FireControlRadar } from '../../src/sim/sensors/units/FireControlRadar';
import { SearchRadar } from '../../src/sim/sensors/units/SearchRadar';
import { Waveform } from '../../src/sim/sensors/Waveform';
import { REFERENCE_RADAR } from '../fixtures/radar';
import { at } from '../fixtures/sensors';

const open: Environment = { fields: [], objects: [], nextId: 2000 };
const fitted = (set: (typeof RadarBlueprints.Search)[keyof typeof RadarBlueprints.Search]): IRadarBlueprint => ({ ...set, fireControl: REFERENCE_RADAR.fireControl });
/** The search bank's filter spacing in RV, km/s: half the bandwidth. */
const spacing = (spec: IRadarBlueprint) => Waveform.Bandwidth_Hz(spec.rangeResolution_km) / 2 / Waveform.DopplerShift_Hz(1, spec.emission.band_GHz);

test('the coupling is 2·τ·f₀·ΔR / c: km of range per km/s of RV; a plain pulse has none', () =>
{
  expect(Waveform.RangeDopplerCoupling_s(20, 9.4, 2)).toBeCloseTo(2 * 20e-6 * 9.4e9 * 2 / 299_792.458, 9);
  expect(RadarEcho.RangeDopplerCoupling_s(fitted(RadarBlueprints.Search.nsr400L))).toBeCloseTo(0.347, 3);
  expect(RadarEcho.RangeDopplerCoupling_s(fitted(RadarBlueprints.Search.nsr300L))).toBe(0);
  expect([RadarBlueprints.Search.nsr400L.rangeDoppler, RadarBlueprints.Search.nsr600X.rangeDoppler]).toEqual([eRangeDoppler.Corrected, eRangeDoppler.Corrected]);
  expect([RadarBlueprints.Search.nsr300L.processing, RadarBlueprints.Search.nsr400L.processing, RadarBlueprints.Search.nsr600X.processing])
    .toEqual([eRadarProcessing.Incoherent, eRadarProcessing.Doppler, eRadarProcessing.Doppler]);
});

test('a filter bank keeps an echo on a filter whole, straddles at most 2.5 dB inside its span, and loses it one bandwidth beyond', () =>
{
  const spec = fitted(RadarBlueprints.Search.nsr400L);
  const step = spacing(spec);
  expect(RadarEcho.SearchResponse(spec, 5 * step).gain).toBeCloseTo(1, 12);
  expect(RadarEcho.SearchResponse(spec, 5.5 * step).gain).toBeCloseTo(0.5625, 12);
  for (let v = -24; v <= 24; v += 0.01) expect(RadarEcho.SearchResponse(spec, v).gain).toBeGreaterThanOrEqual(0.5625 - 1e-12);
  // The outermost filter sits at the multiple of the spacing nearest 24 km/s; past it, one bandwidth (two spacings) to nothing.
  const edge = Math.round(24 / step) * step;
  expect(RadarEcho.SearchResponse(spec, edge + 2 * step).gain).toBeCloseTo(0, 12);
  expect(RadarEcho.SearchResponse(spec, -(edge + 2 * step)).gain).toBeCloseTo(0, 12);
  // On a long wave the shifts are small and the filters far apart in speed, so the bank passes some more.
  expect(edge + 2 * step).toBeCloseTo(34.6, 1);
});

test('an incoherent wide filter passes its window whole at its noise price, and nothing a bandwidth beyond', () =>
{
  const spec = fitted(RadarBlueprints.Search.nsr300L);
  const width = Waveform.Bandwidth_Hz(spec.rangeResolution_km) / Waveform.DopplerShift_Hz(1, spec.emission.band_GHz);
  expect(RadarEcho.SearchResponse(spec, 9.9).gain).toBe(1);
  expect(RadarEcho.SearchResponse(spec, -10 - width / 2).gain).toBeCloseTo(0.5, 12);
  expect(RadarEcho.SearchResponse(spec, 10 + width).gain).toBe(0);
  expect(10 * Math.log10(spec.filterLoss)).toBeCloseTo(6.5, 1);
});

/** What `spec` measures of a target 10,000 km out moving radially at `rv` km/s. */
function plotOf(spec: IRadarBlueprint, rv: number, rcs: number): IRadarPlot
{
  const radar = { ...RadarControls.Create(0, spec), on: true };
  const target = at(2, 10_000, 0, { rcs, vel: { x: rv, y: 0 } });
  const plots = SearchRadar.Scan(radar, at(1, 0, 0), [target], open, 1, RadarControls.Frame_s(radar), createRng(9));
  expect(plots.map(plot => plot.objectId)).toEqual([2]);
  return plots[0];
}

test('uncorrected: the plot keeps the coupling times the RV its filter left, opening farther and closing nearer, and leaves the bias out of its error', () =>
{
  const spec = { ...REFERENCE_RADAR, rangeDoppler: eRangeDoppler.Uncorrected };
  const k = RadarEcho.RangeDopplerCoupling_s(spec);
  for (const rv of [3.2, -3.2])
  {
    const left = rv - RadarEcho.SearchResponse(spec, rv).filter_kms;
    expect(Math.abs(left)).toBeLessThanOrEqual(spacing(spec) / 2 + 1e-9);
    const plot = plotOf(spec, rv, 1e4);
    expect(plot.range - 10_000).toBeCloseTo(k * left, 9);
    expect(Math.sign(k * left)).toBe(Math.sign(rv));
    expect(plot.errAlong).toBeLessThan(Math.abs(k * left));
  }
});

test('corrected: no bias whatever the RV; the residual is the coupling times the RV error, and the plot reports it', () =>
{
  for (const rv of [-3, 0, 3])
  {
    const plot = plotOf(REFERENCE_RADAR, rv, 300);
    expect(plot.range).toBeCloseTo(10_000, 9);
    const { accuracy_km, rangeResolution_km } = REFERENCE_RADAR;
    expect(plot.rangeRateCoupling_s).toBe(RadarEcho.RangeDopplerCoupling_s(REFERENCE_RADAR));
    expect(plot.errAlong).toBeCloseTo(Math.hypot(accuracy_km, rangeResolution_km / Math.sqrt(2 * plot.snr), plot.rangeRateCoupling_s! * plot.errRadial!), 9);
  }
});

test('a source faster than the bank never answers; an incoherent set measures no RV', () =>
{
  expect(plotOf(REFERENCE_RADAR, 23, 1e4).radial).toBe(23);
  const radar = { ...RadarControls.Create(0, REFERENCE_RADAR), on: true };
  const fast = at(2, 10_000, 0, { rcs: 1e4, vel: { x: 27, y: 0 } });
  expect(SearchRadar.Scan(radar, at(1, 0, 0), [fast], open, 1, RadarControls.Frame_s(radar), createRng(9))).toEqual([]);
  const incoherent = { ...REFERENCE_RADAR, processing: eRadarProcessing.Incoherent, rangeDoppler: eRangeDoppler.None, filterLoss: 1 };
  const plot = plotOf(incoherent, 3, 1e4);
  expect([plot.radial, plot.errRadial]).toEqual([undefined, undefined]);
});

test('the LOCK velocity gate: half the power at 0.443/τ off, none at 1/τ; an RV off the track breaks the lock', () =>
{
  const pulse_s = 5e-6;
  expect(Waveform.PulseMismatch(Waveform.PulseHalfPower_Hz(pulse_s), pulse_s)).toBeCloseTo(0.5, 3);
  expect(Waveform.PulseMismatch(1 / pulse_s, pulse_s)).toBeCloseTo(0, 12);
  const own = at(1, 0, 0);
  const target = at(2, 4_000, 0, { vel: { x: 2, y: 0 } });
  const dwell = (radial: number) => FireControlRadar.Dwell({ ...RadarControls.Create(0, REFERENCE_RADAR), fireControlOn: true, lockPhase: 10 }, own, [target], 1,
    () => 0.5, target.id, { pos: target.pos, uncertainty: 1, radial, radialSigma: 0.01 });
  expect(dwell(2)).toHaveLength(1);
  const fc = REFERENCE_RADAR.fireControl.emission;
  const null_kms = 1 / (fc.pulse_us * 1e-6) / Waveform.DopplerShift_Hz(1, fc.band_GHz);
  expect(dwell(2 - null_kms)).toHaveLength(0);
  // A track whose RV is unsure steps its gate over ±2σ: it finds the echo, at a share of the dwell.
  const unsure = FireControlRadar.Dwell({ ...RadarControls.Create(0, REFERENCE_RADAR), fireControlOn: true, lockPhase: 10 }, own, [target], 1,
    () => 0.5, target.id, { pos: target.pos, uncertainty: 1, radial: 2 - null_kms, radialSigma: null_kms });
  expect(unsure).toHaveLength(1);
  expect(unsure[0].snr).toBeLessThan(dwell(2)[0].snr);
});
