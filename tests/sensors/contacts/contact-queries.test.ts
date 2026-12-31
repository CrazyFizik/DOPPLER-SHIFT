import type { IKinematics } from '../../../src/sim/sensors/picture/IContactPicture';
import { ContactQueries } from '../../../src/sim/sensors/picture/ContactQueries';
import { expect, test } from 'vitest';
import type { ContactPicture } from '../../../src/sim/sensors/contact/ContactPicture';
import { createPicture } from '../picture/fixture';
import { fix, frame } from './sample-looks';
import { eRangeSensor, eObservationChannel } from '../../../src/sim/sensors/enums';
import type { IObservation } from '../../../src/sim/sensors/Observation';
import { ObservationBuffer } from '../../../src/sim/sensors/ObservationBuffer';
import type { IRadarPlot } from '../../../src/sim/sensors/radar/RadarEcho';
import { Detection } from '../../../src/sim/sensors/signals/Detection';
import { SensorTuning } from '../../../src/sim/sensors/SensorTuning';

const OWN: IKinematics = { pos: { x: 0, y: 0 }, vel: { x: 0, y: 0 } };
const FRAME = 16;
const SNR = 40;

/** A detected look at the source: never missed at this SNR, its first fix's offset refined within a few looks. */
function radarLook(time: number, truth: IKinematics): IObservation
{
  const log = new ObservationBuffer(time);
  log.Configure(eObservationChannel.Search, { Revisit_s: FRAME, Range_km: 2, Bearing_rad: 2 * Math.PI / 180, Radial_kms: 0.8 });
  const range = Math.hypot(truth.pos.x, truth.pos.y);
  const bearing = Math.atan2(truth.pos.y, truth.pos.x);
  const plot: IRadarPlot = {
    kind: eRangeSensor.Radar, objectId: 2, pos: { ...truth.pos }, bearing, range,
    radial: (truth.vel.x * truth.pos.x + truth.vel.y * truth.pos.y) / range, errRadial: 0.1,
    errAlong: 0.3, errCross: range * 0.002, snr: SNR, amplitude: SNR + Detection.Threshold(SensorTuning.radar.pfa),
    perRcs: 1, accuracy_km: 0.2, refinement: 1,
  };
  log.Hit(plot);
  return log.Looks[0];
}

/** A source coasting at `vel` from `pos`, then burning at `accel` from `burnAt` on. */
function source(pos: { x: number; y: number }, vel: { x: number; y: number }, burnAt = Infinity, accel = { x: 0, y: 0 }): (t: number) => IKinematics
{
  return (t) =>
  {
    const b = Math.max(0, t - burnAt);
    return {
      pos: { x: pos.x + vel.x * t + accel.x * b * b / 2, y: pos.y + vel.y * t + accel.y * b * b / 2 },
      vel: { x: vel.x + accel.x * b, y: vel.y + accel.y * b },
    };
  };
}

/** Run a picture on the source's looks every frame while `looking(t)` holds, up to `until`. */
function run(truth: (t: number) => IKinematics, until: number, looking: (t: number) => boolean = () => true): ContactPicture
{
  const picture = createPicture(7);
  for (let time = 0; time <= until; time += FRAME)
  {
    const state = truth(time);
    picture.Integrate(looking(time) ? [radarLook(time, state)] : [], time, OWN, () => state);
  }
  return picture;
}

test('a copied publication has no owner link and ages its two position axes from the publication tick', () =>
{
  const picture = createPicture(4);
  const state = { pos: { x: 1_000, y: 0 }, vel: { x: 0.1, y: 0 } };
  for (let i = 1; i <= 6; ++i) picture.Integrate([radarLook(i * FRAME, state)], i * FRAME, OWN, () => state);
  const original = picture.Records[0];
  const copy = structuredClone(original);
  expect('contact' in original).toBe(false);
  const now = copy.publishedAt;
  expect(ContactQueries.Position(copy, now)).toEqual(picture.Contacts[0].Estimate.Mark);
  expect(ContactQueries.ErrorAt(copy, now, copy.uncertainty)).toEqual(ContactQueries.ErrorAt(original, now, original.uncertainty));
  expect(ContactQueries.PredictedBearing(copy, OWN.pos, now)).toEqual(ContactQueries.PredictedBearing(original, OWN.pos, now));
  expect(ContactQueries.ErrorAt(copy, now + 60, copy.gateError) ** 2).toBeCloseTo(copy.gateError ** 2 + 2 * 60 ** 2 * copy.velocityVariance, 8);
  expect(ContactQueries.ErrorAt(copy, now + 60, copy.gateError)).toBeGreaterThan(copy.gateError);
});

test('a new report resets the old position error without changing the lifetime or repeating the correction', () =>
{
  const truth = source({ x: 2_000, y: 0 }, { x: 0, y: 4 }, 15 * FRAME, { x: 0.002, y: 0.001 });
  const picture = run(truth, 40 * FRAME);
  const previous = picture.Records[0];
  const { reference, number } = previous;
  expect(previous.uncertainty).toBeGreaterThan(0);
  const time = 40 * FRAME + 1;
  const state = truth(time);
  const reports = [{ Source: 2, Report: { Time: time, Pos: state.pos, Vel: state.vel } }];
  picture.Integrate([], time, OWN, () => undefined, reports);
  const record = picture.Records[0];
  expect(record).toMatchObject({ reference, number, pos: state.pos, errAlong: 0, errCross: 0, uncertainty: 0 });
  picture.Integrate([], time + 1, OWN, () => undefined, reports);
  expect(record.lastUpdate).toBe(time);
  expect(Math.abs(record.pos!.x - state.pos.x - state.vel.x)).toBeLessThanOrEqual(record.uncertainty);
  expect(record.uncertainty).toBeLessThan(0.02);
});

test('an independent position is compared with the absolute fix error even after the track settles', () =>
{
    const picture = createPicture(7);
    const ship = { pos: { x: 6000, y: 0 }, vel: { x: 0, y: 0 } };
    for (let time = 0; time <= 640; time += FRAME)
    {
        const log = frame(time, FRAME);
        fix(log, 2, ship, { errAlong: 1, errCross: 10, refinement: 0 });
        picture.Integrate(log.Looks, time, OWN, () => ship);
    }
    const contact = picture.Records[0];
    const { x, y } = contact.pos!;
    expect(contact.gateError).toBeGreaterThan(9);
    expect(ContactQueries.InGate(contact, OWN.pos, { x, y: y + 15 }, 640)).toBe(true);
    expect(ContactQueries.InGate(contact, OWN.pos, { x, y: y + 30 }, 640)).toBe(false);
});

test('a zero-width publication stays exact on screen even with the association variance floor', () =>
{
  const picture = createPicture(1);
  picture.Integrate([], 10, OWN, () => undefined, [{ Source: 2, Report: {
    Time: 10, Pos: { x: 1_000, y: 0 }, Vel: { x: 0, y: 0 },
  } }]);
  const record = picture.Records[0];
  expect(record.uncertainty).toBe(0);
  expect(ContactQueries.InGate(record, OWN.pos, { x: 1_003.70, y: 0 }, 10)).toBe(true);
  expect(ContactQueries.InGate(record, OWN.pos, { x: 1_003.72, y: 0 }, 10)).toBe(false);
});

test('checking several rows against one snapshot preserves both positions and directions through the angle seam', () =>
{
  const picture = createPicture(1);
  picture.Integrate([], 10, OWN, () => undefined, [{ Source: 2, Report: {
    Time: 10, Pos: { x: -100, y: 0 }, Vel: { x: 2, y: 0 },
  } }]);
  const point = picture.Records[0];
  const line = { ...point, pos: null, bearing: Math.PI - 0.001, gateError: 0.01 };
  const positions = [{ x: -90, y: -0.1 }, { x: 90, y: 0 }, { x: -90, y: 50 }, { x: -10_000, y: 0 }];
  const angles: number[] = [];
  const inRow = (row: typeof point) => positions.map(ContactQueries.Gate(row, OWN.pos, 15, angles));
  expect(inRow(line)).toEqual([true, false, false, true]);
  expect(inRow(point)).toEqual([true, false, false, false]);
  expect(inRow({ ...line, bearing: 0 })).toEqual([false, true, false, false]);
});
