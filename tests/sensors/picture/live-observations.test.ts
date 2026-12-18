import { expect, test } from 'vitest';
import { eExistenceModel, eObservationChannel, eTrackSource } from '../../../src/sim/sensors/enums';
import { LookLog } from '../../../src/sim/sensors/Look';
import { esmCell } from '../../../src/sim/sensors/passive';
import { createRadar, lockCell, searchCell, type RadarPlot } from '../../../src/sim/sensors/radar';
import { createRng } from '../../../src/sim/rng';
import { SightingPicture } from '../../../src/sim/sensors/picture/SightingPicture';
import { fix, frame, line, OWN, point } from '../contacts/sample-looks';
import { sightingPicture } from './fixture';

test('resolving a pending search image uses the search configuration after a fire-control observation', () =>
{
    const radar = createRadar();
    const log = new LookLog(10);
    const state = point(3000);
    const search = searchCell(radar);
    const dwell = lockCell(radar);
    log.Configure(eObservationChannel.Search, search, () => 0.25);
    fix(log, 2, state);
    const original = log.Looks[0].Plot as RadarPlot;
    log.Configure(eObservationChannel.FireControl, dwell);
    fix(log, 3, state, { lock: true });
    fix(log, 4, state);
    log.Image(0, { ...original, ghost: 'fold:2' });
    expect(log.Looks[0]).toMatchObject({ Channel: eObservationChannel.Search, Cell: search, Density: 0.25 });
    expect(log.Looks[1]).toMatchObject({ Channel: eObservationChannel.FireControl, Cell: dwell, Density: 0 });
    expect(log.Looks[2]).toMatchObject({ Channel: eObservationChannel.Search, Cell: search, Density: 0.25 });
});

test.each([false, true])('a short FC revisit cannot expire a longer search observation, live misses %s', live =>
{
    const picture = sightingPicture(11);
    const state = point(2600);
    const dwell = lockCell(createRadar());
    const search = frame(0, 60);
    fix(search, 2, state);
    picture.Integrate(search.Looks, 0, OWN, () => state);
    const reference = picture.RecordByKey(2)!.reference;
    for (const time of [10, 20, 30, 40, 50])
    {
        const log = new LookLog(time, live ? picture.Miss : undefined);
        log.Configure(eObservationChannel.FireControl, dwell);
        if (time === 10) fix(log, 2, state, { lock: true, snr: 1e6 });
        else log.Miss(eObservationChannel.FireControl, 2, 0, 0);
        picture.Integrate(log.Looks, time, OWN, () => state);
    }
    // No new search was due. The last successful range came from FC.
    picture.Integrate([], 59, OWN, () => undefined);
    expect(picture.RecordByKey(2)).toMatchObject({ reference, lastRange: 10, sources: [eTrackSource.Radar] });
    expect(picture.RecordByKey(2)?.pos).toBeTruthy();
    // Silence beyond both receivers' schedules cannot preserve an immature fix.
    picture.Integrate([], 121, OWN, () => undefined);
    expect(picture.RecordByKey(2)).toBeUndefined();
});

test.each([eExistenceModel.Sequential, eExistenceModel.Hazard, eExistenceModel.Evidence])(
    'live %s channels see the same decisions as a full replay without journalling misses', model =>
    {
        const live = sightingPicture(42, model);
        const replay = sightingPicture(42, model);
        const state = point(1_000);
        for (let time = 0; time <= 30; time++)
        {
            for (const picture of [live, replay])
            {
                const log = new LookLog(time, picture === live ? picture.Miss : undefined);
                log.Configure(eObservationChannel.Esm, esmCell());
                for (let id = 3; id < 80; id++) log.Miss(eObservationChannel.Esm, id, 1, 0);
                if (time !== 4)
                {
                    log.Miss(eObservationChannel.Esm, 2, 0.2, 0);
                    if (time < 3 || time >= 28) line(log, 2, 0, 0.01, { snr: 10 });
                    log.Miss(eObservationChannel.Esm, 2, 1, 0);
                    log.Miss(eObservationChannel.Esm, 2, 0.1, 0);
                }
                picture.Integrate(log.Looks, time, OWN, () => state);
                if (picture === live) expect(log.Looks.every(look => look.Detected)).toBe(true);
                expect(picture.Contacts).toHaveLength(1);
            }
            const observed = live.Contacts[0].Channels.get(eObservationChannel.Esm)!;
            const saved = replay.Contacts[0].Channels.get(eObservationChannel.Esm)!;
            expect(observed.LastLook).toBe(saved.LastLook);
            expect(observed.LastHit).toBe(saved.LastHit);
            expect(observed.Existence.Score).toBe(saved.Existence.Score);
            expect(observed.Existence.Status).toBe(saved.Existence.Status);
            expect(live.Records).toEqual(replay.Records);
        }
    });

test.each([true, false])('the strongest echo decides existence while the finest resolves the pair, strong first %s', strongFirst =>
{
    const picture = sightingPicture(11);
    const states = [point(1_000), point(1_000.5)];
    const log = frame(1);
    for (const strong of [strongFirst, !strongFirst])
    {
        log.Configure(eObservationChannel.Search, {
            Revisit_s: strong ? 8 : 1, Range_km: strong ? 2 : 0.1, Bearing_rad: 0.01, Radial_kms: 0.1,
        });
        states.forEach((state, index) => fix(log, index + 2, state, { snr: strong ? 1_000 : 1 }));
    }
    picture.Integrate(log.Looks, log.Time, OWN, id => states[id - 2]);
    expect(picture.Records.map(row => row.nContacts)).toEqual([1, 1]);
    for (const contact of picture.Contacts)
    {
        expect(contact.Channels.get(eObservationChannel.Search)?.Revisit).toBe(8);
        expect(picture.RecordByKey(contact.Source)?.updates).toBe(2);
    }
});

test('only detections set the capture order of new contacts, even in a full log', () =>
{
    for (const live of [false, true])
    {
        const picture = sightingPicture(17);
        const states = [point(1_000), point(0, 1_000)];
        const log = new LookLog(0, live ? picture.Miss : undefined);
        log.Configure(eObservationChannel.Search, { Revisit_s: 10, Range_km: 2, Bearing_rad: 0.01, Radial_kms: 0.1 });
        log.Miss(eObservationChannel.Search, 2, 2, 0);
        fix(log, 3, states[1]);
        fix(log, 2, states[0]);
        picture.Integrate(log.Looks, 0, OWN, id => states[id - 2]);
        expect(picture.Contacts.map(c => c.Source)).toEqual([3, 2]);
        expect(picture.RecordByKey(3)?.number).toBeLessThan(picture.RecordByKey(2)!.number);
    }
});

test('a standalone picture accepts the original numeric capacity and supplies a threshold stream', () =>
{
    const picture = new SightingPicture(createRng(17), eExistenceModel.Evidence, 1);
    const states = [point(1_000), point(0, 1_000)];
    for (let time = 0; time < 6; time++)
    {
        const log = frame(time);
        fix(log, 2, states[0]);
        fix(log, 3, states[1]);
        picture.Integrate(log.Looks, time, OWN, id => states[id - 2]);
    }
    expect(picture.Records).toHaveLength(1);
});
