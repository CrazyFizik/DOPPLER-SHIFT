import { CmsTuning } from '../../../src/sim/sensors/units/CmsTuning';
import { describe, expect, test } from 'vitest';
import { createRng } from '../../../src/sim/rng';
import { ContactPicture } from '../../../src/sim/sensors/contact/ContactPicture';
import { EmitterActivity } from '../../../src/sim/sensors/picture/EmitterActivity';
import { LaunchChannel } from '../../../src/sim/weapons/control/LaunchChannel';
import type { IRadarPlot } from '../../../src/sim/sensors/radar/RadarEcho';
import { eEmitterKind, eMeasurement, eObservationChannel, eRangeSensor, eTrackMode } from '../../../src/sim/sensors/enums';
import { OWN, fix, frame, line, point } from '../contacts/sample-looks';

function trial()
{
    const picture = new ContactPicture(createRng(25), 16);
    const body = point(5200, 0, -0.2, 0);
    const visit = (time: number, hit: string, live = false): void =>
    {
        const buffer = frame(time);
        if (hit === '1') fix(buffer, 2, body, { radial: -0.2 });
        if (hit === '0')
        {
            if (live) picture.Miss(eObservationChannel.Search, 2, time, 0, 1);
            else buffer.Miss(eObservationChannel.Search, 2, 0, 0);
        }
        picture.Integrate(buffer.Looks, time, OWN, () => body);
    };
    const run = (sequence: string, hz = 1, live = false): void =>
    {
        for (let k = 1; k <= sequence.length * hz; k++)
            visit(k / hz, k % hz === 0 ? sequence[k / hz - 1] : '-', live);
    };
    const history = () => picture.Contacts[0]?.Holds.get(eObservationChannel.Search);
    return { picture, run, visit, history };
}

function radioGap()
{
    const { picture, run } = trial();
    run('1111111111');
    picture.Release(eObservationChannel.Search);
    for (let t = 11; t <= 21; t++)
    {
        const log = frame(t);
        if (t < 20) line(log, 2, 0, 0.01);
        else log.Miss(eObservationChannel.Esm, 2, 0, 0);
        picture.Integrate(log.Looks, t, OWN, () => undefined);
    }
    const row = picture.Records[0], estimate = picture.Contacts[0].Estimate;
    const variance = estimate.PositionVariance;
    const loss = frame(22);
    loss.Miss(eObservationChannel.Esm, 2, 0, 0);
    picture.Integrate(loss.Looks, 22, OWN, () => undefined);
    return { picture, row, estimate, variance };
}

describe('private confirmation and independent receiver epochs', () =>
{
    test.each(['11011', '110111', '1110', '111000'])('%s votes once per opportunity at either clock', sequence =>
    {
        const cases = [trial(), trial(), trial()];
        cases[0].run(sequence);
        cases[1].run(sequence, 60);
        cases[2].run(sequence, 1, true);
        for (const { picture, history } of cases)
        {
            expect(picture.Records.length).toBe(sequence === '11011' ? 0 : 1);
            expect(history()?.Held).toBe(sequence === '110111' || sequence === '1110');
            if (sequence.startsWith('111')) expect(picture.Records[0].lastRange).toBe(3);
        }
        expect(cases[2].picture.Records).toEqual(cases[0].picture.Records);
    });

    test('the third miss ends the range hold, and the mode follows when the forecast has twice the variance', () =>
    {
        const { picture, run } = trial();
        // Three hits confirm at the cell ceiling; two more learn velocity before the three-miss coast test.
        run('1111100');
        const row = picture.Records[0];
        expect(row.rangeHeld).toBe(true);
        expect([eTrackMode.Tracking, eTrackMode.Acquiring]).toContain(row.mode);
        const held = row.uncertainty;
        expect(LaunchChannel.Confirmed(row)).toBe(true);
        const log = frame(8);
        log.Miss(eObservationChannel.Search, 2, 20, 0);
        picture.Integrate(log.Looks, 8, OWN, () => undefined);
        expect(row.rangeHeld).toBe(false);
        expect(LaunchChannel.Confirmed(row)).toBe(false);
        expect(row.lastRange).toBe(5);
        const { mode } = row;
        expect([eTrackMode.Tracking, eTrackMode.Acquiring]).toContain(mode);
        for (let t = 9; row.mode === mode; t++) picture.Integrate([], t, OWN, () => undefined);
        expect(row.uncertainty ** 2).toBeGreaterThan(2 * held ** 2 * (1 - 1e-9) - 1e-9);
        expect(row.mode).toBe(mode === eTrackMode.Tracking ? eTrackMode.DeadReckoning : eTrackMode.Datum);
    });

    test('a contact that a radar detects is never called a datum, however rare its echoes', () =>
    {
        const { picture, run, visit } = trial();
        run('111');
        // One look in four finds it. The error falls with every hit, and the mode has to say so.
        for (let t = 4; t <= 120; t++)
        {
            visit(t, t % 4 === 0 ? '1' : '0');
            if (t % 4 === 0) expect([eTrackMode.Tracking, eTrackMode.Acquiring]).toContain(picture.Records[0].mode);
        }
    });

    test('a different revisit on a miss cannot revalue a previous sweep', () =>
    {
        const { picture } = trial();
        const body = point(4500);
        const period = 16;
        for (let time = 1; time <= 49; time += period)
        {
            const log = frame(time, period);
            fix(log, 2, body, { errCross: 50, snr: 8 });
            picture.Integrate(log.Looks, time, OWN, () => body);
        }
        const result = (revisit: number) =>
        {
            const replay = picture.Clone(createRng(25));
            const miss = frame(50, revisit);
            miss.Miss(eObservationChannel.Search, 2, 0, 0);
            replay.Integrate(miss.Looks, 50, OWN, () => undefined);
            replay.Integrate([], 65, OWN, () => undefined);
            const { uncertainty, velocityVariance, quality } = replay.Records[0];
            return { uncertainty, velocityVariance, quality };
        };
        expect(result(1)).toEqual(result(period));
    });

    test('continuous ESM support keeps a deliberate signal available between identification samples', () =>
    {
        const { picture } = trial();
        for (let time = 1; time <= 240; time++)
        {
            const log = frame(time);
            line(log, 2, 0, 0.01, { emitter: eEmitterKind.Jammer, chance: 0.25 });
            picture.Integrate(log.Looks, time, OWN, () => undefined);
            if (time > 120) expect(EmitterActivity.Emitters(picture.Records[0], time)).toContain(eEmitterKind.Jammer);
        }
        picture.Integrate([], 245, OWN, () => undefined);
        expect(EmitterActivity.Emitters(picture.Records[0], 245)).toEqual([]);
    });

    test('a radar switched off changes the mode at once', () =>
    {
        const { picture, run } = trial();
        run('1111');
        picture.Release(eObservationChannel.Search);
        picture.Integrate([], 5, OWN, () => undefined);
        expect([eTrackMode.DeadReckoning, eTrackMode.Datum]).toContain(picture.Records[0].mode);
    });

    test('a brief radio gap has no effect on support and cannot prolong it after shutdown', () =>
    {
        const { picture, row } = radioGap();
        expect(row.mode).toBe(eTrackMode.Passive);
        expect(row.rangeHeld).toBe(false);
        expect(row.lastRange).toBe(10);
        expect(row.lastBearing).toBe(19);
        expect(picture.Contacts[0].Holds.get(eObservationChannel.Esm)!.Held).toBe(false);
        picture.Release(eObservationChannel.Esm);
        picture.Integrate([], 23, OWN, () => undefined);
        expect(row.mode).toBe(row.motionKnown ? eTrackMode.DeadReckoning : eTrackMode.Datum);
    });

    test('a silent passive label ends once prediction adds the variance of the held position', () =>
    {
        const { picture, row, estimate, variance } = radioGap();
        expect(row.mode).toBe(eTrackMode.Passive);
        for (let t = 23; t < 600 && row.mode === eTrackMode.Passive; t++)
        {
            expect(estimate.PositionVariance - variance).toBeLessThan(variance);
            picture.Integrate([], t, OWN, () => undefined);
        }
        expect(estimate.PositionVariance - variance).toBeGreaterThanOrEqual(variance);
        expect(row.mode).toBe(row.motionKnown ? eTrackMode.DeadReckoning : eTrackMode.Datum);
        expect(row.lastBearing).toBe(19);
    });

    test('a repeated exposure in one batch adds neither echo strength nor a second visit', () =>
    {
        const { picture, history } = trial();
        for (let t = 1; t <= 3; ++t)
        {
            const log = frame(t);
            fix(log, 2, point(5200));
            fix(log, 2, point(5200), { kind: eRangeSensor.Passive });
            const packet = structuredClone(log.Looks);
            picture.Integrate([...packet.reverse(), ...log.Looks], t, OWN, () => { throw new Error('unexpected source lookup'); });
            expect(history()?.Held).toBe(t === 3);
            // Hits 1..2 stay in TEN without mutating identity; hit 3 admits both Search and Passive once each.
            expect(picture.Contacts[0].Publisher.Record.rcsLooks).toBe(t < 3 ? undefined : 2);
        }
        expect(picture.Records[0].updates).toBe(2);
    });

    test('a repeated or reordered delivery cannot confirm or refresh', () =>
    {
        const { visit, picture } = trial();
        visit(1, '1');
        visit(2, '1');
        visit(2, '1');
        visit(1, '1');
        expect(picture.Records).toHaveLength(0);
        visit(3, '1');
        const hash = JSON.stringify(picture.Records);
        visit(3, '1');
        expect(JSON.stringify(picture.Records)).toBe(hash);
    });

    test('simultaneous receivers keep separate votes even on separate deliveries', () =>
    {
        const { picture, run, history } = trial();
        run('11');
        const buffer = frame(2);
        const body = point(5200, 0, -0.2);
        fix(buffer, 2, body, { kind: eRangeSensor.Passive });
        for (let i = 0; i < 2; i++) picture.Integrate(buffer.Looks, 2, OWN, () => body);
        expect(history()?.Held).toBe(false);
        expect(picture.Contacts[0].Holds.get(eObservationChannel.Passive)?.Held).toBe(false);
        expect(picture.Records).toHaveLength(0);
    });

    test('a ranging epoch increases quality once even when its two receivers deliver separately', () =>
    {
        const quality = (split: boolean) =>
        {
            const { picture } = trial();
            const body = point(6000);
            for (let t = 1; t <= 8; t++)
            {
                const log = frame(t);
                // Equal position-only observations isolate the visit count from the Doppler update.
                fix(log, 2, body, { errCross: 50, radial: undefined, errRadial: undefined });
                fix(log, 2, body, { kind: eRangeSensor.Passive, errCross: 50 });
                const batches = split ? log.Looks.map(look => [look]) : [log.Looks];
                for (const batch of batches) picture.Integrate(batch, t, OWN, () => body);
            }
            return picture.Records[0].quality;
        };
        expect(quality(false)).toBeGreaterThan(CmsTuning.Tracking);
        expect(quality(true)).toEqual(quality(false));
    });

    test('one oblique Doppler measurement leaves the perpendicular speed unobserved', () =>
    {
        const { picture } = trial();
        const body = point(1000, 1000);
        const error = 0.6, chance = 0.96;
        // Three looks open the contact on t = 3 (looks 1..2 stay in TEN without seeding velocity).
        for (let t = 1; t <= CmsTuning.Run; t++)
        {
            const log = frame(t);
            fix(log, 2, body, { kind: eRangeSensor.Passive, chance,
                velocityProjection: { axis: { x: 0, y: 1 }, value: 0, error } });
            picture.Integrate(log.Looks, t, OWN, () => body);
        }
        const first = picture.Contacts[0].Holds.get(eObservationChannel.Passive)!.Precision!;
        const alongPrior = 2 * first.Range / chance;
        const acrossPrior = 2 * first.Bearing * (body.pos.x ** 2 + body.pos.y ** 2) / chance;
        // One projection at 45° conditions the two different speed variances together.
        const total = error ** 2 / chance + (alongPrior + acrossPrior) / 2;
        const learned = (alongPrior ** 2 + acrossPrior ** 2) / (2 * total);
        expect(picture.Contacts[0].Estimate.SpeedVariance).toBeCloseTo((alongPrior + acrossPrior - learned) / 2, 10);
    });

    test.each([false, true])('two illuminators give one PCL vote and one geometry for motion and defence, reverse=%s', reverse =>
    {
        const { picture } = trial();
        const body = point(650);
        const precise = { kind: eRangeSensor.Passive, look: 1, snr: 544, errAlong: 56, errCross: 6 };
        const strong = { kind: eRangeSensor.Passive, look: 2, snr: 566, errAlong: 99, errCross: 6 };
        const readings = [precise, strong];
        if (reverse) readings.reverse();
        for (let t = 1; t <= 3; t++)
        {
            const buffer = frame(t);
            for (const plot of readings) fix(buffer, 2, plot === precise ? body : point(730), plot);
            picture.Integrate(buffer.Looks, t, OWN, () => body);
            expect(picture.Contacts[0].Holds.get(eObservationChannel.Passive)?.Held).toBe(t === 3);
            expect(picture.Records.length).toBe(t < 3 ? 0 : 1);
        }
        const row = picture.Records[0];
        expect(row.updates).toBe(1);
        expect(picture.Contacts[0].Estimate.Distance).toBeCloseTo(body.pos.x);
        expect(row.rcsLooks).toBe(2);
        const sample = picture.Contacts[0].Publisher.Range;
        expect(sample?.sigma).toBe(precise.errAlong);
        expect(sample?.fix?.pos).toEqual(row.pos);
        expect(sample?.doppler).toBe(false);
    });

    test.each([false, true])('defence keeps the measured radial and range precision together, reverse=%s', reverse =>
    {
        const { picture } = trial();
        const body = point(650);
        const readings: Partial<IRadarPlot>[] = [
            { kind: eRangeSensor.Passive, snr: 900, errAlong: 0.5 },
            { kind: eRangeSensor.Radar, radial: -0.11, errAlong: 5 },
            { kind: eRangeSensor.Radar, radial: -0.1, errAlong: 1, lock: true },
        ];
        if (reverse) readings.reverse();
        const buffer = frame(1);
        for (const plot of readings) fix(buffer, 2, body, plot);
        picture.Integrate(buffer.Looks, 1, OWN, () => body);
        const sample = picture.Contacts[0].Publisher.Range;
        expect(sample?.sigma).toBe(1);
        expect(sample?.doppler).toBe(true);
        expect(sample?.fix?.radial).toBe(-0.1);
    });

    test('timeout precedes the first vote after a gap even without intermediate passes', () =>
    {
        const { visit, picture, history } = trial();
        visit(1, '1');
        visit(2, '1');
        visit(6, '1');
        expect(history()?.Held).toBe(false);
        expect(picture.Records).toHaveLength(0);
        visit(7, '1');
        visit(8, '1');
        expect(picture.Records).toHaveLength(1);
    });
    test('a reused buffer cannot mutate the previous frame or invent radial velocity', () =>
    {
        const buffer = frame(1);
        fix(buffer, 2, point(2500));
        const saved = buffer.Looks;
        expect(saved[0].Support).toBe(eMeasurement.Bearing | eMeasurement.Range | eMeasurement.Radial);
        buffer.Begin(2);
        fix(buffer, 2, point(2500), {
            kind: eRangeSensor.Passive, velocityProjection: { axis: { x: 0, y: 1 }, value: 1, error: 0.1 },
        });
        buffer.Miss(eObservationChannel.Search, 2, 0, 0);
        expect(buffer.Looks[0].Support).toBe(eMeasurement.Bearing | eMeasurement.Range | eMeasurement.Projection);
        expect(buffer.Looks[1].Support).toBe(eMeasurement.None);
        expect(saved).toHaveLength(1);
        expect(saved[0].Time).toBe(1);
    });

    test('a blocked path is silent, a checked zero signal is a miss, a duplicate report has no vote', () =>
    {
        const { picture, run, history, visit } = trial();
        run('111');
        const body = point(5200, 0, -0.2);
        visit(4, '-');
        expect(history()?.LastVisit).toBe(3);
        const gap = frame(5);
        gap.Miss(eObservationChannel.Search, 2, 0, 0);
        picture.Integrate([...gap.Looks, ...gap.Looks], 5, OWN, () => body);
        expect(history()?.Held).toBe(true);
        expect(history()?.LastHit).toBe(3);
        expect(history()?.LastVisit).toBe(5);
        expect(picture.Records[0].lastRange).toBe(3);
    });
});

describe('spatial quality and the dated report', () =>
{
    const position = { Time: 1, Pos: { x: 1_000, y: 0 }, Vel: { x: 0, y: 0 } };

    test.each([false, true])('a consumed report cannot undo depth withdrawal, radio delivery %s', radio =>
    {
        const { picture } = trial();
        const deliver = (book: ContactPicture, time: number, stamp: number) =>
        {
            const log = frame(time);
            const reply = { ...position, Time: stamp };
            line(log, 2, 0, 0.01, { emitter: radio ? eEmitterKind.Transponder : eEmitterKind.Radar });
            book.Integrate(log.Looks, time, OWN, () => ({ ...point(1_000), reply }),
                radio ? [] : [{ Source: 2, Report: reply }]);
        };
        picture.Integrate([], 1, OWN, () => undefined, [{ Source: 2, Report: position }]);
        for (let i = 2; i <= 4; i++) deliver(picture, i, 1);
        const contact = picture.Contacts[0];
        expect(contact.ForgetPlace()).toBe(true);
        for (const book of [picture, picture.Clone(createRng(9))])
        {
            for (const [t, sent] of [[4, 1], [5, 0], [6, 1]])
            {
                deliver(book, t, sent);
                const r = book.Records[0];
                expect(r.reference).toBe(contact.Reference);
                expect(r.mode).toBe(eTrackMode.Bearing);
                expect(r.pos).toBeNull();
                expect(r.rangeHeld).toBe(false);
                expect(r.navigationAt).toBeUndefined();
                expect(r.lastRange).toBe(-Infinity);
                expect(r.lastBearing).toBe(t);
                expect(r.quality).toBeGreaterThan(0);
            }
            deliver(book, 7, 7);
            expect(book.Records[0]).toMatchObject({ reference: contact.Reference, pos: position.Pos, navigationAt: 7, lastRange: 7 });
        }
    });

    test('a dated position replaces the place and its error, whatever set looked before', () =>
    {
        const sample = (scan: number): number[] =>
        {
            const { picture } = trial();
            const log = frame(0, scan);
            fix(log, 2, point(1_000));
            picture.Integrate(log.Looks, 0, OWN, () => undefined);
            picture.Integrate([], 2, OWN, () => undefined, [{ Source: 2, Report: position }]);
            const estimate = picture.Contacts[0].Estimate;
            const arrival = estimate.PositionVariance;
            picture.Integrate([], 4, OWN, () => undefined);
            return [arrival, estimate.PositionVariance];
        };
        const sigma = CmsTuning.Acceleration_kms2 / 2;
        for (const scan of [16, 80])
        {
            const [arrival, later] = sample(scan);
            // Two independent axes with consider acceleration sigma give 2 * (0.5 * sigma * dt^2)^2 = 0.5 * sigma^2 * dt^4.
            expect(arrival).toBeCloseTo(0.5 * sigma ** 2 * 1 ** 4, 12);
            expect(later).toBeCloseTo(0.5 * sigma ** 2 * 3 ** 4, 12);
        }
    });

    test('the last usable position still has a score, and it is zero once the contact is lost', () =>
    {
        const { picture } = trial();
        picture.Integrate([], 1, OWN, () => undefined, [{ Source: 2, Report: position }]);
        const sigma = CmsTuning.Acceleration_kms2 / 2;
        // Both axes accumulate 0.5 * sigma * t^2. The point expires when RMS error sigma * t^2 / sqrt(2) spans the reported distance.
        const end = 1 + Math.sqrt(Math.SQRT2 * position.Pos.x / sigma);
        picture.Integrate([], end - 0.01, OWN, () => undefined);
        expect(picture.Records[0].mode).toBe(eTrackMode.DeadReckoning);
        expect(picture.Records[0].quality).toBeGreaterThan(0);
        expect(picture.Records[0].quality).toBeLessThan(0.001);
        picture.Integrate([], end + 0.01, OWN, () => undefined);
        expect(picture.Records[0]).toMatchObject({ mode: eTrackMode.Lost, quality: 0, rangeHeld: false });
    });

    test('intercepts as wide as the search cell establish a signal before they can support a direction', () =>
    {
        const width = Math.PI / 2;
        const picture = new ContactPicture(createRng(25), 16);
        const cell = width / (1.6 * Math.SQRT2);
        const snr = 0.7;
        let supported = 0;
        for (let time = 1; time <= 40; time++)
        {
            const log = frame(time);
            log.Configure(eObservationChannel.Esm, { Revisit_s: 1, Range_km: Infinity, Bearing_rad: cell, BearingLimit_rad: width / Math.sqrt(12), Radial_kms: Infinity });
            line(log, 2, 0, cell / Math.sqrt(snr), { snr });
            picture.Integrate(log.Looks, time, OWN, () => undefined);
            const contact = picture.Contacts[0];
            expect(contact.LostAt).toBeNull();
            expect(contact.Holds.get(eObservationChannel.Esm)!.Held).toBe(time >= 3);
            // The signal is held from the third look on. The row waits until the direction says something.
            expect(picture.Records).toHaveLength(contact.Mode === eTrackMode.Bearing ? 1 : 0);
            expect(contact.Estimate.Quality > 0).toBe(contact.Mode === eTrackMode.Bearing || time < 3 && contact.Estimate.Quality > 0);
            if (contact.Mode === eTrackMode.Bearing) supported ||= time;
        }
        expect(supported).toBeGreaterThan(3);
    });

    test('a silent line widens until it is as wide as the search cell, and is lost there', () =>
    {
        const loss = (width: number): number =>
        {
            const picture = new ContactPicture(createRng(25), 16);
            for (let t = 1; t <= 60; t++)
            {
                const log = frame(t);
                log.Configure(eObservationChannel.Esm, { Revisit_s: 1, Range_km: Infinity, Bearing_rad: width / (1.6 * Math.SQRT2),
                    BearingLimit_rad: width / Math.sqrt(12), Radial_kms: Infinity });
                line(log, 2, 0, 0.001, { snr: 1e6 });
                picture.Integrate(log.Looks, t, OWN, () => undefined);
            }
            picture.Release(eObservationChannel.Esm);
            const limit = width / Math.sqrt(12), row = picture.Records[0];
            for (let t = 61; ; t++)
            {
                const { quality, errCross } = row;
                picture.Integrate([], t, OWN, () => undefined);
                if (row.mode === eTrackMode.Lost)
                {
                    expect(row).toMatchObject({ quality: 0, lastBearing: 60, lastRange: -Infinity });
                    expect(errCross).toBeLessThanOrEqual(limit);
                    expect(errCross).toBeGreaterThan(0.99 * limit);
                    return t;
                }
                expect(row.quality).toBeLessThan(quality!);
                expect(row.errCross).toBeGreaterThan(errCross);
            }
        };
        expect(loss(Math.PI / 4)).toBeLessThan(loss(Math.PI / 2));
    });
});

describe('expiry before admission', () =>
{
    function lost(outage: boolean)
    {
        const picture = new ContactPicture(createRng(5), 1);
        const visit = (t: number, heard = true, lock: number | null = null) =>
        {
            const log = frame(t);
            if (heard) line(log, 2, 0.2, 0.001);
            return picture.Integrate(log.Looks, t, OWN, () => undefined, [], lock);
        };
        visit(1);
        visit(2);
        visit(3);
        const { number, reference } = picture.Records[0];
        picture.Contacts[0].Publisher.Record.designGuess = 'pike';
        picture.SetReservations(new Set([number]));
        if (outage) picture.Suspend(3);
        // Two hours of silence leave nothing of a direction.
        visit(outage ? 4 : 3 + 7200, false);
        const row = picture.Records[0];
        expect(row.mode).toBe(eTrackMode.Lost);
        return { picture, visit, number, reference, expiry: row.lostAt! + CmsTuning.Retention_s };
    }

    test.each([false, true])('a return at the deadline starts a new lifetime, outage %s', outage =>
    {
        const { picture, visit, number, reference, expiry } = lost(outage);
        expect(visit(expiry, true, number)).toBeNull();
        expect(picture.RecordByNumber(number)).toBeUndefined();
        expect(picture.OccupiedSlots).toBe(0);
        visit(expiry + 1);
        expect(picture.Records).toHaveLength(0);
        visit(expiry + 2);
        expect(picture.Records[0].reference).toBeGreaterThan(reference);
        expect(picture.Records[0].designGuess).toBeUndefined();
        expect(picture.Records[0].number).toBeGreaterThan(number);
        expect(picture.BearingOwners.has(reference)).toBe(false);
    });

    test.each([false, true])('the last two hits carry through expiry but the old order expires, outage %s', outage =>
    {
        const { picture, visit, number, reference, expiry } = lost(outage);
        visit(expiry - 2);
        visit(expiry - 1);
        expect(picture.RecordByNumber(number)?.mode).toBe(eTrackMode.Lost);
        expect(visit(expiry, true, number)).toBeNull();
        expect(picture.Records[0].mode).toBe(eTrackMode.Bearing);
        expect(picture.Records[0].reference).toBeGreaterThan(reference);
        expect(picture.Records[0].designGuess).toBeUndefined();
        expect(picture.RecordByNumber(number)).toBeUndefined();
    });

    test.each([false, true])('a navigation report recovers the estimate without renewing a reply, outage %s', outage =>
    {
        const { picture, number, reference, expiry } = lost(outage);
        const r = picture.Contacts[0].Publisher.Record;
        r.replyAt = 3;
        const body = point(5200);
        const time = expiry - 1;
        picture.Integrate([], time, OWN, () => undefined, [
            { Source: 2, Report: { Time: time, Pos: body.pos, Vel: body.vel } },
        ]);
        expect(picture.Records[0]).toMatchObject({ reference, number, designGuess: 'pike', navigationAt: time, pos: body.pos });
        expect(picture.Records[0].replyAt).toBeUndefined();
    });

    test.each([false, true])('a full confirmation before expiry retains the number, outage %s', outage =>
    {
        const { picture, visit, number, reference, expiry } = lost(outage);
        visit(expiry - 3);
        visit(expiry - 2);
        visit(expiry - 1);
        expect(picture.Records[0]).toMatchObject({ mode: eTrackMode.Bearing, reference, number, designGuess: 'pike' });
    });
});
