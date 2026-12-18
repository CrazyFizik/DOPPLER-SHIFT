// Check that independent and cooperative reports agree on a contact's lifetime.
import type { CooperativeReport, Kinematics, SourceState } from '../../../src/sim/sensors/picture/IContactPicture';
import { expect, test } from 'vitest';
import { Transponder } from '../../../src/sim/comms/Transponder';
import { SightingPicture } from '../../../src/sim/sensors/picture/SightingPicture';
import { sightingPicture } from '../picture/fixture';
import { eBearingSensor, eEmitterKind, eRangeSensor, eTrackMode, eObservationChannel, eTrackSource, eTrackStatus } from '../../../src/sim/sensors/enums';
import { LookLog, type SensorCell } from '../../../src/sim/sensors/Look';
import { esmCell, irCell } from '../../../src/sim/sensors/passive';
import { SENSOR_TUNING } from '../../../src/sim/sensors/tuning';
import { iffReply } from '../../../src/sim/ship/registry';
import { KESTREL_BLUEPRINT } from '../../../src/sim/blueprints';
import { eSide } from '../../../src/sim/ship/enums';
import { createSpaceShip, PlayerHelm } from '../../../src/sim/ship/spaceShip';

const OWN: Kinematics = { pos: { x: 0, y: 0 }, vel: { x: 0, y: 0 } };
const DEG = Math.PI / 180;
const RADAR: SensorCell = { Revisit_s: 1, Range_km: 2, Bearing_rad: 2 * DEG, Radial_kms: 0.8 };

type World = Map<number, SourceState>;
const at = (x: number, y: number, reply?: CooperativeReport): SourceState => ({ pos: { x, y }, vel: reply ? { ...reply.Vel } : { x: 0, y: 0 }, ...(reply ? { reply } : {}) });

/** One pass: a strong radar echo of each `ranged` source and a strong intercept of each `heard` one. */
function pass(picture: SightingPicture, world: World, time: number, ranged: number[], heard: { id: number; sensor: eTrackSource; emitter?: eEmitterKind }[] = [], reverse = false): void
{
  const log = new LookLog(time);
  log.Configure(eObservationChannel.Search, RADAR);
  log.Configure(eObservationChannel.Esm, esmCell());
  log.Configure(eObservationChannel.Infrared, irCell());
  for (const id of ranged)
  {
    const { pos } = world.get(id)!;
    const range = Math.hypot(pos.x, pos.y);
    log.Hit({ kind: eRangeSensor.Radar, objectId: id, pos: { ...pos }, radial: 0, errRadial: 0.01, bearing: Math.atan2(pos.y, pos.x), range,
      errAlong: 0.5, errCross: 0.5, snr: 1_000, amplitude: 1_010, perRcs: 1, accuracy_km: 0.2, refinement: 0.1 });
  }
  for (const { id, sensor, emitter } of heard)
  {
    const { pos } = world.get(id)!;
    const ir = sensor === eTrackSource.Infrared;
    log.HitBearing({ kind: ir ? eBearingSensor.Ir : eBearingSensor.Esm, objectId: id, bearing: Math.atan2(pos.y, pos.x), err: 0.001, radial: 0,
      origin: OWN.pos, snr: 100, emitter: ir ? 'plume' : emitter ?? eEmitterKind.Radar, ...(ir ? { intensity: 1 } : {}) }, 100);
  }
  picture.Integrate(reverse ? [...log.Looks].reverse() : log.Looks, time, OWN, (id) => world.get(id));
}

const esm = (id: number, emitter?: eEmitterKind) => ({ id, sensor: eTrackSource.Esm, ...(emitter ? { emitter } : {}) });

test.each([false, true])('simultaneous ESM and IR of one source start one contact whatever their order (reversed: %s)', (reverse) =>
{
  const world: World = new Map([[7, at(1_000 * Math.cos(0.2), 1_000 * Math.sin(0.2))]]);
  const picture = sightingPicture(1);
  const heard = [esm(7), { id: 7, sensor: eTrackSource.Infrared }];
  pass(picture, world, 0, [], reverse ? heard.reverse() : heard);
  expect(picture.Contacts).toHaveLength(1);
});

test('sources on resolved bearings start separate contacts', () =>
{
  const world: World = new Map([[7, at(1_000 * Math.cos(0.2), 1_000 * Math.sin(0.2))], [8, at(1_000 * Math.cos(0.5), 1_000 * Math.sin(0.5))]]);
  const picture = sightingPicture(1);
  pass(picture, world, 0, [], [esm(7), { id: 8, sensor: eTrackSource.Infrared }]);
  expect(picture.Contacts).toHaveLength(2);
});

test('a lost contact whose source answers again before it is forgotten keeps its number', () =>
{
  const world: World = new Map([[7, at(4_000, 0)]]);
  const picture = sightingPicture(5);
  let time = 0;
  for (; time <= 20; time++) pass(picture, world, time, [7]);
  const [contact] = picture.Contacts;
  const number = contact.Number;
  for (const end = time + SENSOR_TUNING.tracker.lost_s + 10; time <= end; time += 10) pass(picture, world, time, []);
  expect(contact.Mode).toBe(eTrackMode.Lost);
  for (const end = time + 20; time <= end; time++) pass(picture, world, time, [7]);
  expect(picture.Contacts).toEqual([contact]);
  expect(contact.Number).toBe(number);
  expect(contact.Status).toBe(eTrackStatus.Confirmed);
});

test('an open transponder answers an interrogation for the burst only, and not at all when off', () =>
{
  const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11, blueprint: KESTREL_BLUEPRINT }, new PlayerHelm());
  const transponder = new Transponder();
  const reply = iffReply(ship.identity);
  transponder.Answer(10, { x: 1, y: 2 }, { x: 0.1, y: 0 }, reply);
  expect(transponder.Reply(10)?.Pos).toEqual({ x: 1, y: 2 });
  expect(transponder.Reply(10 + SENSOR_TUNING.iff.burst_s + 1)).toBeNull();
  transponder.Switch(false);
  transponder.Answer(20, { x: 1, y: 2 }, { x: 0.1, y: 0 }, reply);
  expect(transponder.Reply(20)).toBeNull();
});

test('forgetting a contact does not make the last message new again', () =>
{
  const picture = sightingPicture(8);
  const receive = (now: number, sent: number) => picture.Integrate([], now, OWN, () => undefined,
    [{ Source: 12, Report: { Time: sent, Pos: { x: 500, y: -200 }, Vel: { x: 0.5, y: 0 } } }]);
  receive(41, 40);
  const previous = picture.Contacts[0].Reference;
  picture.Retain(() => false);
  receive(42, 40);
  receive(43, 39);
  expect(picture.Contacts).toHaveLength(0);
  receive(44, 44);
  expect(picture.Contacts).toHaveLength(1);
  expect(picture.Contacts[0].Reference).not.toBe(previous);
  expect(picture.Contacts[0].Number).toBe(2);
  picture.Retain(() => false);
  const expired = 44 + SENSOR_TUNING.tracker.lost_s + SENSOR_TUNING.tracker.retention_s + 1;
  receive(expired, 44);
  expect(picture.Contacts).toHaveLength(0);
  receive(expired + 1, expired);
  expect(picture.Contacts[0].Number).toBe(3);
});

test('a failed attempt cannot resurrect a lost line', () =>
{
  const world: World = new Map([[1, at(1_000, 0)]]);
  const picture = sightingPicture(33);
  for (let i = 1; i <= 30; i++) pass(picture, world, i, [], [esm(1)]);
  const line = picture.Contacts[0];
  expect(line.Status).toBe(eTrackStatus.Confirmed);
  const time = 31 + SENSOR_TUNING.tracker.bearingLost_s;
  pass(picture, world, time, []);
  expect(line.Status).toBe(eTrackStatus.Lost);
  const log = new LookLog(time + 1);
  log.Configure(eObservationChannel.Esm, esmCell());
  log.Miss(eObservationChannel.Esm, 1, 0.01, 0);
  picture.Integrate(log.Looks, time + 1, OWN, id => world.get(id));
  expect(line.Status).toBe(eTrackStatus.Lost);
  pass(picture, world, time + 2, [], [esm(1)]);
  expect(line.Status).toBe(eTrackStatus.Confirmed);
});
