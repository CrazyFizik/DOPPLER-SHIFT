import { expect, test } from 'vitest';
import { SIM_DT } from '../../../../src/sim/clock';
import type { Environment } from '../../../../src/sim/environment';
import { createRng } from '../../../../src/sim/rng';
import { emptyEnvironment } from '../../../../src/sim/ship/encounter';
import { RadarControls } from '../../../../src/sim/sensors/units/RadarControls';
import { SearchRadar } from '../../../../src/sim/sensors/units/SearchRadar';
import { SearchSweep } from '../../../../src/sim/sensors/radar/SearchSweep';
import type { ISignature } from '../../../../src/sim/sensors/signals/Signature';
import { SensorTuning } from '../../../../src/sim/sensors/SensorTuning';
import { REFERENCE_RADAR } from '../../../fixtures/radar';
import { at, illumination } from '../../../fixtures/sensors';
import { eObjectKind } from '../../../../src/sim/sensors/enums';


const SCAN = SensorTuning.radar.scan_s;


/** The raw returns that a lone radar paints on its screen in some frames against fixed signatures. The CMS sees none of the noise. */
function frames(count: number, others: ISignature[], environment: Environment = emptyEnvironment(), setup = {}) {
  const radar = { ...RadarControls.Create(0, REFERENCE_RADAR), on: true, ...setup };
  const random = createRng(5);
  const plots = [];
  for (let k = 0; k < Math.round(count * SCAN / SIM_DT); k++) {
    plots.push(...SearchSweep.Raw(radar, SearchRadar.Advance(radar, SIM_DT), at(1, 0, 0), others, environment, 1, SIM_DT, random));
  }
  return plots;
}

test('thermal false alarms: N_cells · Pfa per frame on average, within 10 % over 5000 frames', () => {
  const radar = { ...RadarControls.Create(0, REFERENCE_RADAR), on: true };
  const random = createRng(5);
  let count = 0;
  for (let k = 0; k < 4 * 5000; k++) count += SearchSweep.Raw(radar, SearchRadar.Advance(radar, SCAN / 4), at(1, 0, 0), [], emptyEnvironment(), 1, SCAN / 4, random).length;
  const expected = 5000 * SensorTuning.radar.cells * SensorTuning.radar.pfa;
  expect(Math.abs(count - expected)).toBeLessThan(0.1 * expected);
});

test('a radar on our channel throws plots along its bearing; another channel removes them', () => {
  const radar = { power: 1, channel: 0, ...illumination(), band_GHz: REFERENCE_RADAR.emission.band_GHz };
  const beacon = at(9, 0, 20_000, { kind: eObjectKind.Beacon, rcs: 0, aspectDependent: false, radar });
  const along = (plots: ReturnType<typeof frames>) => plots.filter((p) => Math.abs(p.bearing - Math.PI / 2) < 0.02).length;
  expect(along(frames(100, [beacon]))).toBeGreaterThan(300);
  expect(along(frames(100, [beacon], emptyEnvironment(), { channel: 1 }))).toBeLessThan(10);
  expect(along(frames(100, [{ ...beacon, radar: { ...radar, band_GHz: illumination().band_GHz } }]))).toBeLessThan(10);
});

test('a jammer hides a target behind its noise and paints a strobe along its bearing', () => {
  const target = at(2, 25_000, 0);
  const jammer = at(3, 40_000, 0, { kind: eObjectKind.JammerBuoy, rcs: 0, aspectDependent: false, jammer: 1 });
  const seen = (plots: ReturnType<typeof frames>) => plots.filter((p) => p.objectId === 2).length;
  expect(seen(frames(200, [target]))).toBeGreaterThan(100);
  expect(seen(frames(200, [target, jammer]))).toBeLessThan(10);
  expect(frames(200, [jammer]).filter((p) => p.objectId === null && Math.abs(p.bearing) < 0.03).length).toBeGreaterThan(200);
});

test('clutter fills a debris field; MTI notches it out, and the asteroid moving with it', () => {
  const environment: Environment = {
    fields: [{ center: { x: 5_000, y: 0 }, radius_km: 1_000, vel: { x: 0.3, y: 0 }, clutterPerFrame: 30 }],
    objects: [], nextId: 1000,
  };
  // A co-moving body stays in the local background even away from the centre.
  const field = environment.fields[0];
  const rock = at(1001, field.center.x, field.center.y, { kind: eObjectKind.Asteroid, aspectDependent: false, vel: { ...field.vel } });
  const inField = (plots: ReturnType<typeof frames>) => plots.filter((p) => Math.hypot(p.pos.x - field.center.x, p.pos.y - field.center.y) < 1_100);
  const plain = inField(frames(50, [rock], environment));
  expect(plain.length).toBeGreaterThan(1000);
  expect(plain.some((p) => p.objectId === 1001)).toBe(true);
  const notched = inField(frames(50, [rock], environment, { mti: true }));
  // With the same seed the remaining plots must match the empty scene, including incidental noise.
  const background = inField(frames(50, [], emptyEnvironment(), { mti: true }));
  expect(notched.length).toBeLessThan(20);
  expect(notched).toEqual(background);
  const offset = inField(frames(50, [{ ...rock, pos: { x: 5_000, y: 300 } }], environment, { mti: true }));
  expect(offset).toEqual(background);
  expect(notched.some((p) => p.objectId === 1001)).toBe(false);
});
