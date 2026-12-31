import { describe, expect, test } from 'vitest';
import { createRng } from '../../../src/sim/rng';
import { eTrackMode, eObservationChannel, eTrackStatus } from '../../../src/sim/sensors/enums';
import { createPicture } from './fixture';
import type { ContactPicture } from '../../../src/sim/sensors/contact/ContactPicture';
import { SensorTuning } from '../../../src/sim/sensors/SensorTuning';
import { OWN, fix, frame, point } from '../contacts/sample-looks';

const SOURCE = 2;
/** A mean SNR whose looks all but never detect (Pd ≈ 2 % at the radar's Pfa). */
const FADED_SNR = 1;
const truthOf = (state: ReturnType<typeof point>) => (source: number) => source === SOURCE ? state : undefined;

/** Strong radar looks at one source every `revisit` s from 0 to `until`; after `stopAt` it fades below detection and the looks miss. */
function track(until: number, stopAt = Infinity, revisit = 10, state = point(1_000, 0, 0.1, 0.2)): ContactPicture
{
    const picture = createPicture(7);
    for (let time = 0; time <= until; time += revisit)
    {
        const log = frame(time, revisit);
        const now = point(state.pos.x + state.vel.x * time, state.pos.y + state.vel.y * time, state.vel.x, state.vel.y);
        if (time < stopAt) fix(log, SOURCE, now, { snr: 1_000, errAlong: 1, errCross: 1 });
        else log.Miss(eObservationChannel.Search, SOURCE, FADED_SNR, Math.atan2(now.pos.y, now.pos.x));
        picture.Integrate(log.Looks, time, OWN, truthOf(now));
    }
    return picture;
}

describe('the contact picture', () =>
{
    test('a strong echo confirms, takes number 1 and ends tracked with a converged error', () =>
    {
        const picture = track(600);
        expect(picture.Records).toHaveLength(1);
        const record = picture.Records[0];
        expect(record.number).toBe(1);
        expect(record.status).toBe(eTrackStatus.Confirmed);
        expect(record.mode).toBe(eTrackMode.Tracking);
        expect(record.uncertainty).toBeGreaterThan(0);
        expect(record.uncertainty).toBeLessThan(5);
    });

    test('the published error never jumps more than 2.5x between looks', () =>
    {
        const picture = createPicture(7);
        let last: number | undefined;
        for (let time = 0; time <= 1_200; time += 10)
        {
            const log = frame(time, 10);
            const now = point(1_000 + 0.1 * time, 0.2 * time, 0.1, 0.2);
            fix(log, SOURCE, now, { snr: 30, errAlong: 5, errCross: 20 });
            picture.Integrate(log.Looks, time, OWN, truthOf(now));
            const record = picture.Records[0];
            if (!record?.pos) continue;
            if (last !== undefined && Math.max(last, record.uncertainty) > 5)
                expect(Math.max(record.uncertainty / last, last / record.uncertainty)).toBeLessThan(2.5);
            last = record.uncertainty;
        }
        expect(last).toBeDefined();
    });

    test('two resolved sources read as two contacts with their own numbers', () =>
    {
        const picture = createPicture(5);
        const a = point(1_000, 0);
        const b = point(0, 2_000);
        for (let time = 0; time <= 300; time += 10)
        {
            const log = frame(time, 10);
            fix(log, 2, a);
            fix(log, 3, b);
            picture.Integrate(log.Looks, time, OWN, (source) => source === 2 ? a : source === 3 ? b : undefined);
        }
        expect(picture.Records.map(r => r.number).sort()).toEqual([1, 2]);
        expect(picture.RecordByKey(2)).not.toBe(picture.RecordByKey(3));
    });
});

test('noise at the false-alarm level never spends a number', () =>
{
    const picture = createPicture(11);
    const random = createRng(12);
    for (let time = 0; time <= 600; time += 10)
    {
        const log = frame(time, 10);
        const state = point(1_000, 0);
        // At SNR 0 a look detects with the false-alarm chance; the first one is forced.
        if (time === 0 || random() < SensorTuning.radar.pfa) fix(log, SOURCE, state, { snr: 0 });
        else log.Miss(eObservationChannel.Search, SOURCE, 0, 0);
        picture.Integrate(log.Looks, time, OWN, truthOf(state));
    }
    expect(picture.Records).toHaveLength(0);
});
