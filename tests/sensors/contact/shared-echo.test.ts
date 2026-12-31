import { describe, expect, test } from 'vitest';
import { createRng } from '../../../src/sim/rng';
import { ContactPicture } from '../../../src/sim/sensors/contact/ContactPicture';
import { eBearingSensor, eEmitterKind, eObservationChannel, eRangeSensor, eTrackSource } from '../../../src/sim/sensors/enums';
import { Irst } from '../../../src/sim/sensors/units/Irst';
import { EsmReceiver } from '../../../src/sim/sensors/units/EsmReceiver';
import type { ObservationBuffer } from '../../../src/sim/sensors/ObservationBuffer';
import { OWN, fix, frame, line, point } from '../contacts/sample-looks';

const thermal = { kind: eBearingSensor.Ir, snr: 100 };
const thermalSigma = Irst.BearingSigma_rad(thermal.snr);
const bodies = [OWN, OWN, point(5990), point(6010), point(6000)];
const create = () => new ContactPicture(createRng(29), 8);
/** One cell holds two sources. The stronger stands for it, and the other gets no look at all. */
function common(log: ObservationBuffer, source = 2, heat = false): void
{
    if (heat) line(log, source, 0, thermalSigma, thermal);
    else fix(log, source, bodies[4]);
}
function separate(log: ObservationBuffer): void
{
    for (const id of [2, 3]) fix(log, id, bodies[id]);
}
function pass(picture: ContactPicture, from: number, to: number, fill: (log: ObservationBuffer) => void): number[]
{
    const reads: number[] = [];
    for (let time = from; time <= to; time++)
    {
        const log = frame(time);
        fill(log);
        picture.Integrate(log.Looks, time, OWN, id => { reads.push(id); return bodies[id]; });
    }
    return reads;
}
const numbers = (picture: ContactPicture) => picture.Records.map(t => [t.key, t.number, t.reference]).sort((a, b) => a[0] - b[0]);

describe('one receiver return per visible source', () =>
{
    test.each([true, false])('a hidden neighbour cannot replace an independently heard source, heat first %s', first =>
    {
        const picture = create();
        const radio = (log: ObservationBuffer) => line(log, 2, 0, 0.04);
        pass(picture, 1, 3, radio);
        const file = picture.Records[0];
        pass(picture, 4, 8, log =>
        {
            if (first) common(log, 2, true);
            radio(log);
            if (!first) common(log, 2, true);
        });
        expect(picture.RecordByKey(2)).toBe(file);
        expect(picture.RecordByKey(3)).toBeUndefined();
        expect(picture.Contacts).toHaveLength(1);
        expect(file.sourceSeen[eTrackSource.Esm]).toBe(8);
        pass(picture, 9, 10, log => { radio(log); line(log, 3, 0.6, 0.01); });
        expect(picture.Records).toEqual([file]);
        pass(picture, 11, 11, log => { radio(log); line(log, 3, 0.6, 0.01); });
        expect(picture.Records).toHaveLength(2);
        expect(picture.RecordByKey(2)).toBe(file);
    });

    test('one range vote does not suppress an established direction with an unresolved edge', () =>
    {
        const picture = create();
        const heat = (log: ObservationBuffer) => line(log, 2, 0.01, 0.03,
            { kind: eBearingSensor.Ir });
        pass(picture, 1, 3, heat);
        pass(picture, 4, 4, log => { fix(log, 2, bodies[2]); heat(log); });
        pass(picture, 5, 5, heat);
        const contact = picture.Contacts[0];
        expect(contact.Ranged).toBe(false);
        expect(contact.Holds.get(eObservationChannel.Infrared)!.LastHit).toBe(5);
        expect(contact.Holds.get(eObservationChannel.Search)!.LastHit).toBe(4);
        expect(contact.LastRange).toBe(-Infinity);
    });

    test('losing the position of a resolved neighbour cannot put its selection on another ray', () =>
    {
        const picture = create();
        const bearings = (log: ObservationBuffer) =>
        {
            line(log, 2, 0, 0.01);
            line(log, 3, 0, 0.01);
        };
        pass(picture, 1, 3, log =>
        {
            bearings(log);
            fix(log, 3, bodies[3]);
        });
        const original = numbers(picture);
        expect(original).toHaveLength(2);
        const neighbour = picture.Contacts.find(contact => contact.Source === 3)!;
        expect(neighbour.ForgetPlace()).toBe(true);
        pass(picture, 4, 6, bearings);
        expect(numbers(picture)).toEqual(original);
        expect(picture.Records.every(row => row.pos === null)).toBe(true);
        expect(picture.BearingOwners.size).toBe(0);
    });

    test('two unresolved live bearings keep the same leader across the azimuth seam', () =>
    {
        const picture = create();
        const rays = (angle: number) => (log: ObservationBuffer) =>
        {
            line(log, 2, angle - 0.01, 0.05);
            line(log, 3, angle + 0.01, 0.05);
        };
        pass(picture, 1, 3, rays(Math.PI - 0.04));
        const lead = picture.Records[0];
        for (let t = 4; t <= 16; ++t)
        {
            pass(picture, t, t, rays(Math.PI - 0.04 + (t - 3) * 0.01));
            expect(picture.Records).toHaveLength(1);
            expect(picture.Records[0].reference).toBe(lead.reference);
        }
    });

    test('a widening coast cannot take over a separate bearing on its first returning look', () =>
    {
        const picture = create();
        const ray = (log: ObservationBuffer, id: number, angle: number) =>
        {
            line(log, id, angle, thermalSigma, thermal);
            log.Looks[log.Looks.length - 1].Centre = { Bearing: angle, Motion: point(Math.cos(angle), Math.sin(angle)) };
        };
        // Resolve two distinct pixels. After a minute the quiet cone can widen
        // across the separation without losing the direction during the gap.
        const separation = 0.12;
        pass(picture, 1, 60, log => { ray(log, 2, 0); ray(log, 3, separation); });
        const original = numbers(picture);
        expect(original).toHaveLength(2);
        picture.Release(eObservationChannel.Infrared);
        // Advance the actual coasting contact, including its allowance for unseen motion.
        const forecast = picture.Contacts[0].Estimate;
        let time = 60;
        while (forecast.ErrorBearing <= separation / 2 && forecast.Quality > 0 && time < 3600)
        {
            time++;
            pass(picture, time, time, () => {});
        }
        expect(numbers(picture)).toEqual(original);
        pass(picture, time + 1, time + 1, log => ray(log, 3, separation));
        const [quiet, returning] = picture.Contacts;
        expect(quiet.Estimate.ErrorBearing).toBeGreaterThan(separation / 2);
        expect(quiet.Estimate.ErrorBearing).toBeLessThan(Irst.Cell().Bearing_rad);
        expect(quiet.Quality).toBeGreaterThan(0);
        expect(returning.LastBearing).toBe(time + 1);
        expect(numbers(picture)).toEqual(original);
    });

    test.each([true, false])('a quiet third bearing stays covered across a handover, new heat %s', reacquiring =>
    {
        const picture = create();
        const heat = (log: ObservationBuffer) => line(log, 2, 0, thermalSigma, thermal);
        pass(picture, 1, 3, heat);
        pass(picture, 4, 6, log =>
        {
            heat(log);
            // Give the new leader the stated 0.01 rad precision, including its SNR term.
            const sigma = 0.01;
            line(log, 3, 0, sigma, { snr: (EsmReceiver.Cell().Bearing_rad / sigma) ** 2 });
            log.Looks[1].Centre = { Bearing: 0, Motion: bodies[3] };
            line(log, 4, 0.002, thermalSigma, thermal);
        });
        expect(picture.Records.map(row => row.key)).toEqual([2]);
        picture.Release(eObservationChannel.Infrared);
        pass(picture, 7, 7, log => { if (reacquiring) heat(log); });
        expect(picture.Records.map(row => row.key)).toEqual([3]);
        expect(picture.RecordByKey(4)).toBe(picture.RecordByKey(3));
        expect(picture.Contacts.find(c => c.Source === 4)!.LastBearing).toBe(6);
        pass(picture, 8, 8, () => {});
        expect(picture.Records.map(row => row.key)).toEqual([3]);
        pass(picture, 9, 11, log => line(log, 4, Math.PI / 2, thermalSigma, thermal));
        expect(picture.Records.map(row => row.key)).toEqual([3, 4]);
    });

    test('losing the weak leader does not resolve two quiet neighbours', () =>
    {
        const picture = create();
        const heat = (log: ObservationBuffer) => line(log, 2, 0, thermalSigma, thermal);
        pass(picture, 1, 6, log =>
        {
            heat(log);
            if (log.Time < 4) return;
            line(log, 3, 0, 0.01);
            log.Looks[1].Centre = { Bearing: 0, Motion: bodies[3] };
            line(log, 4, 0.002, thermalSigma, thermal);
        });
        picture.Release(eObservationChannel.Infrared);
        pass(picture, 7, 7, () => {});
        expect(picture.Records.map(row => row.key)).toEqual([3]);
        pass(picture, 8, 8, () => {});
        expect(picture.RecordByKey(4)).toBe(picture.RecordByKey(3));
        pass(picture, 9, 11, log => line(log, 4, Math.PI / 2, thermalSigma, thermal));
        expect(picture.RecordByKey(4)).not.toBe(picture.RecordByKey(3));
    });

    test.each([2, 3])('a change of dominant source keeps separate votes and numbers, first %i', first =>
    {
        const picture = create();
        const other = 5 - first;
        const signal = (source: number) => (log: ObservationBuffer) => common(log, source);
        pass(picture, 1, 3, signal(first));
        const lead = picture.RecordByKey(first)!;
        picture.SetReservations(new Set([lead.number]));
        pass(picture, 4, 5, signal(other));
        expect(picture.Records).toEqual([lead]);
        expect(lead.lastRange).toBe(3);
        pass(picture, 6, 6, signal(other));
        expect(picture.RecordByKey(first)).toBe(lead);
        expect(picture.RecordByKey(other)!.number).not.toBe(lead.number);
        expect(picture.RecordByKey(other)!.updates).toBe(1);
        expect(picture.BearingOwners.size).toBe(0);
    });

    test('one blocked source keeps its own forecast, number and selection through a fork', () =>
    {
        const picture = create();
        pass(picture, 1, 5, separate);
        const before = numbers(picture);
        const hidden = picture.RecordByKey(3)!;
        const control = picture.Clone(createRng(1));
        pass(control, 6, 10, () => {});
        const reads = pass(picture, 6, 10, log => common(log));
        expect(numbers(picture)).toEqual(before);
        expect(picture.BearingOwners.size).toBe(0);
        expect(picture.RecordByKey(3)).toBe(hidden);
        expect(hidden).toEqual(control.RecordByKey(3));
        expect(reads).toEqual([]);
        expect(picture.Records.map(c => c.updates)).toEqual([8, 3]);
        expect(picture.Records.map(c => c.lastRange)).toEqual([10, 5]);
        const branch = picture.Clone(createRng(33));
        for (const book of [picture, branch])
        {
            pass(book, 11, 11, separate);
            expect(numbers(book)).toEqual(before);
            expect(book.Records.map(c => c.updates)).toEqual([9, 4]);
        }
        expect(branch.Records).toEqual(picture.Records);
    });

    test('a covered stranger needs its own confirmation and consumes no slot until then', () =>
    {
        const picture = create();
        pass(picture, 1, 12, log => common(log));
        const lead = picture.RecordByKey(2)!;
        expect(picture.RecordByKey(3)).toBeUndefined();
        expect(picture.Contacts.map(c => c.Source)).toEqual([2]);
        expect(picture.OccupiedSlots).toBe(1);
        pass(picture, 13, 14, separate);
        expect(picture.Records).toEqual([lead]);
        pass(picture, 15, 15, separate);
        expect(picture.RecordByKey(2)).toBe(lead);
        expect(picture.RecordByKey(3)!.updates).toBe(1);
        expect(picture.OccupiedSlots).toBe(2);
    });

    test.each([true, false])('one thermal source and two ranges retain independent records, heat first %s', first =>
    {
        const picture = create();
        const heat = (log: ObservationBuffer) => common(log, 2, true);
        pass(picture, 1, 3, log =>
        {
            if (first) heat(log);
            separate(log);
            if (!first) heat(log);
        });
        const old = numbers(picture);
        expect(old).toHaveLength(2);
        pass(picture, 4, 5, heat);
        expect(numbers(picture)).toEqual(old);
        expect(picture.RecordByKey(2)).toMatchObject({ lastBearing: 5, lastRange: 3 });
        expect(picture.RecordByKey(3)).toMatchObject({ lastBearing: 3, lastRange: 3 });
        expect(picture.Contacts[1].Holds.has(eObservationChannel.Infrared)).toBe(false);
    });

    test('a lone thermal footprint can still start a bearing when depth is unknown', () =>
    {
        const picture = create();
        pass(picture, 1, 3, log =>
        {
            line(log, 2, 0.01, 0.03, { kind: eBearingSensor.Ir });
        });
        expect(picture.Records).toHaveLength(1);
        expect(picture.Records[0]).toMatchObject({ pos: null, lastBearing: 3 });
        expect(picture.RecordByKey(3)).toBeUndefined();
    });

    test.each([true, false])('two independent thermal spots survive one radar cell, heat first %s', first =>
    {
        const picture = create();
        const heat = (log: ObservationBuffer) =>
        {
            // The detector already resolved the two spots. Centroid error can put the
            // reported bearings slightly inside one nominal six-degree cell.
            line(log, 2, -0.05, 0.002, { kind: eBearingSensor.Ir });
            line(log, 3, 0.05, 0.002, { kind: eBearingSensor.Ir });
        };
        pass(picture, 1, 6, log =>
        {
            if (first) heat(log);
            common(log);
            if (!first) heat(log);
        });
        const initial = numbers(picture);
        expect(initial).toHaveLength(2);
        pass(picture, 7, 8, log => common(log));
        expect(numbers(picture)).toEqual(initial);
        expect(picture.RecordByKey(2)!.pos).not.toBeNull();
        expect(picture.RecordByKey(3)).toMatchObject({ pos: null, lastBearing: 6, updates: 0 });
        expect(picture.Contacts[1].Holds.has(eObservationChannel.Search)).toBe(false);
        pass(picture, 9, 12, log => common(log));
        expect(numbers(picture)).toEqual(initial);
        expect(picture.RecordByKey(3)!.lastBearing).toBe(6);
    });

    test.each([true, false])('an interrupted range run admits no second point, direct misses %s', direct =>
    {
        const picture = create();
        pass(picture, 1, 3, log => common(log));
        const lead = picture.RecordByKey(2)!;
        pass(picture, 4, 5, separate);
        const log = frame(6);
        if (direct) picture.Miss(eObservationChannel.Search, 3, 6, 0, 1);
        else log.Miss(eObservationChannel.Search, 3, 0, 0);
        picture.Integrate(log.Looks, 6, OWN, () => undefined);
        pass(picture, 7, 8, separate);
        expect(picture.Records).toEqual([lead]);
        pass(picture, 9, 9, separate);
        expect(picture.RecordByKey(2)).toBe(lead);
        expect(picture.RecordByKey(3)!.lastRange).toBe(9);
    });

    test('a crossing around the observer leaves each source its own order and independent forecast', () =>
    {
        const picture = create();
        pass(picture, 1, 3, separate);
        const before = numbers(picture);
        picture.SetReservations(new Set([before[1][1]]));
        for (let time = 4; time <= 15; time++)
        {
            const log = frame(time);
            common(log);
            const continuation = picture.Integrate(log.Looks, time, OWN, () => undefined, [], before[1][1]);
            expect(continuation).toBe(before[1][1]);
            expect(picture.RecordByKey(4)).toBeUndefined();
            expect(picture.RecordByKey(3)!.lastRange).toBe(3);
            expect(numbers(picture)).toEqual(before);
        }
        pass(picture, 16, 16, separate);
        expect(picture.RecordByKey(3)!.lastRange).toBe(16);
        expect(numbers(picture)).toEqual(before);
    });

    test.each([eRangeSensor.Radar, eRangeSensor.Passive])('a shared IR frame does not restart a %s range run', kind =>
    {
        const picture = create();
        const heat = (log: ObservationBuffer) => common(log, 2, true);
        const period = 60;
        const visit = (time: number) =>
        {
            const log = frame(time, period);
            heat(log);
            for (const id of [2, 3]) fix(log, id, bodies[id], { kind });
            picture.Integrate(log.Looks, time, OWN, () => undefined);
        };
        pass(picture, 1, 3, heat);
        expect(picture.Records).toHaveLength(1);
        const lead = picture.Records[0];
        for (let n = 0; n < 3; n++)
        {
            const time = 4 + n * period;
            visit(time);
            if (n < 2)
            {
                expect(picture.Records).toEqual([lead]);
                expect(lead.pos).toBeNull();
            }
            pass(picture, time + 1, time + period - 1, heat);
        }
        expect(picture.RecordByKey(2)).toBe(lead);
        expect(picture.RecordByKey(3)!.number).not.toBe(lead.number);
        expect(picture.Records.every(r => r.pos && r.updates === 1)).toBe(true);
    });

    test('an outage retains both independent identities and no aliases', () =>
    {
        const picture = create();
        pass(picture, 1, 5, separate);
        const original = numbers(picture);
        pass(picture, 6, 10, log => common(log));
        picture.Suspend(10);
        expect(picture.Records).toEqual([]);
        pass(picture, 20, 20, () => {});
        expect(numbers(picture)).toEqual(original);
        expect(picture.Records.every(row => row.lostAt === 10 && row.pos === null)).toBe(true);
        expect(picture.BearingOwners.size).toBe(0);
    });

    test('the only decoded reply cannot take the number or thermal hold of its neighbour', () =>
    {

        const picture = create();
        pass(picture, 1, 3, log => common(log, 2, true));
        const { reference, number } = picture.Records[0];
        const log = frame(4);
        common(log, 2, true);
        line(log, 3, 0, 0.01, { emitter: eEmitterKind.Transponder });
        picture.Integrate(log.Looks, 4, OWN, id => ({ ...bodies[id], reply: { Time: 4, Pos: bodies[id].pos, Vel: bodies[id].vel } }));
        expect(picture.Records).toHaveLength(2);
        expect(picture.RecordByKey(3)).toMatchObject({ nContacts: 1, pos: bodies[3].pos, sources: [eTrackSource.Esm] });
        expect(picture.RecordByKey(2)).toMatchObject({ reference, number, pos: null });
        expect(picture.Contacts[1].Holds.has(eObservationChannel.Infrared)).toBe(false);
    });

    test.each(['competing sender', 'outside gate', 'pending order', 'ranged echo'])('a report cannot take over a %s', reason =>
    {
        const picture = create();
        pass(picture, 1, 3, log => common(log, 2, reason !== 'ranged echo'));
        const { reference, number } = picture.Records[0];
        if (reason === 'pending order') picture.SetReservations(new Set([number]));
        const log = frame(4);
        line(log, 3, reason === 'outside gate' ? Math.PI / 2 : 0, 0.01, { emitter: eEmitterKind.Transponder });
        if (reason === 'competing sender') line(log, 2, 0, 0.01, { emitter: eEmitterKind.Transponder });
        picture.Integrate(log.Looks, 4, OWN, id => ({ ...bodies[id], reply: { Time: 4, Pos: bodies[id].pos, Vel: bodies[id].vel } }));
        expect(picture.RecordByKey(3)?.pos).toEqual(bodies[3].pos);
        expect(picture.RecordByNumber(number)).toMatchObject({ key: 2, reference });
        expect(picture.BearingOwners.has(reference)).toBe(false);
    });

    test('an expired ESM input cannot decode a new reply in a later pass', () =>
    {
        const picture = create();
        pass(picture, 1, 3, log => common(log, 2, true));
        const before = numbers(picture);
        const log = frame(3);
        line(log, 3, 0, 0.01, { emitter: eEmitterKind.Transponder });
        picture.Integrate(log.Looks, 4, OWN, id => ({ ...bodies[id], reply: { Time: 4, Pos: bodies[id].pos, Vel: bodies[id].vel } }));
        expect(numbers(picture)).toEqual(before);
        expect(picture.Records[0].pos).toBeNull();
    });

    test('a new radio fix belongs to its sender while another source shares the thermal cell', () =>
    {
        const picture = create();
        const log = frame(1);
        common(log, 2, true);
        const report = { Source: 3, Report: { Time: 1, Pos: bodies[3].pos, Vel: bodies[3].vel } };
        picture.Integrate(log.Looks, 1, OWN, id => bodies[id], [report]);
        const row = picture.RecordByKey(3)!;
        expect(row.nContacts).toBe(1);
        expect(row.pos).toEqual(bodies[3].pos);
        pass(picture, 2, 4, next => common(next, 2, true));
        expect(picture.RecordByKey(2)).toMatchObject({ pos: null, lastBearing: 4 });
        expect(picture.RecordByKey(3)?.reference).toBe(row.reference);
        expect(picture.RecordByKey(3)?.lastRange).toBe(1);
    });
});
