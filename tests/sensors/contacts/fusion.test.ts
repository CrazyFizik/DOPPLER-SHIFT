// Check that independent and cooperative reports agree on a contact's lifetime.
import { CmsTuning } from '../../../src/sim/sensors/units/CmsTuning';
import type { ICooperativeReport, IKinematics, ISourceState } from '../../../src/sim/sensors/picture/IContactPicture';
import { expect, test } from 'vitest';
import { Transponder } from '../../../src/sim/comms/Transponder';
import type { ContactPicture } from '../../../src/sim/sensors/contact/ContactPicture';
import { createPicture } from '../picture/fixture';
import { eBearingSensor, eEmitterKind, eRangeSensor, eObservationChannel, eTrackSource } from '../../../src/sim/sensors/enums';
import type { ISensorCell } from '../../../src/sim/sensors/Observation';
import { ObservationBuffer } from '../../../src/sim/sensors/ObservationBuffer';
import { EsmReceiver } from '../../../src/sim/sensors/units/EsmReceiver';
import { Irst } from '../../../src/sim/sensors/units/Irst';
import { SensorTuning } from '../../../src/sim/sensors/SensorTuning';
import { iffReply } from '../../../src/sim/ship/registry';
import { KESTREL_BLUEPRINT } from '../../../src/sim/blueprints';
import { eSide } from '../../../src/sim/ship/enums';
import { createSpaceShip, PlayerHelm } from '../../../src/sim/ship/spaceShip';

const OWN: IKinematics = { pos: { x: 0, y: 0 }, vel: { x: 0, y: 0 } };
const DEG = Math.PI / 180;
const RADAR: ISensorCell = { Revisit_s: 1, Range_km: 2, Bearing_rad: 2 * DEG, Radial_kms: 0.8 };

type World = Map<number, ISourceState>;
const at = (x: number, y: number, reply?: ICooperativeReport): ISourceState => ({ pos: { x, y }, vel: reply ? { ...reply.Vel } : { x: 0, y: 0 }, ...(reply ? { reply } : {}) });

/** One pass: a strong radar echo of each `ranged` source and a strong intercept of each `heard` one. */
function pass(picture: ContactPicture, world: World, time: number, ranged: number[], heard: { id: number; sensor: eTrackSource; emitter?: eEmitterKind }[] = [], reverse = false): void
{
  const log = new ObservationBuffer(time);
  log.Configure(eObservationChannel.Search, RADAR);
  log.Configure(eObservationChannel.Esm, EsmReceiver.Cell());
  log.Configure(eObservationChannel.Infrared, Irst.Cell());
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
  const picture = createPicture(1);
  const heard = [esm(7), { id: 7, sensor: eTrackSource.Infrared }];
  pass(picture, world, 0, [], reverse ? heard.reverse() : heard);
  expect(picture.Contacts).toHaveLength(1);
});

test('sources on resolved bearings start separate contacts', () =>
{
  const world: World = new Map([[7, at(1_000 * Math.cos(0.2), 1_000 * Math.sin(0.2))], [8, at(1_000 * Math.cos(0.5), 1_000 * Math.sin(0.5))]]);
  const picture = createPicture(1);
  pass(picture, world, 0, [], [esm(7), { id: 8, sensor: eTrackSource.Infrared }]);
  expect(picture.Contacts).toHaveLength(2);
});

test('an open transponder answers an interrogation for the burst only, and not at all when off', () =>
{
  const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11, blueprint: KESTREL_BLUEPRINT }, new PlayerHelm());
  const transponder = new Transponder();
  const reply = iffReply(ship.identity);
  transponder.Answer(10, { x: 1, y: 2 }, { x: 0.1, y: 0 }, reply);
  expect(transponder.Reply(10)?.Pos).toEqual({ x: 1, y: 2 });
  expect(transponder.Reply(10 + SensorTuning.iff.burst_s + 1)).toBeNull();
  transponder.Switch(false);
  transponder.Answer(20, { x: 1, y: 2 }, { x: 0.1, y: 0 }, reply);
  expect(transponder.Reply(20)).toBeNull();
});

test('forgetting a contact does not make the last message new again', () =>
{
  const picture = createPicture(8);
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
  expect(picture.Records[0].number).toBe(2);
  picture.Retain(() => false);
  const expired = 44 + CmsTuning.Lost_s + CmsTuning.Retention_s + 1;
  receive(expired, 44);
  expect(picture.Contacts).toHaveLength(0);
  receive(expired + 1, expired);
  expect(picture.Records[0].number).toBe(3);
});
