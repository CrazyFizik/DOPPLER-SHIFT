import { CmsTuning } from '../../../src/sim/sensors/units/CmsTuning';
import { expect, test } from 'vitest';
import { createRng } from '../../../src/sim/rng';
import { ContactPicture } from '../../../src/sim/sensors/contact/ContactPicture';
import { eObservationChannel, eTrackStatus, eTrackSource } from '../../../src/sim/sensors/enums';
import { OWN, fix, frame, line, point } from '../contacts/sample-looks';

const create = (capacity: number) => new ContactPicture(createRng(15), capacity);
const report = (Source: number, Time: number) => ({ Source, Report: { Time, Pos: point(3_000 * Source).pos, Vel: OWN.vel } });

function acquire(picture: ContactPicture, sources: number[]): void
{
    for (let time = 1; time <= 3; time++)
    {
        const log = frame(time);
        for (const source of sources) fix(log, source, point(3_600 * source));
        picture.Integrate(log.Looks, time, OWN, () => undefined);
    }
}

function pair(capacity: number): ContactPicture
{
    const picture = create(capacity);
    acquire(picture, [2, 3]);
    for (let time = 4; time <= 6; time++)
    {
        const log = frame(time);
        fix(log, 2, point(8_000));
        picture.Integrate(log.Looks, time, OWN, () => undefined);
    }
    expect(picture.Records).toHaveLength(2);
    expect(picture.OccupiedSlots).toBe(2);
    picture.Release(eObservationChannel.Search);
    return picture;
}

test('a reserved number and the directed echo survive pressure from new reports', () =>
{
    const picture = create(3);
    acquire(picture, [2, 3, 4]);
    picture.Release(eObservationChannel.Search);
    picture.SetReservations(new Set([1]));
    const directed = picture.Integrate([], 4, OWN, () => undefined, [report(7, 4), report(8, 4)], 2);
    expect(directed).toBe(2);
    expect(picture.Records.map(r => [r.key, r.number])).toEqual([[2, 1], [3, 2], [7, 4]]);
    expect(picture.OccupiedSlots).toBe(3);
    expect(picture.RecordByKey(8)).toBeUndefined();
    picture.SetReservations(new Set());
    picture.Integrate([], 5, OWN, () => undefined, [], directed);
    expect(picture.RecordByKey(8)).toMatchObject({ number: 5, lastRange: 4 });
    expect(picture.RecordByNumber(2)?.key).toBe(3);
    expect(picture.OccupiedSlots).toBe(3);
});

test('a line lost before admission cannot take a number when a reservation ends', () =>
{
    const picture = create(1);
    for (let time = 1; time <= 3; time++)
    {
        const log = frame(time);
        line(log, 2, 0, 0.03);
        line(log, 3, Math.PI / 2, 0.03);
        picture.Integrate(log.Looks, time, OWN, () => undefined);
    }
    expect(picture.RecordByKey(2)?.number).toBe(1);
    expect(picture.RecordByKey(3)).toBeUndefined();
    const lost = 3 + 7200; // Far beyond the angular search cell.
    picture.SetReservations(new Set([1]));
    picture.Integrate([], lost, OWN, () => undefined);
    picture.SetReservations(new Set());
    picture.Integrate([], lost + 1, OWN, () => undefined);
    expect(picture.RecordByKey(2)).toMatchObject({ number: 1, status: eTrackStatus.Lost });
    expect(picture.RecordByKey(3)).toBeUndefined();
    picture.Integrate([], lost + 2, OWN, () => undefined, [report(3, lost + 2)]);
    expect(picture.RecordByKey(3)).toMatchObject({ number: 2, status: eTrackStatus.Confirmed });
    expect(picture.RecordByNumber(1)).toBeUndefined();
});

test('an unsupported waiting point cannot evict a coasting point on an empty pass', () =>
{
    const picture = create(1);
    acquire(picture, [2, 3]);
    picture.Release(eObservationChannel.Search);
    picture.Integrate([], 4, OWN, () => undefined);
    expect(picture.RecordByKey(2)).toMatchObject({ number: 1, lastRange: 3 });
    expect(picture.RecordByKey(3)).toBeUndefined();
    picture.Integrate([], 5, OWN, () => undefined, [report(3, 5)]);
    expect(picture.RecordByKey(3)).toMatchObject({ number: 2, lastRange: 5 });
});

test('a reserved hidden source keeps its own slot while a coasting neighbour can be evicted', () =>
{
    const picture = pair(2);
    const hidden = picture.RecordByKey(3)!;
    picture.SetReservations(new Set([hidden.number]));
    picture.Integrate([], 7, OWN, () => undefined, [report(4, 7)]);
    expect(picture.RecordByKey(3)).toBe(hidden);
    expect(picture.RecordByKey(2)).toBeUndefined();
    expect(picture.RecordByKey(4)).toMatchObject({ number: 3, lastRange: 7 });
    expect(picture.OccupiedSlots).toBe(2);
});

test('two independent old forecasts make room for two arrivals', () =>
{
    const picture = pair(3);
    picture.Integrate([], 7, OWN, () => undefined, [report(5, 7)]);
    const time = 7 + CmsTuning.SourceRecent_s[eTrackSource.Esm] + 1;
    picture.Integrate([], time, OWN, () => undefined, [report(6, time), report(7, time)]);
    expect(picture.RecordByKey(5)).toMatchObject({ number: 3, status: eTrackStatus.Coasting });
    expect(picture.Records.map(r => r.key)).toEqual([5, 6, 7]);
    expect(picture.OccupiedSlots).toBe(3);
});
