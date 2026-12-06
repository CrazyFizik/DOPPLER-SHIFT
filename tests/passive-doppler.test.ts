import { expect, test } from 'vitest';
import { stepPassiveRadar } from '../src/sim/sensors/passive';
import { eBroadcastRole, eObjectKind, eRangeSensor, eTrackStatus } from '../src/sim/sensors/enums';
import type { Signature } from '../src/sim/sensors/signature';
import { createTracker, radialEstimate, updateTracker } from '../src/sim/sensors/tracker';
import { SENSOR_TUNING } from '../src/sim/sensors/tuning';
import { illumination, REFERENCE_RCS } from './fixtures/sensors';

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

test('independent PCL illuminators update one target track in the same tick', () => {
  const observer = signature(1, 0, 0);
  const lamps = [2_000, -2_000].map((y, index) => ({
    ...signature(10 + index, 0, y), rcs: 0, broadcastRole: eBroadcastRole.Nav,
    radar: { power: 1, channel: 0, ...illumination() },
  }));
  const target = signature(2, 1_000, 0);
  const plots = stepPassiveRadar(observer, [...lamps, target], 1, 60, zeroNoise, [], 0);
  expect(plots).toHaveLength(2);
  const run = (input: typeof plots) => {
    const tracker = createTracker();
    updateTracker(tracker, input, [], 0, origin);
    return tracker;
  };
  const forward = run(plots), reverse = run([...plots].reverse());
  expect(forward.tracks).toHaveLength(1);
  expect(forward.tracks[0].status).toBe(eTrackStatus.Confirmed);
  expect(forward.tracks[0].updates).toBe(2);
  expect(reverse.tracks).toEqual(forward.tracks);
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

test('a first passive fix provides no receiver RV and does not reduce unknown transverse velocity uncertainty', () => {
  const [plot] = stepPassiveRadar(own, [{ ...illuminator, broadcastRole: eBroadcastRole.Nav }, target], 1, 60, zeroNoise, [], 0);
  const tracker = createTracker();
  updateTracker(tracker, [plot], [], 0, own.pos, { ownVel: own.vel });
  const track = tracker.tracks[0] ?? tracker.initiators[0];
  expect(track).toBeDefined();
  expect(track.velocityProjection).toBeDefined();
  expect(track.vel).toEqual({ x: 0, y: 0 });
  expect(track.cov.vv).toBe(SENSOR_TUNING.tracker.initialVelocitySigma_kms ** 2);
  expect(radialEstimate(track, 0, own.pos, own.vel)).toBeUndefined();
});

test('a mature position solution can report explicitly estimated receiver RV without treating PCL Doppler as radial', () => {
  const tracker = createTracker();
  for (let time = 0; time <= 1_200; time += 10) updateTracker(tracker, [{
    kind: eRangeSensor.Passive, objectId: 3, pos: { x: 1_000 + time, y: 0 }, bearing: 0, range: 1_000 + time,
    errAlong: 1, errCross: 1, snr: 1_000, amplitude: 1_010, perRcs: 1_000, accuracy_km: 1, refinement: 1,
  }], [], time, origin);
  const track = tracker.tracks[0];
  const radial = radialEstimate(track, 1_200, origin, { x: 0.2, y: 0 });
  expect(radial?.estimated).toBe(true);
  expect(radial?.value).toBeCloseTo(0.8, 2);
});

test('incompatible passive Doppler components do not associate just because their positions coincide', () => {
  const tracker = createTracker();
  const base = { kind: eRangeSensor.Passive, objectId: 3, pos: { x: 1_000, y: 0 }, bearing: 0, range: 1_000,
    errAlong: 1, errCross: 1, snr: 1_000, amplitude: 1_010, perRcs: 1_000, accuracy_km: 1, refinement: 1 };
  updateTracker(tracker, [{ ...base, velocityProjection: { axis: { x: 0, y: 1 }, value: 1, error: 0.01 } }], [], 0, origin);
  updateTracker(tracker, [{ ...base, velocityProjection: { axis: { x: 0, y: 1 }, value: 2, error: 0.01 } }], [], 1, origin);
  expect(tracker.tracks).toHaveLength(2);
});

test('a known fast transverse contact stays in the Doppler gate when its line of sight rotates', () => {
  const tracker = createTracker();
  const base = { kind: eRangeSensor.Radar, objectId: 3, pos: { x: 1_000, y: 0 }, bearing: 0, range: 1_000,
    radial: 0, errRadial: 0.01, errAlong: 1, errCross: 1, snr: 1_000, amplitude: 1_010, perRcs: 1_000, accuracy_km: 1, refinement: 1 };
  updateTracker(tracker, [base], [], 0, origin);
  const held = tracker.tracks[0];
  // An existing position-derived motion solution; its transverse component was not zero just because RV was zero.
  held.vel = { x: 0, y: 100 };
  held.cov.vv = 0.01;
  const pos = { x: 1_000, y: 100 };
  updateTracker(tracker, [{ ...base, pos, range: Math.hypot(pos.x, pos.y), bearing: Math.atan2(pos.y, pos.x),
    radial: 100 * pos.y / Math.hypot(pos.x, pos.y) }], [], 1, origin);
  expect(tracker.tracks).toHaveLength(1);
  expect(held.updates).toBe(2);
});

test('a large observed passive velocity component widens its geometry uncertainty', () => {
  const look = (velocity: number) => stepPassiveRadar(own,
    [{ ...illuminator, broadcastRole: eBroadcastRole.Nav }, { ...target, vel: { x: 2, y: velocity } }],
    1, 60, zeroNoise, [], 0)[0];
  expect(look(100).velocityProjection!.error).toBeGreaterThan(10 * look(1).velocityProjection!.error);
});
