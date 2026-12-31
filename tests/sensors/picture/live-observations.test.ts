import { expect, test } from 'vitest';
import { eObservationChannel, eTrackSource } from '../../../src/sim/sensors/enums';
import { ObservationBuffer } from '../../../src/sim/sensors/ObservationBuffer';
import { RadarControls } from '../../../src/sim/sensors/units/RadarControls';
import { FireControlBeam } from '../../../src/sim/sensors/radar/FireControlBeam';
import { SearchSweep } from '../../../src/sim/sensors/radar/SearchSweep';
import type { IRadarPlot } from '../../../src/sim/sensors/radar/RadarEcho';
import { fix, frame, OWN, point } from '../contacts/sample-looks';
import { createPicture } from './fixture';

test('resolving a pending search image uses the search configuration after a fire-control observation', () =>
{
    const radar = RadarControls.Create();
    const log = new ObservationBuffer(10);
    const state = point(3000);
    const search = SearchSweep.Cell(radar);
    const dwell = FireControlBeam.Cell(radar);
    log.Configure(eObservationChannel.Search, search);
    fix(log, 2, state);
    const original = log.Looks[0].Plot as IRadarPlot;
    log.Configure(eObservationChannel.FireControl, dwell);
    fix(log, 3, state, { lock: true });
    fix(log, 4, state);
    log.Image(0, { ...original, ghost: 'fold:2' });
    expect(log.Looks[0]).toMatchObject({ Channel: eObservationChannel.Search, Cell: search });
    expect(log.Looks[1]).toMatchObject({ Channel: eObservationChannel.FireControl, Cell: dwell });
    expect(log.Looks[2]).toMatchObject({ Channel: eObservationChannel.Search, Cell: search });
});

test.each([false, true])('a short FC revisit cannot expire a longer search observation, live misses %s', live =>
{
    const picture = createPicture(11);
    const state = point(2600);
    const dwell = FireControlBeam.Cell(RadarControls.Create());
    for (const time of [-120, -60, 0])
    {
        const search = frame(time, 60);
        fix(search, 2, state);
        picture.Integrate(search.Looks, time, OWN, () => state);
    }
    const reference = picture.RecordByKey(2)!.reference;
    for (const time of [10, 20, 30, 40, 50])
    {
        const log = new ObservationBuffer(time, live ? picture.Miss : undefined);
        log.Configure(eObservationChannel.FireControl, dwell);
        if (time === 10) fix(log, 2, state, { lock: true, snr: 1e6 });
        else log.Miss(eObservationChannel.FireControl, 2, 0, 0);
        picture.Integrate(log.Looks, time, OWN, () => state);
    }
    // No new search was due. The last successful range came from FC.
    picture.Integrate([], 59, OWN, () => undefined);
    expect(picture.RecordByKey(2)).toMatchObject({ reference, lastRange: 10, sources: [eTrackSource.Radar] });
    expect(picture.RecordByKey(2)?.pos).toBeTruthy();
    expect(picture.RecordByKey(2)?.rangeHeld).toBe(true);
    // Silence beyond the schedules of both receivers ends the hold.
    picture.Integrate([], 181, OWN, () => undefined);
    expect(picture.RecordByKey(2)?.rangeHeld).toBe(false);
});

test('only detections set the capture order of new contacts, even in a full log', () =>
{
    for (const live of [false, true])
    {
        const picture = createPicture(17);
        const states = [point(1_000), point(0, 1_000)];
        for (const time of [0, 10, 20])
        {
            const log = new ObservationBuffer(time, live ? picture.Miss : undefined);
            log.Configure(eObservationChannel.Search, { Revisit_s: 10, Range_km: 2, Bearing_rad: 0.01, Radial_kms: 0.1 });
            if (time === 0) log.Miss(eObservationChannel.Search, 2, 2, 0);
            fix(log, 3, states[1]);
            fix(log, 2, states[0]);
            picture.Integrate(log.Looks, time, OWN, id => states[id - 2]);
        }
        expect(picture.Contacts.map(c => c.Source)).toEqual([3, 2]);
        expect(picture.RecordByKey(3)?.number).toBeLessThan(picture.RecordByKey(2)!.number);
    }
});

test('a full picture leaves the extra contact without a number', () =>
{
    const picture = createPicture(17, 1);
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
