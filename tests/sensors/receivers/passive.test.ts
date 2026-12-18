import { expect, test } from 'vitest';
import { createRng } from '../../../src/sim/rng';
import { createIrstMemory, stepEsm, stepInfrared } from '../../../src/sim/sensors/passive';
import { irstReach_km } from '../../../src/sim/sensors/signature';
import { LinkMargin } from '../../../src/sim/sensors/LinkMargin';
import { SENSOR_TUNING } from '../../../src/sim/sensors/tuning';
import { at, searching } from '../../fixtures/sensors';
import { LookLog } from '../../../src/sim/sensors/Look';
import { eBroadcastRole, eObservationChannel } from '../../../src/sim/sensors/enums';
import { esmCell } from '../../../src/sim/sensors/passive';



test('ESM hears out to its instrumented limit, not through our own plume, and plumes show on IR', () => {
  const limit = SENSOR_TUNING.esm.maxRange_km;
  expect(LinkMargin.Esm(limit, (limit / SENSOR_TUNING.esm.rangeRef_km) ** 2, 1)).toBeCloseTo(1, 12);
  expect(LinkMargin.Esm(limit * 1.01, 1e6, 1)).toBe(0);
  const emitter = at(2, 0, -50_000, searching());
  const facingAway = at(1, 0, 0, { heading: Math.PI / 2 });
  expect(stepEsm(facingAway, [emitter], 1, createRng(1))).toHaveLength(1);
  expect(stepEsm({ ...facingAway, throttle: 1 }, [emitter], 1, createRng(1))).toHaveLength(0);
  // A full plume at two thirds of the IRST's 50 % reach: held nearly every look; a cold hull is not.
  const near = 2 / 3 * irstReach_km(1);
  const burning = at(3, near, 0, { ir: 1 });
  const hits = Array.from({ length: 50 }, (_, i) => stepInfrared(facingAway, [burning], 1, createRng(i)).length);
  expect(hits.filter((n) => n > 0).length).toBeGreaterThan(45);
  expect(stepInfrared(facingAway, [at(4, near, 0)], 1, createRng(2))).toHaveLength(0);
});

test('IR SEEN is the range where a reference IRST holds a steady plume half the time', () => {
  const reach = irstReach_km(1);
  expect(reach).toBeCloseTo(SENSOR_TUNING.ir.rangeRef_km / Math.sqrt(SENSOR_TUNING.ir.detectionSnr), 6);
  expect(irstReach_km(4) / reach).toBeCloseTo(2, 12);
  expect(irstReach_km(0)).toBe(0);
  const observer = at(1, 0, 0, { heading: Math.PI / 2 });
  const share = (range_km: number) => {
    const random = createRng(7);
    const memory = createIrstMemory();
    const plume = at(2, range_km, 0, { ir: 1 });
    let seen = 0;
    for (let look = 0; look < 1200; look++) {
      const plots = stepInfrared(observer, [plume], 1, random, memory);
      if (look >= 200 && plots.length > 0) seen++;
    }
    return seen / 1000;
  };
  expect(share(reach)).toBeGreaterThan(0.3);
  expect(share(reach)).toBeLessThan(0.7);
  expect(share(0.8 * reach)).toBeGreaterThan(0.9);
  expect(share(1.25 * reach)).toBeLessThan(0.1);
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

test('a charted beacon is heard but never told to the contact picture: its place and frequency are known', () => {
  const own = at(1, 0.0005, 0);
  const beacon = at(2, 0, 0, { ...searching(), broadcastRole: eBroadcastRole.Nav });
  const ship = at(3, 0, -50_000, searching());
  const log = new LookLog(0);
  log.Configure(eObservationChannel.Esm, esmCell());
  const plots = stepEsm(own, [beacon, ship], 1, createRng(1), log);
  expect(plots.map((plot) => plot.objectId)).toContain(2);
  expect(log.Looks.map((look) => look.Source)).not.toContain(2);
  expect(log.Looks.map((look) => look.Source)).toContain(3);
});
