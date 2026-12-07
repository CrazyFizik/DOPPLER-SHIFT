import { expect, test } from 'vitest';
import { stepPassiveRadar } from '../../../src/sim/sensors/passive';
import { eBroadcastRole, eObjectKind, eRangeSensor } from '../../../src/sim/sensors/enums';
import type { Signature } from '../../../src/sim/sensors/signature';
import { createTracker, updateTracker } from '../../../src/sim/sensors/tracker';
import { SENSOR_TUNING } from '../../../src/sim/sensors/tuning';
import { illumination, REFERENCE_RCS } from '../../fixtures/sensors';



const origin = { x: 0, y: 0 };
const signature = (id: number, x: number, y: number): Signature => ({
  id, kind: eObjectKind.Ship, pos: { x, y }, vel: { x: 0, y: 0 }, heading: 0,
  rcs: REFERENCE_RCS, aspectDependent: false, ir: 0, throttle: 0, radar: null, jammer: 0, drfm: null,
});
const own = { ...signature(1, 0, 0), vel: { x: 0.2, y: -0.1 } };
const illuminator = { ...signature(2, 2_000, 0), vel: { x: -0.3, y: 0.4 }, radar: { power: 1, channel: 1, ...illumination() } };
const target = { ...signature(3, 1_000, 3_000), vel: { x: 2, y: 1 } };
// Box-Muller cos(2π·0.25)=0: deterministic zero-noise geometry, without replacing sensor measurements.
const zeroNoise = () => 0.25;

test('passive Doppler measures a bistatic velocity projection, not fictitious receiver radial speed', () => {
  const [plot] = stepPassiveRadar(own, [{ ...illuminator, broadcastRole: eBroadcastRole.Nav }, target], 1, 60, zeroNoise, [], 0);
  expect(plot).toBeDefined();
  expect(plot.radial).toBeUndefined();
  expect(plot.velocityProjection?.axis.x).toBeCloseTo(0, 10);
  expect(plot.velocityProjection?.axis.y).toBeCloseTo(1, 10);
  expect(plot.velocityProjection?.value).toBeCloseTo(1, 8);
});

test('an uncharted illuminator without an observed position supplies no passive range', () => {
  expect(stepPassiveRadar(own, [illuminator, target], 1, 60, zeroNoise, [], 0)).toEqual([]);
});

test.each([
  [-80, 1, 0], [-74, 1, 1], [-74, 0.1, 0],
])('PCL direct pulse at %s dBm with effectiveness %s uses its own -77 dBm receiver', (received_dBm, effectiveness, expected) => {
  const tracker = createTracker();
  updateTracker(tracker, [{ kind: eRangeSensor.Radar, objectId: 2, pos: { ...illuminator.pos }, bearing: 0,
    range: 2_000, radial: 0, errRadial: 0.01, errAlong: 1, errCross: 1, snr: 1_000,
    amplitude: 1_010, perRcs: 1_000, accuracy_km: 1, refinement: 1 }], [], 0, origin);
  tracker.tracks[0].bias = undefined;
  // Encode a specified physical input level in the shared transmitter-power units. Keep the
  // bright echo channel unchanged so this test isolates availability of the direct reference.
  const power = 10 ** ((received_dBm - SENSOR_TUNING.esm.referenceSensitivity_dBm) / 10)
    * (2_000 / SENSOR_TUNING.esm.rangeRef_km) ** 2;
  const source = { ...illuminator, radar: { ...illuminator.radar, power } };
  const plots = stepPassiveRadar(own, [source, target], effectiveness, 60, zeroNoise, tracker.tracks, 0);
  expect(plots).toHaveLength(expected);
});

test('illuminator velocity uncertainty widens passive Doppler error and its estimate supplies the correction', () => {
  const tracker = createTracker();
  updateTracker(tracker, [{ kind: eRangeSensor.Radar, objectId: 2, pos: { ...illuminator.pos }, bearing: 0,
    range: 2_000, radial: 0, errRadial: 0.01, errAlong: 1, errCross: 1, snr: 1_000,
    amplitude: 1_010, perRcs: 1_000, accuracy_km: 1, refinement: 1 }], [], 0, origin);
  const held = tracker.tracks[0];
  held.bias = undefined;
  held.vel = { ...illuminator.vel };
  held.cov.vv = 0.0001;
  const look = () => stepPassiveRadar(own, [illuminator, target], 1, 60, zeroNoise, tracker.tracks, 0)[0];
  const sharp = look();
  held.cov.vv = 4;
  const uncertain = look();
  expect(sharp.velocityProjection).toBeDefined();
  expect(uncertain.velocityProjection!.error).toBeGreaterThan(sharp.velocityProjection!.error);
  held.vel.x += 1;
  const changedBelief = look();
  expect(changedBelief.velocityProjection!.value).not.toBeCloseTo(uncertain.velocityProjection!.value, 3);
});
