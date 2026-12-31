import { expect, test } from 'vitest';
import { PclGeometry } from '../../../src/sim/sensors/units/PclGeometry';
import { PclReceiver } from '../../../src/sim/sensors/units/PclReceiver';
import { eBroadcastRole, eObjectKind } from '../../../src/sim/sensors/enums';
import type { ISignature } from '../../../src/sim/sensors/signals/Signature';
import { ContactPicture } from '../../../src/sim/sensors/contact/ContactPicture';
import { fix, frame } from '../contacts/sample-looks';
import { SensorTuning } from '../../../src/sim/sensors/SensorTuning';
import { illumination, REFERENCE_RCS } from '../../fixtures/sensors';



const signature = (id: number, x: number, y: number): ISignature => ({
  id, kind: eObjectKind.Ship, pos: { x, y }, vel: { x: 0, y: 0 }, heading: 0,
  rcs: REFERENCE_RCS, aspectDependent: false, ir: 0, throttle: 0, radar: null, jammer: 0, drfm: null,
});
const own = { ...signature(1, 0, 0), vel: { x: 0.2, y: -0.1 } };
const illuminator = { ...signature(2, 2_000, 0), vel: { x: -0.3, y: 0.4 }, radar: { power: 1, channel: 1, ...illumination() } };
const target = { ...signature(3, 1_000, 3_000), vel: { x: 2, y: 1 } };
// Box-Muller cos(2π·0.25)=0: deterministic zero-noise geometry, without replacing sensor measurements.
const zeroNoise = () => 0.25;

function observedSource() {
  const picture = new ContactPicture(zeroNoise, 32);
  for (const time of [-2, -1, 0]) {
    const log = frame(time);
    fix(log, 2, illuminator);
    picture.Integrate(log.Looks, time, own, () => illuminator);
  }
  expect(picture.Records).toHaveLength(1);
  return picture;
}

test('passive Doppler measures a bistatic velocity projection, not fictitious receiver radial speed', () => {
  const [plot] = PclReceiver.Receive(own, [{ ...illuminator, broadcastRole: eBroadcastRole.Nav }, target], 1, 60, zeroNoise, [], 0);
  expect(plot).toBeDefined();
  expect(plot.radial).toBeUndefined();
  expect(plot.velocityProjection?.axis.x).toBeCloseTo(0, 10);
  expect(plot.velocityProjection?.axis.y).toBeCloseTo(1, 10);
  expect(plot.velocityProjection?.value).toBeCloseTo(1, 8);
});

test('a bistatic listener receives the repeater’s constant +2Δr path delay on the receiver bearing and tags it as drfm', () =>
{
    const echo = { ...target, drfm: [{ key: 99, range_km: 600, radial_kms: .5, bearing: 0 }],
        markerMotion: { age_s: 240, duration_s: 300 } };
    // At age 240 s (30 s ramp): Δr = 112.5 km → +225 km bistatic path delay (< 300 km PCL range cell).
    const [plot] = PclReceiver.Receive(own, [{ ...illuminator, broadcastRole: eBroadcastRole.Nav }, echo], 1, 60, zeroNoise, [], 0);
    const skinDist = Math.hypot(1000, 3000);
    const toIlluminator = Math.hypot(1000, 3000);
    const baseline = 2000;
    const pathSum = skinDist + toIlluminator + 2 * 112.5;
    const cosPhi = 1000 / skinDist;
    const expectedRange = (pathSum * pathSum - baseline * baseline) / (2 * (pathSum - baseline * cosPhi));
    expect(plot.range).toBeCloseTo(expectedRange, 6);
    expect(plot.bearing).toBeCloseTo(Math.atan2(3000, 1000), 8);
    expect(plot.ghost).toBe('drfm');
    expect(plot.velocityProjection?.value).toBeGreaterThan(1);

    // Beyond one 300 km bistatic range cell (Δr = 200 km → +400 km delay), PCL resolves both skin and ghost.
    const farEcho = { ...target, drfm: [{ key: 99, range_km: 600, radial_kms: .8, bearing: 0 }],
        markerMotion: { age_s: 280, duration_s: 300 } };
    const both = PclReceiver.Receive(own, [{ ...illuminator, broadcastRole: eBroadcastRole.Nav }, farEcho], 1, 60, zeroNoise, [], 0);
    expect(both.map(p => p.objectId).sort((a, b) => a! - b!)).toEqual([target.id, 99]);
    expect(both.find(p => p.objectId === target.id)!.ghost).toBeUndefined();
    expect(both.find(p => p.objectId === 99)!.ghost).toBe('drfm');
});

test('a passive fix lies on the true path, and its error never falls below the calibration of the set', () =>
{
    const pcl = SensorTuning.passive;
    for (const x of [1_000, 2_000])
    {
        const beacon = { ...illuminator, pos: { x, y: 0 }, broadcastRole: eBroadcastRole.Nav };
        const [plot] = PclReceiver.Receive(own, [beacon, target], 1, 60, zeroNoise, [], 0);
        expect(plot.pos.x).toBeCloseTo(target.pos.x, 6);
        expect(plot.pos.y).toBeCloseTo(target.pos.y, 6);
        expect(plot.errCross / plot.range).toBeGreaterThanOrEqual(pcl.bearingAccuracy_deg * Math.PI / 180);
        expect(plot.errAlong).toBeGreaterThan(plot.delayGain! * pcl.accuracy_km);
    }
});

test('an uncharted illuminator without an observed position supplies no passive range', () => {
  expect(PclReceiver.Receive(own, [illuminator, target], 1, 60, zeroNoise, [], 0)).toEqual([]);
});

test.each([
  [-80, 1, 0], [-74, 1, 1], [-74, 0.1, 0],
])('PCL direct pulse at %s dBm with effectiveness %s uses its own -77 dBm receiver', (received_dBm, effectiveness, expected) => {
  const picture = observedSource();
  // Encode a specified physical input level in the shared transmitter-power units. Keep the
  // bright echo channel unchanged so this test isolates availability of the direct reference.
  const power = 10 ** ((received_dBm - SensorTuning.esm.referenceSensitivity_dBm) / 10)
    * (2_000 / SensorTuning.esm.rangeRef_km) ** 2;
  const source = { ...illuminator, radar: { ...illuminator.radar, power } };
  const plots = PclReceiver.Receive(own, [source, target], effectiveness, 60, zeroNoise, picture.Records, 0);
  expect(plots).toHaveLength(expected);
});

test('illuminator velocity uncertainty widens passive Doppler error and its estimate supplies the correction', () => {
  const picture = observedSource();
  // Change the published estimate alone. The source in the scene stays the same.
  const held = { ...picture.Records[0], vel: { ...illuminator.vel }, velocityVariance: 0.0001 };
  const look = () => PclReceiver.Receive(own, [illuminator, target], 1, 60, zeroNoise, [held], 0)[0];
  const sharp = look();
  held.velocityVariance = 4;
  const uncertain = look();
  expect(sharp.velocityProjection).toBeDefined();
  expect(uncertain.velocityProjection!.error).toBeGreaterThan(sharp.velocityProjection!.error);
  held.vel.x += 1;
  const changedBelief = look();
  expect(changedBelief.velocityProjection!.value).not.toBeCloseTo(uncertain.velocityProjection!.value, 3);
});

test('a receding object can shorten the reflected path without reporting a closing receiver RV', () =>
{
    const beacon = { ...illuminator, broadcastRole: eBroadcastRole.Nav };
    const receding = { ...target, vel: { x: 10, y: -1 } };
    const radial = (receding.vel.x - own.vel.x) + 3 * (receding.vel.y - own.vel.y);
    expect(radial).toBeGreaterThan(0);
    const [plot] = PclReceiver.Receive(own, [beacon, receding], 1, 60, zeroNoise, [], 0);
    expect(plot.velocityProjection?.value).toBeCloseTo(-1, 9);
    expect(plot.radial).toBeUndefined();
});

test('PCL reports the derivatives of the inverse delay solution and rejects a direct-path coincidence', () =>
{
    const beacon = { ...illuminator, broadcastRole: eBroadcastRole.Nav };
    const [plot] = PclReceiver.Receive(own, [beacon, target], 1, 60, zeroNoise, [], 0);
    const baseline = beacon.pos.x;
    const length = 2 * Math.hypot(target.pos.x, target.pos.y);
    const solve = (distance: number, bearing: number) => (distance ** 2 - baseline ** 2)
        / (2 * (distance - baseline * Math.cos(bearing)));
    const delta = 1e-5;
    const a = plot.bearing;
    expect(plot.delayGain).toBeCloseTo((solve(length + delta, a) - solve(length - delta, a)) / (2 * delta), 5);
    expect(plot.rangeBearing_km).toBeCloseTo((solve(length, a + delta) - solve(length, a - delta)) / (2 * delta), 5);
    const between = { ...target, pos: { x: 1_000, y: 0 } };
    expect(PclReceiver.Receive(own, [beacon, between], 1, 60, zeroNoise, [], 0)).toEqual([]);
});

test('a near-collinear return must clear the uncertainty of the inverse path before providing a fix', () =>
{
    const reference = {
        offset: { x: 10_000, y: 0 }, distance: 10_000, err: 0,
        velocity: { x: 0, y: 0 }, velocityVariance: 0,
    };
    const sigma = 100;
    const boundary = SensorTuning.passive.geometrySigma * sigma;
    expect(PclGeometry.Locate(reference, boundary, 0, sigma, 0)).toBeUndefined();
    expect(PclGeometry.Locate(reference, boundary, 0.01, sigma, 0.1)).toBeUndefined();
    const fix = PclGeometry.Locate(reference, boundary + sigma, 0, sigma, 0);
    expect(fix?.measured).toBeCloseTo(reference.distance + (boundary + sigma) / 2);
    expect(fix?.errAlong).toBeCloseTo(sigma / 2);
});

test('a symmetric triangle observes just the transverse component after correcting both moving endpoints', () =>
{
    const reference = {
        offset: { x: 6_000, y: 0 }, distance: 6_000, err: 0,
        velocity: { x: 1, y: 0 }, velocityVariance: 0,
    };
    const fix = PclGeometry.Locate(reference, 4_000, Math.atan2(4, 3), 0, 0)!;
    expect(fix.measured).toBeCloseTo(5_000);
    expect(fix.pathEstimate).toBeCloseTo(5_000);
    // The excess path rate is 1.6 vy - 0.4 - 0.8 = 2 km/s, independent of vx.
    const rate = PclGeometry.Project(fix, reference, { x: 0, y: 1 }, 2, 0.16, 0)!;
    expect(rate.axis.x).toBeCloseTo(0);
    expect(rate.axis.y).toBeCloseTo(1);
    expect(rate.value).toBeCloseTo(2);
    expect(rate.error).toBeCloseTo(0.1);
});
