import { expect, test } from 'vitest';
import { eBearingSensor, eTrackSource } from '../../../src/sim/sensors/enums';
import { fix, frame, line, OWN, point } from '../contacts/sample-looks';
import { sightingPicture } from './fixture';

test('a wait for a number preserves signal history at the time each observation was made', () =>
{
    const limited = sightingPicture(5, undefined, 1);
    const control = sightingPicture(5, undefined, 2);
    const states = [point(-1000), point(1000)];
    for (let t = 1; t <= 81; t++)
    {
        const log = frame(t);
        if (t <= 80) fix(log, 1, states[0]);
        fix(log, 2, states[1], { amplitude: 1000 + t });
        line(log, 2, 0, 0.001, { kind: eBearingSensor.Ir, intensity: t, snr: 100 });
        for (const picture of [limited, control])
            picture.Integrate(log.Looks, t, OWN, id => states[id - 1]);
        if (t === 80)
        {
            expect(limited.OccupiedSlots).toBe(1);
            expect(limited.Records.map(r => r.key)).toEqual([1]);
            limited.Retain(() => false);
        }
    }
    const delayed = limited.RecordByKey(2)!;
    const live = control.RecordByKey(2)!;
    expect(delayed.number).toBe(2);
    expect(delayed.sourceSeen).toEqual({ [eTrackSource.Radar]: 81, [eTrackSource.Infrared]: 81 });
    expect(delayed.rcsLooks).toBe(81);
    expect(delayed.searchSignal).toEqual(live.searchSignal);
    expect(delayed.irReceived).toBeCloseTo(live.irReceived!, 10);
    expect(delayed.irRadiant).toBeCloseTo(live.irRadiant!, 10);
});

test('a shared row cannot inherit earlier readings from a member that was waiting for a number', () =>
{
    const picture = sightingPicture(7, undefined, 1);
    const states = [point(-1000), point(1000), point(1000.01)];
    for (let t = 1; t <= 11; t++)
    {
        const log = frame(t);
        if (t <= 10) fix(log, 1, states[0]);
        fix(log, 2, states[1]);
        if (t === 11) fix(log, 3, states[2]);
        picture.Integrate(log.Looks, t, OWN, id => states[id - 1]);
        if (t === 10) picture.Retain(() => false);
    }
    const [shared] = picture.Records;
    expect(shared.nContacts).toBe(2);
    expect(shared.createdAt).toBe(11);
    expect(shared.rcsLooks).toBe(1);
});

test('a group waiting across passes gets its own full history and one reference on admission', () =>
{
    const picture = sightingPicture(7, undefined, 1);
    const states = [point(-1000), point(1000), point(1000.01)];
    let admitted: number | undefined;
    for (let time = 1; time <= 6; time++)
    {
        const log = frame(time);
        if (time <= 4) fix(log, 1, states[0]);
        fix(log, 2, states[1]);
        if (time >= 2) fix(log, 3, states[2]);
        picture.Integrate(log.Looks, time, OWN, id => states[id - 1]);
        expect(picture.OccupiedSlots).toBe(1);
        if (time <= 4)
        {
            expect(picture.Records.map(r => r.key)).toEqual([1]);
            if (time === 4) picture.Retain(() => false);
            continue;
        }
        const [group] = picture.Records;
        admitted ??= group.reference;
        expect(group.reference).toBe(admitted);
        expect(group).toMatchObject({ number: 2, createdAt: 2, nContacts: 2, rcsLooks: time - 1 });
        expect(group.reference).toBeGreaterThan(0);
        expect(picture.Contacts.every(c => c.Reference !== group.reference)).toBe(true);
        expect(picture.RecordByKey(3)).toBe(group);
    }
});

test('an unseen group at capacity cannot change the next independent contact’s identity draw', () =>
{
    function newcomer(joined: boolean)
    {
        const picture = sightingPicture(19, undefined, 1);
        const states = [point(-1000), point(1000), joined ? point(1000.1) : point(0, 1000), point(0, -1000)];
        for (let t = 1; t <= 3; t++)
        {
            const log = frame(t);
            if (t < 3) fix(log, 1, states[0]);
            if (t === 2)
            {
                fix(log, 2, states[1]);
                fix(log, 3, states[2]);
            }
            if (t === 3) fix(log, 4, states[3]);
            picture.Integrate(log.Looks, t, OWN, id => states[id - 1]);
            if (t === 2)
            {
                expect(picture.Records.map(r => r.key)).toEqual([1]);
                picture.Retain(() => false);
            }
        }
        const newcomer = picture.Contacts.find(c => c.Source === 4)!;
        return newcomer.Reference;
    }
    expect(newcomer(true)).toBe(newcomer(false));
});
