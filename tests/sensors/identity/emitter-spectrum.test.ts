import { expect, test } from 'vitest';
import { emittedParams, foldParams, modelDistance, type Emission, type EmitterEstimate } from '../../../src/sim/sensors/emission';
import { eBearingSensor, eEmitterKind } from '../../../src/sim/sensors/enums';
import { SENSOR_TUNING } from '../../../src/sim/sensors/tuning';
import { createTracker, updateTracker } from '../../../src/sim/sensors/tracker';
import type { BearingPlot } from '../../../src/sim/sensors/observation';

const model: Emission = { band_GHz: 3, prf_kHz: 1, pulse_us: 10, draw_MW: 1 };
const exact = { carrier: 0, prf: 0, pulse: 0 };
const estimate = (carrier_GHz: number): EmitterEstimate => ({
  kind: eEmitterKind.Radar, carrier_GHz, prf_kHz: 1, pulse_us: 10, weight: 1e6, heard: 100, since: 0,
});

test('equal pulse timing in a different radio band does not identify the same radar model', () => {
  expect(modelDistance(estimate(9), model)).toBeGreaterThan(SENSOR_TUNING.esm.paramGate);
});

test('all four operator channels fit their radar model without changing its pulse identification', () => {
  for (let channel = 1; channel <= 4; channel++) {
    expect(modelDistance(estimate(emittedParams(model, exact, channel).carrier_GHz), model)).toBe(0);
  }
});

test('a hopping carrier retains one-intercept error after a long pulse dwell', () => {
  let folded: EmitterEstimate | undefined;
  for (let time = 0; time < 100; time++) folded = foldParams(folded, eEmitterKind.Radar,
    { carrier_GHz: 3, prf_kHz: 1, pulse_us: 10, sigma: 0.04 }, time);
  const latest = foldParams(folded, eEmitterKind.Radar,
    { carrier_GHz: 4, prf_kHz: 1, pulse_us: 10, sigma: 0.1 }, 100);
  // 10% from the highest allowed channel is one carrier sigma, not the pulse mean's tiny error.
  expect(modelDistance(latest, model)).toBeGreaterThan(0.5);
  expect(modelDistance(latest, model)).toBeLessThan(2);
});

test('different component tones on one bearing remain separate estimates of the same contact', () => {
  const tracker = createTracker();
  const origin = { x: 0, y: 0 };
  const tone = (carrier_GHz: number): BearingPlot => ({
    kind: eBearingSensor.Esm, emitter: eEmitterKind.Equipment, objectId: 2, origin,
    bearing: 0, err: 0.01, radial: 0, snr: 100,
    params: { carrier_GHz, prf_kHz: 0, pulse_us: 0, sigma: 0.04 },
  });
  for (let time = 0; time < 3; time++) updateTracker(tracker, [], [tone(1), tone(10)], time, origin);
  expect(tracker.tracks).toHaveLength(1);
  expect(tracker.tracks[0].emitters).toHaveLength(2);
  expect(tracker.tracks[0].emitters?.map(item => item.carrier_GHz)).toEqual([1, 10]);
});

test('fixed component frequencies average across dwell instead of following the last noisy sample', () => {
  const first = foldParams(undefined, eEmitterKind.Equipment,
    { carrier_GHz: 1, prf_kHz: 0, pulse_us: 0, sigma: 0.1 }, 0);
  const second = foldParams(first, eEmitterKind.Equipment,
    { carrier_GHz: 1.1, prf_kHz: 0, pulse_us: 0, sigma: 0.1 }, 1);
  expect(second.carrier_GHz).toBeCloseTo(1.05);
  expect(second.carrierSigma).toBeCloseTo(0.1 / Math.sqrt(2));
});

test('an incidental tone does not replace the main deliberate radar label', () => {
  const tracker = createTracker();
  const origin = { x: 0, y: 0 };
  const base = { kind: eBearingSensor.Esm, objectId: 2, origin, bearing: 0, err: 0.01, radial: 0, snr: 100 } as const;
  updateTracker(tracker, [], [
    { ...base, emitter: eEmitterKind.Radar, params: { carrier_GHz: 3, prf_kHz: 1, pulse_us: 10, sigma: 0.04 } },
    { ...base, emitter: eEmitterKind.Equipment, params: { carrier_GHz: 1, prf_kHz: 0, pulse_us: 0, sigma: 0.04 } },
  ], 0, origin);
  expect(tracker.tracks).toHaveLength(1);
  expect(tracker.tracks[0].emitter).toBe(eEmitterKind.Radar);
});

test('each estimate keeps the latest intercept level, the bridge spectrum peak height', () => {
  const tracker = createTracker();
  const origin = { x: 0, y: 0 };
  const tone = (snr: number): BearingPlot => ({
    kind: eBearingSensor.Esm, emitter: eEmitterKind.Equipment, objectId: 2, origin,
    bearing: 0, err: 0.01, radial: 0, snr,
    params: { carrier_GHz: 1, prf_kHz: 0, pulse_us: 0, sigma: 0.04 },
  });
  updateTracker(tracker, [], [tone(400)], 0, origin);
  updateTracker(tracker, [], [tone(25)], 1, origin);
  expect(tracker.tracks[0].emitters).toHaveLength(1);
  expect(tracker.tracks[0].emitters![0].snr).toBe(25);
});
