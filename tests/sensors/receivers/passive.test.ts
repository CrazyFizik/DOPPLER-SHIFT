import { expect, test } from 'vitest';
import { createRng } from '../../../src/sim/rng';
import { Irst } from '../../../src/sim/sensors/units/Irst';
import { EsmReceiver } from '../../../src/sim/sensors/units/EsmReceiver';
import { Detection } from '../../../src/sim/sensors/signals/Detection';
import { LinkMargin } from '../../../src/sim/sensors/LinkMargin';
import { SensorTuning } from '../../../src/sim/sensors/SensorTuning';
import { at, searching } from '../../fixtures/sensors';
import { ObservationBuffer } from '../../../src/sim/sensors/ObservationBuffer';
import { eBroadcastRole, eObservationChannel } from '../../../src/sim/sensors/enums';



test('ESM hears out to its instrumented limit, not through our own plume, and plumes show on IR', () => {
  const limit = SensorTuning.esm.maxRange_km;
  expect(LinkMargin.Esm(limit, (limit / SensorTuning.esm.rangeRef_km) ** 2, 1)).toBeCloseTo(1, 12);
  expect(LinkMargin.Esm(limit * 1.01, 1e6, 1)).toBe(0);
  const emitter = at(2, 0, -50_000, searching());
  const facingAway = at(1, 0, 0, { heading: Math.PI / 2 });
  expect(EsmReceiver.Receive(facingAway, [emitter], 1, createRng(1))).toHaveLength(1);
  expect(EsmReceiver.Receive({ ...facingAway, throttle: 1 }, [emitter], 1, createRng(1))).toHaveLength(0);
  // A full plume at two thirds of the IRST's 50 % reach: held nearly every look; a cold hull is not.
  const near = 2 / 3 * Detection.IrstReach_km(1);
  const burning = at(3, near, 0, { ir: 1 });
  const hits = Array.from({ length: 50 }, (_, i) => Irst.Receive(facingAway, [burning], 1, createRng(i)).length);
  expect(hits.filter((n) => n > 0).length).toBeGreaterThan(45);
  expect(Irst.Receive(facingAway, [at(4, near, 0)], 1, createRng(2))).toHaveLength(0);
});

test('IR SEEN is the range where a reference IRST holds a steady plume half the time', () => {
  const reach = Detection.IrstReach_km(1);
  expect(reach).toBeCloseTo(SensorTuning.ir.rangeRef_km / Math.sqrt(SensorTuning.ir.detectionSnr), 6);
  expect(Detection.IrstReach_km(4) / reach).toBeCloseTo(2, 12);
  expect(Detection.IrstReach_km(0)).toBe(0);
  const observer = at(1, 0, 0, { heading: Math.PI / 2 });
  const chance = (range_km: number) => Irst.Receive(observer, [at(2, range_km, 0, { ir: 1 })], 1, createRng(7))[0]?.chance ?? 0;
  expect(chance(reach)).toBeCloseTo(0.5, 6);
  expect(chance(0.8 * reach)).toBeGreaterThan(0.9);
  expect(chance(1.25 * reach)).toBe(0);
  expect(Irst.Receive(observer, [at(2, 1_000, 0, { ir: 1 })], 0, createRng(7))).toEqual([]);
});

test('IR sees heat sources in one resolution cell as one spot, tagged with the brightest', () => {
  const facingAway = at(1, 0, 0, { heading: Math.PI / 2 });
  // At 31,000 km, 0.1° apart: a burning escort and a cold hull beside it.
  const burning = at(5, 31_000, 0, { ir: 1 });
  const cold = at(6, 31_000, 31_000 * Math.tan(0.1 * Math.PI / 180), { ir: 1e-3 });
  for (let i = 0; i < 50; i++) {
    const plots = Irst.Receive(facingAway, [cold, burning], 1, createRng(i));
    expect(plots.map((plot) => plot.objectId)).toEqual(plots.length ? [5] : []);
  }
  // Ten cells apart, the two are two spots.
  const apart = at(7, 31_000, 31_000 * Math.tan(10 * Math.PI / 180), { ir: 1 });
  const both = Array.from({ length: 50 }, (_, i) => Irst.Receive(facingAway, [apart, burning], 1, createRng(i)).length);
  expect(Math.max(...both)).toBe(2);
});

test('coincident sources have no measurable passive line of sight', () => {
  const own = at(1, 0, 0);
  const source = at(2, 0, 0, { ...searching(), ir: 1 });
  expect(EsmReceiver.Receive(own, [source], 1, createRng(1))).toEqual([]);
  expect(EsmReceiver.Receive(own, [source], 0, createRng(1))).toEqual([]);
  expect(Irst.Receive(own, [source], 1, createRng(1))).toEqual([]);
});

test('a charted beacon is heard but never told to the contact picture: its place and frequency are known', () => {
  const own = at(1, 0.0005, 0);
  const beacon = at(2, 0, 0, { ...searching(), broadcastRole: eBroadcastRole.Nav });
  const ship = at(3, 0, -50_000, searching());
  const log = new ObservationBuffer(0);
  log.Configure(eObservationChannel.Esm, EsmReceiver.Cell());
  const plots = EsmReceiver.Receive(own, [beacon, ship], 1, createRng(1), log);
  expect(plots.map((plot) => plot.objectId)).toContain(2);
  expect(log.Looks.map((look) => look.Source)).not.toContain(2);
  expect(log.Looks.map((look) => look.Source)).toContain(3);
});
