import { expect, test } from 'vitest';
import { createRng } from '../../../src/sim/rng';
import { eBearingSensor, eEmitterKind, eObservationChannel } from '../../../src/sim/sensors/enums';
import { ObservationBuffer } from '../../../src/sim/sensors/ObservationBuffer';
import { EsmReceiver } from '../../../src/sim/sensors/units/EsmReceiver';
import { SensorTuning } from '../../../src/sim/sensors/SensorTuning';
import { at } from '../../fixtures/sensors';
import { InformationLadder } from '../../../src/sim/sensors/InformationLadder';
import { createPicture } from '../picture/fixture';

function receive(picture: ReturnType<typeof createPicture>, time: number, reading: number, ownSpeed = 0,
  source = at(2, 3000, 0)) {
  const own = at(1, 0, 0, { vel: { x: ownSpeed, y: 0 } });
  const log = new ObservationBuffer(time);
  log.Configure(eObservationChannel.Esm, EsmReceiver.Cell());
  log.HitBearing({ kind: eBearingSensor.Esm, objectId: source.id, emitter: eEmitterKind.Radar,
    bearing: Math.atan2(source.pos.y, source.pos.x), err: .002, origin: own.pos, radial: reading }, 100);
  picture.Integrate(log.Looks, time, own, () => source);
  return picture.Records[0]?.radialReading;
}

test('an ESM line carries the measured Doppler even when the physical source disagrees', () => {
  const picture = createPicture(7);
  for (let t = 1; t <= 60; t++) receive(picture, t, -1.2);
  const speed = picture.Records[0].radialReading!;
  expect(speed.estimated).toBe(false);
  expect(speed.value).toBeCloseTo(-1.2, 8);
  expect(speed.sigma).toBe(SensorTuning.esm.radialSigma_kms);
});

test.each([300, 600, 1200])('the Doppler sign follows a straight flyby after %i seconds of approach', closest => {
  const picture = createPicture(7);
  const atTime = (t: number) => {
    const x = 7 * (closest - t);
    const emitter = at(2, x, 3000, { vel: { x: -7, y: 0 } });
    return receive(picture, t, -7 * x / Math.hypot(x, 3000), 0, emitter);
  };
  for (let t = 1; t < closest - 60; t++) atTime(t);
  expect(atTime(closest - 60)!.value).toBeLessThan(-.5);
  const number = picture.Records[0].number;
  for (let t = closest - 59; t < closest + 60; t++) atTime(t);
  expect(atTime(closest + 60)!.value).toBeGreaterThan(.5);
  for (let t = closest + 61; t < closest + 120; t++) atTime(t);
  expect(atTime(closest + 120)!.value).toBeGreaterThan(1.5);
  expect(picture.Records[0].number).toBe(number);
});

test('a known change in observer velocity takes effect on the next look and in a restored picture', () => {
  const picture = createPicture(9);
  for (let t = 1; t <= 80; t++) receive(picture, t, .75);
  const copy = picture.Clone(createRng(7));
  const changed = receive(picture, 81, -1.25, 2)!;
  expect(changed.value).toBeCloseTo(-1.25, 7);
  expect(receive(copy, 81, -1.25, 2)).toEqual(changed);
  expect(receive(copy, 82, .75, 0)!.value).toBeCloseTo(.75, 7);
  expect(picture.Records[0].radialReading).toEqual(changed);
});

test('a small or changing speed on a coarse receiver shows no sign on the bridge', () => {
  const picture = createPicture(19);
  const shown = (t: number, radial: number) => {
    const { value, sigma } = receive(picture, t, radial)!;
    return InformationLadder.Scalar(value, sigma!, InformationLadder.KilometresPerSecond, InformationLadder.Confidence);
  };
  for (let t = 1; t < 3; t++) receive(picture, t, 0);
  for (let t = 3; t <= 180; t++) expect(shown(t, t <= 120 ? 0 : t <= 150 ? .2 : -.2)).toBeNull();
  expect(Math.sign(shown(181, 2)!.Value)).toBe(1);
  expect(Math.sign(shown(182, -2)!.Value)).toBe(-1);
});
