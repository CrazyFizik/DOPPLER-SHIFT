import { expect, test } from 'vitest';
import { emittedParams, foldParams, modelDistance, type Emission, type EmitterEstimate } from '../../../src/sim/sensors/emission';
import { eBearingSensor, eEmitterKind } from '../../../src/sim/sensors/enums';
import { SENSOR_TUNING } from '../../../src/sim/sensors/tuning';
import { sightingPicture } from '../picture/fixture';
import { frame, line, OWN, point } from '../contacts/sample-looks';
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

test('a radar on one channel averages its carrier; a channel hop restarts the average at one intercept', () => {
  let folded: EmitterEstimate | undefined;
  for (let time = 0; time < 100; time++) folded = foldParams(folded, eEmitterKind.Radar,
    { carrier_GHz: 3 * (1 + 0.04 * Math.sin(time)), prf_kHz: 1, pulse_us: 10, sigma: 0.04 }, time);
  // A hundred intercepts on one channel: a tenth of one intercept's error.
  expect(folded!.carrierSigma).toBeCloseTo(0.004, 4);
  expect(folded!.carrier_GHz).toBeCloseTo(3, 1);
  const hopped = foldParams(folded, eEmitterKind.Radar, { carrier_GHz: 3.6, prf_kHz: 1, pulse_us: 10, sigma: 0.04 }, 100);
  expect(hopped.carrier_GHz).toBe(3.6);
  expect(hopped.carrierSigma).toBe(0.04);
  // PRF and pulse width do not change with the channel: their average carries on.
  expect(hopped.weight).toBeGreaterThan(folded!.weight);
});

test('different component tones on one bearing remain separate estimates of the same contact', () => {
  const picture = sightingPicture(2);
  const origin = { x: 0, y: 0 };
  const tone = (carrier_GHz: number): BearingPlot => ({
    kind: eBearingSensor.Esm, emitter: eEmitterKind.Equipment, objectId: 2, origin,
    bearing: 0, err: 0.01, radial: 0, snr: 100,
    params: { carrier_GHz, prf_kHz: 0, pulse_us: 0, sigma: 0.04 },
  });
  for (let time = 0; time < 3; time++) {
    const log = frame(time);
    for (const sample of [tone(1), tone(10)]) line(log, 2, 0, 0.01, sample);
    picture.Integrate(log.Looks, time, OWN, () => point(1_000));
  }
  expect(picture.Contacts).toHaveLength(1);
  expect(picture.RecordByKey(2)!.emitters).toHaveLength(2);
  expect(picture.RecordByKey(2)!.emitters?.map(item => item.carrier_GHz)).toEqual([1, 10]);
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
  const picture = sightingPicture(2);
  const log = frame(0);
  line(log, 2, 0, 0.01, { snr: 100, emitter: eEmitterKind.Radar, params: { carrier_GHz: 3, prf_kHz: 1, pulse_us: 10, sigma: 0.04 } });
  line(log, 2, 0, 0.01, { snr: 100, emitter: eEmitterKind.Equipment, params: { carrier_GHz: 1, prf_kHz: 0, pulse_us: 0, sigma: 0.04 } });
  picture.Integrate(log.Looks, 0, OWN, () => point(1_000));
  expect(picture.Contacts).toHaveLength(1);
  expect(picture.RecordByKey(2)!.emitter).toBe(eEmitterKind.Radar);
});

test('each estimate keeps the latest intercept level, the bridge spectrum peak height', () => {
  const picture = sightingPicture(2);
  const origin = { x: 0, y: 0 };
  const tone = (snr: number): BearingPlot => ({
    kind: eBearingSensor.Esm, emitter: eEmitterKind.Equipment, objectId: 2, origin,
    bearing: 0, err: 0.01, radial: 0, snr,
    params: { carrier_GHz: 1, prf_kHz: 0, pulse_us: 0, sigma: 0.04 },
  });
  for (const [time, snr] of [[0, 400], [1, 25]]) {
    const log = frame(time);
    line(log, 2, 0, 0.01, tone(snr));
    picture.Integrate(log.Looks, time, OWN, () => point(1_000));
  }
  expect(picture.RecordByKey(2)!.emitters).toHaveLength(1);
  expect(picture.RecordByKey(2)!.emitters![0].snr).toBe(25);
});
