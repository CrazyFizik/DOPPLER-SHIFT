import { expect, test } from 'vitest';
import { bestEquipmentModelFit } from '../src/sim/sensors/classifier';
import { modelDistance, type Emission, type EmitterEstimate } from '../src/sim/sensors/emission';
import { eEmitterKind } from '../src/sim/sensors/enums';

const tone = (band_GHz: number): Emission => ({ band_GHz, prf_kHz: 0, pulse_us: 0, draw_MW: 0 });
const estimate = (carrier_GHz: number): EmitterEstimate => ({ kind: eEmitterKind.Equipment,
  carrier_GHz, prf_kHz: 0, pulse_us: 0, weight: 1e6, heard: 0, since: 0 });
const freeze = (carriers: readonly number[]) => Object.freeze(carriers.map(carrier => Object.freeze(tone(carrier))));

test('equipment bracketing gives the exact full-scan score across carriers, endpoints and duplicate tones', () => {
  const sets = [[], [2], [4, 1, 4, 2, 9], [0.001, 0.04, 0.7, 4, 20, 300]].map(freeze);
  const carriers = [0.0001, 1, 2, 4, 1e4,
    ...Array.from({ length: 501 }, (_, i) => 10 ** (-4 + i * 8 / 500))];
  for (const models of sets) for (const carrier of carriers) {
    const observed = estimate(carrier);
    const score = (model: Emission) => 1.23456789 - 0.5 * modelDistance(observed, model);
    let full = -Infinity;
    for (const model of models) full = Math.max(full, score(model));
    let evaluated = 0;
    const indexed = bestEquipmentModelFit(models, carrier, model => { evaluated++; return score(model); });
    expect(indexed).toBe(full);
    expect(evaluated).toBeLessThanOrEqual(Math.min(2, models.length));
  }
});

test('nonpositive and nonfinite measured carriers retain the complete original model scan', () => {
  const models = freeze([1, 10, 1000]);
  for (const carrier of [0, -10, -Infinity, Infinity, NaN]) {
    const observed = estimate(carrier);
    const score = (model: Emission) => 1.25 - 0.5 * modelDistance(observed, model);
    let full = -Infinity;
    for (const model of models) full = Math.max(full, score(model));
    let evaluated = 0;
    expect(bestEquipmentModelFit(models, carrier, model => { evaluated++; return score(model); })).toBe(full);
    expect(evaluated).toBe(models.length);
  }
});

test('mutable or pulsed model lists retain full-scan behavior without a stale frequency index', () => {
  const mutable = [tone(1), tone(10), tone(100)];
  const observed = estimate(3);
  const score = (model: Emission) => 1.25 - 0.5 * modelDistance(observed, model);
  for (const middle of [10, 3, 200]) {
    mutable[1].band_GHz = middle;
    let full = -Infinity;
    for (const model of mutable) full = Math.max(full, score(model));
    expect(bestEquipmentModelFit(mutable, 3, score)).toBe(full);
  }
  const pulsed = Object.freeze([Object.freeze({ ...tone(1), prf_kHz: 5 }), Object.freeze(tone(2)), Object.freeze(tone(3))]);
  let evaluated = 0;
  bestEquipmentModelFit(pulsed, 3, model => { evaluated++; return score(model); });
  expect(evaluated).toBe(pulsed.length);
});
