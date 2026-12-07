import { expect, test } from 'vitest';
import { createRng } from '../../../src/sim/rng';
import { createIrstMemory, stepEsm, stepInfrared } from '../../../src/sim/sensors/passive';
import { esmSnr } from '../../../src/sim/sensors/signature';
import { SENSOR_TUNING } from '../../../src/sim/sensors/tuning';
import { at, searching } from '../../fixtures/sensors';



test('ESM hears out to its instrumented limit, not through our own plume, and plumes show on IR', () => {
  const limit = SENSOR_TUNING.esm.maxRange_km;
  expect(esmSnr(limit, (limit / SENSOR_TUNING.esm.rangeRef_km) ** 2)).toBeCloseTo(1, 12);
  expect(esmSnr(limit * 1.01, 1e6)).toBe(0);
  const emitter = at(2, 0, -50_000, searching());
  const facingAway = at(1, 0, 0, { heading: Math.PI / 2 });
  expect(stepEsm(facingAway, [emitter], 1, createRng(1))).toHaveLength(1);
  expect(stepEsm({ ...facingAway, throttle: 1 }, [emitter], 1, createRng(1))).toHaveLength(0);
  const burning = at(3, 30_000, 0, { ir: 1 });
  const hits = Array.from({ length: 50 }, (_, i) => stepInfrared(facingAway, [burning], 1, createRng(i)).length);
  expect(hits.filter((n) => n > 0).length).toBeGreaterThan(45);
  expect(stepInfrared(facingAway, [at(4, 30_000, 0)], 1, createRng(2))).toHaveLength(0);
});

test('IR sees heat sources in one resolution cell as one spot, tagged with the brightest', () => {
  const facingAway = at(1, 0, 0, { heading: Math.PI / 2 });
  // At 31,000 km, 0.1° apart: a burning escort and a cold hull beside it.
  const burning = at(5, 31_000, 0, { ir: 1 });
  const cold = at(6, 31_000, 31_000 * Math.tan(0.1 * Math.PI / 180), { ir: 1e-3 });
  for (let i = 0; i < 50; i++) {
    const plots = stepInfrared(facingAway, [cold, burning], 1, createRng(i));
    expect(plots.map((plot) => plot.objectId)).toEqual(plots.length ? [5] : []);
  }
  // Ten cells apart, the two are two spots.
  const apart = at(7, 31_000, 31_000 * Math.tan(10 * Math.PI / 180), { ir: 1 });
  const both = Array.from({ length: 50 }, (_, i) => stepInfrared(facingAway, [apart, burning], 1, createRng(i)).length);
  expect(Math.max(...both)).toBe(2);
});

test('an IR receiver stops a warm integration on shutdown and restarts from the current scene', () => {
  const own = at(1, 0, 0);
  const memory = createIrstMemory();
  const random = createRng(71);
  const bright = at(2, 1_000, 0, { ir: 1 });
  expect(stepInfrared(own, [bright], 1, random, memory)).toHaveLength(1);
  expect(stepInfrared(own, [bright], 0, random, memory)).toEqual([]);
  expect(memory.spots.size).toBe(0);
  const far = { ...bright, pos: { x: 1_000_000, y: 0 } };
  expect(stepInfrared(own, [far], 1, random, memory)).toEqual([]);
  const restored = stepInfrared(own, [bright], 1, random, memory);
  expect(restored).toHaveLength(1);
  expect(Number.isFinite(restored[0].bearing) && Number.isFinite(restored[0].err)).toBe(true);
});

test('coincident sources have no measurable passive line of sight', () => {
  const own = at(1, 0, 0);
  const source = at(2, 0, 0, { ...searching(), ir: 1 });
  expect(stepEsm(own, [source], 1, createRng(1))).toEqual([]);
  expect(stepEsm(own, [source], 0, createRng(1))).toEqual([]);
  expect(stepInfrared(own, [source], 1, createRng(1))).toEqual([]);
});
