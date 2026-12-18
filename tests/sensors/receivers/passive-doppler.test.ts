import { expect, test } from 'vitest';
import { stepPassiveRadar } from '../../../src/sim/sensors/passive';
import { eBroadcastRole, eObjectKind, eExistenceModel } from '../../../src/sim/sensors/enums';
import type { Signature } from '../../../src/sim/sensors/signature';
import { SightingPicture } from '../../../src/sim/sensors/picture/SightingPicture';
import { fix, frame } from '../contacts/sample-looks';
import { SENSOR_TUNING } from '../../../src/sim/sensors/tuning';
import { illumination, REFERENCE_RCS } from '../../fixtures/sensors';



const signature = (id: number, x: number, y: number): Signature => ({
  id, kind: eObjectKind.Ship, pos: { x, y }, vel: { x: 0, y: 0 }, heading: 0,
  rcs: REFERENCE_RCS, aspectDependent: false, ir: 0, throttle: 0, radar: null, jammer: 0, drfm: null,
});
const own = { ...signature(1, 0, 0), vel: { x: 0.2, y: -0.1 } };
const illuminator = { ...signature(2, 2_000, 0), vel: { x: -0.3, y: 0.4 }, radar: { power: 1, channel: 1, ...illumination() } };
const target = { ...signature(3, 1_000, 3_000), vel: { x: 2, y: 1 } };
// Box-Muller cos(2π·0.25)=0: deterministic zero-noise geometry, without replacing sensor measurements.
const zeroNoise = () => 0.25;

function observedSource() {
  const picture = new SightingPicture(zeroNoise, eExistenceModel.Sequential);
  const log = frame(0);
  fix(log, 2, illuminator);
  picture.Integrate(log.Looks, 0, own, () => illuminator);
  expect(picture.Records).toHaveLength(1);
  return picture;
}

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
  const picture = observedSource();
  // Encode a specified physical input level in the shared transmitter-power units. Keep the
  // bright echo channel unchanged so this test isolates availability of the direct reference.
  const power = 10 ** ((received_dBm - SENSOR_TUNING.esm.referenceSensitivity_dBm) / 10)
    * (2_000 / SENSOR_TUNING.esm.rangeRef_km) ** 2;
  const source = { ...illuminator, radar: { ...illuminator.radar, power } };
  const plots = stepPassiveRadar(own, [source, target], effectiveness, 60, zeroNoise, picture.Records, 0);
  expect(plots).toHaveLength(expected);
});

test('illuminator velocity uncertainty widens passive Doppler error and its estimate supplies the correction', () => {
  const picture = observedSource();
  // Change the published estimate alone. The source in the scene stays the same.
  const held = { ...picture.Records[0], vel: { ...illuminator.vel }, velocityVariance: 0.0001 };
  const look = () => stepPassiveRadar(own, [illuminator, target], 1, 60, zeroNoise, [held], 0)[0];
  const sharp = look();
  held.velocityVariance = 4;
  const uncertain = look();
  expect(sharp.velocityProjection).toBeDefined();
  expect(uncertain.velocityProjection!.error).toBeGreaterThan(sharp.velocityProjection!.error);
  held.vel.x += 1;
  const changedBelief = look();
  expect(changedBelief.velocityProjection!.value).not.toBeCloseTo(uncertain.velocityProjection!.value, 3);
});
