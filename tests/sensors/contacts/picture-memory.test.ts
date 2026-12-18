import { ContactQueries } from '../../../src/sim/sensors/picture/ContactQueries';
import { expect, test } from 'vitest';
import { SightingPicture } from '../../../src/sim/sensors/picture/SightingPicture';
import { sightingPicture } from '../picture/fixture';
import { eBearingSensor, eExistenceModel } from '../../../src/sim/sensors/enums';
import { fix, frame, line, OWN, point } from './sample-looks';

const subjectAt = (t: number) => point(5_000, 0.3 * t, 0, 0.3);

test('reordering a captured pass for delivery cannot reassign numbers or change the published history', () =>
{
    const original = sightingPicture(1044);
    const replay = sightingPicture(1044);
    for (let time = 0; time < 60; time++)
    {
        const log = frame(time);
        const a = subjectAt(time);
        const b = point(100, 2_500 + time, 0, 1);
        const source = (id: number) => id === 7 ? a : b;
        // Encounter order is deliberately different from source ID order.
        fix(log, 7, a);
        fix(log, 2, b);
        line(log, 7, 0, 0.001);
        line(log, 2, Math.PI / 2, 0.001, { kind: eBearingSensor.Ir });
        original.Integrate(log.Looks, time, OWN, source);
        const copies = log.Looks.map(look => ({ ...look }));
        const delivery = time % 2 ? copies.reverse() : [copies[1], copies[3], copies[0], copies[2]];
        replay.Integrate(Object.freeze(delivery), time, OWN, source);
        expect(replay.Records).toEqual(original.Records);
    }
    expect(original.RecordByKey(7)?.number).toBe(1);
    expect(original.RecordByKey(2)?.number).toBe(2);
});

function receive(picture: SightingPicture, now: number, sent: number, source = 1): void
{
    picture.Integrate([], now, OWN, () => undefined,
        [{ Source: source, Report: { Time: sent, Pos: { x: 500, y: 0 }, Vel: { x: 0.5, y: 0 } } }]);
}

test('a delayed first message dates the local history at receipt and the observation at transmission', () =>
{
    const picture = sightingPicture(1);
    receive(picture, 100, 40);
    expect(picture.Records[0]).toMatchObject({ createdAt: 100, lastUpdate: 40, pos: { x: 530, y: 0 } });
    receive(picture, 101, 99);
    expect(picture.Records[0]).toMatchObject({ createdAt: 100, lastUpdate: 99, number: 1 });
});

test('a future message cannot occupy a slot or suppress a current report by the same sender', () =>
{
    const picture = sightingPicture(1, eExistenceModel.Sequential, 1);
    receive(picture, 100, 110);
    expect(picture.Records).toHaveLength(0);
    receive(picture, 101, 101);
    expect(picture.Records[0]).toMatchObject({ lastUpdate: 101, number: 1 });
});

test('sender timestamps survive prolonged slot churn and reject replays after their own expiry', () =>
{
    const picture = sightingPicture(1, eExistenceModel.Sequential, 1);
    for (let t = 1; t <= 200; t++) receive(picture, t, t, t);
    expect(picture.Records[0].number).toBe(200);
    picture.Retain(() => false);
    for (let sender = 1; sender <= 200; sender++) receive(picture, 201, sender, sender);
    expect(picture.Records).toHaveLength(0);
    const late = 201 + ContactQueries.MemoryDuration;
    for (let sender = 1; sender <= 200; sender++) receive(picture, late, sender, sender);
    expect(picture.Records).toHaveLength(0);
    receive(picture, late, late, 1);
    expect(picture.Records[0]).toMatchObject({ number: 201, lastUpdate: late });
});

test.each([0, 1])('the first independent observation after a gap reuses only an unexpired number, %s s past the limit', gap =>
{
    const picture = sightingPicture(2);
    const subject = point(1_000);
    for (const time of [0, ContactQueries.MemoryDuration + gap])
    {
        const log = frame(time);
        fix(log, 1, subject);
        picture.Integrate(log.Looks, time, OWN, () => subject);
    }
    expect(picture.Records.map(record => record.number)).toEqual([1 + gap]);
    expect(picture.Records[0].createdAt).toBe(gap ? ContactQueries.MemoryDuration + gap : 0);
});

test.each([0, -1, 1.5, Infinity, NaN])('invalid CMS capacity %s is rejected', capacity =>
{
    expect(() => sightingPicture(1, eExistenceModel.Sequential, capacity)).toThrow(RangeError);
});
