import { CmsTuning } from '../../../src/sim/sensors/units/CmsTuning';
import { describe, expect, test } from 'vitest';
import { createRng } from '../../../src/sim/rng';
import { ContactPicture } from '../../../src/sim/sensors/contact/ContactPicture';
import { eBearingSensor, eObservationChannel } from '../../../src/sim/sensors/enums';
import type { ObservationBuffer } from '../../../src/sim/sensors/ObservationBuffer';
import { Scene } from './scene';
import { OWN, fix, frame, line, point } from '../contacts/sample-looks';

const create = () => new ContactPicture(createRng(7), 12);
const interval = 16.026560347456517;
const centre = point(6000);
const noReading = (): never => { throw Error('a prediction must not read a hidden object'); };
const search = { snr: 81.77339231374998, cell: 2, cross: 823.87133308933, doppler: 0.8236056538461539,
    rangeBias: 0.2, crossBias: Math.PI * 10, chirp: 0.3469066590060781 };
const beam = { snr: 4762.047889, cell: 0.3, cross: 28.475341381204462, doppler: 9.670724451612903e-6,
    rangeBias: 0.05, crossBias: Math.PI, chirp: 0 };

function returnAt(log: ObservationBuffer, set = search, range = 6000, radial = 0, revisit = interval): void
{
    const channel = set === search ? eObservationChannel.Search : eObservationChannel.FireControl;
    log.Configure(channel, { Revisit_s: revisit, Range_km: set.cell, Bearing_rad: set.cross * 1.6 / 6000, Radial_kms: set.doppler });
    const k = 1 / Math.sqrt(2 * set.snr);
    const errRadial = k * set.doppler;
    fix(log, 2, point(range), { lock: set === beam ? true : undefined, snr: set.snr, radial, errRadial,
        errAlong: Math.hypot(set.rangeBias, set.cell * k, set.chirp * errRadial),
        errCross: Math.hypot(set.crossBias, set.cross * k), rangeRateCoupling_s: set.chirp });
}

function take(picture: ContactPicture, i: number, fill: (log: ObservationBuffer) => void, hidden = centre): void
{
    const time = i * interval;
    const log = frame(time, interval);
    fill(log);
    picture.Integrate(log.Looks, time, OWN, () => hidden);
}

function start(n = 3): ContactPicture
{
    const picture = create();
    for (let i = 0; i < n; i++) take(picture, i, returnAt);
    return picture;
}

describe('the mark lies on the two-sigma ellipse, in one direction for life', () =>
{
    const quarterTurn = Math.PI / 4;
    const cross = point(6000, 0, 0, 0.25);

    function capture(time: number, source = cross, includeBeam = false, error = 0)
    {
        const log = frame(time, interval);
        returnAt(log, search, 6000 + error);
        if (includeBeam) returnAt(log, beam, 6000 - error);
        for (const look of log.Looks)
            look.Centre = { Bearing: Math.atan2(source.pos.y, source.pos.x), Motion: source };
        return log.Looks;
    }

    test('one side survives additional receivers, clones and misses with no per-fix draw', () =>
    {
        let draws = 0;
        const book = new ContactPicture(() => { draws++; return quarterTurn / (2 * Math.PI); }, 12);
        for (let i = 0; i < 3; i++)
        {
            const time = i * interval;
            book.Integrate(capture(time, centre, false, i % 2 ? 1 : -1), time, OWN, noReading);
        }
        const initial = book.Records[0].uncertainty;
        const initialVelErr = Math.hypot(book.Records[0].vel.x - centre.vel.x, book.Records[0].vel.y - centre.vel.y);
        expect(initialVelErr).toBeGreaterThan(0);
        expect(initialVelErr).toBeLessThanOrEqual(Math.sqrt(book.Records[0].velocityVariance));
        const copy = book.Clone(noReading);
        for (const p of [book, copy])
        {
            p.Integrate(capture(3 * interval, centre, true), 3 * interval, OWN, noReading);
            const after = p.Records[0].uncertainty;
            const afterVel = { ...p.Records[0].vel };
            const afterVelErr = Math.hypot(afterVel.x - centre.vel.x, afterVel.y - centre.vel.y);
            expect(after).toBeLessThan(initial);
            expect(afterVelErr).toBeLessThan(initialVelErr);
            for (const gap of [0, 1, 10, 60])
            {
                if (gap) p.Integrate([], 3 * interval + gap, OWN, noReading);
                const row = p.Records[0];
                expect((row.pos!.x - 6000) / row.errAlong).toBeCloseTo(CmsTuning.ErrorSigmas * Math.cos(quarterTurn), 8);
                expect(row.pos!.y / row.errCross).toBeCloseTo(CmsTuning.ErrorSigmas * Math.sin(quarterTurn), 8);
                expect(row.velocityVariance).toBeGreaterThan(0);
                // Once the turn's spread finishes, silence never steers the estimated velocity.
                if (gap >= 10) expect(Math.hypot(row.vel.x - centre.vel.x, row.vel.y - centre.vel.y)).toBeLessThanOrEqual(afterVelErr + 1e-12);
            }
            expect(p.Records[0].uncertainty).toBeGreaterThan(after);
        }
        expect(draws).toBe(1);
        expect(copy.Records).toEqual(book.Records);
    });

    test('restoring a remembered subject needs fresh visits and retains its phase', () =>
    {
        let draws = 0;
        const book = new ContactPicture(() => ++draws / 8, 12);
        for (let t = 0; t < 3; ++t) book.Integrate(capture(t, centre), t, OWN, noReading);
        const reference = book.Records[0].reference;
        book.Suspend(3);
        expect(book.Records).toHaveLength(0);
        for (const picture of [book, book.Clone(noReading)])
        {
            for (let t = 4; t < 7; ++t) picture.Integrate(capture(t, centre), t, OWN, noReading);
            const row = picture.Records[0];
            expect(row.reference).toBe(reference);
            expect(row.lastRange).toBe(6);
            expect((row.pos!.x - 6000) / row.errAlong).toBeCloseTo(CmsTuning.ErrorSigmas * Math.cos(quarterTurn), 8);
            expect(row.pos!.y / row.errCross).toBeCloseTo(CmsTuning.ErrorSigmas * Math.sin(quarterTurn), 8);
        }
        expect(draws).toBe(1);
    });

    test.each([60, 1, 1 / 60])('a %f s prediction step preserves the last motion and its 2D ellipse orientation', step =>
    {
        const p = new ContactPicture(() => 0.25, 12);
        // Three looks open at the cell ceiling; the fourth settles a tracked ellipse before silence starts.
        for (let i = 0; i < 4; i++)
        {
            const time = (i - 3) * interval;
            p.Integrate(capture(time, point(6000, time * cross.vel.y, 0, cross.vel.y)), time, OWN, noReading);
        }
        const row = p.Records[0];
        expect(Math.hypot(row.vel.x - cross.vel.x, row.vel.y - cross.vel.y)).toBeLessThanOrEqual(Math.sqrt(row.velocityVariance));
        const quality = row.quality!;
        let silentVel: { x: number; y: number } | undefined;
        for (let i = 1; i * step <= 60; ++i)
        {
            p.Integrate([], i * step, OWN, noReading);
            if (i * step > interval + 1e-6)
            {
                if (!silentVel) silentVel = { ...row.vel };
                else expect(row.vel).toEqual(silentVel);
            }
        }
        expect(row.lastRange).toBe(0);
        expect(Math.hypot(row.vel.x - cross.vel.x, row.vel.y - cross.vel.y)).toBeLessThanOrEqual(Math.sqrt(row.velocityVariance));
        // Coasting shifts the target's bearing to atan2(15, 6000) = 0.0025 rad, while the 2D CV
        // covariance tilts only from physical polar Doppler coupling (never rotating onto the coasted LOS).
        expect(Math.abs(row.errAxis!)).toBeLessThan(0.0016);
        const dx = row.pos!.x - 6000;
        const dy = row.pos!.y - 15;
        const c = Math.cos(row.errAxis!), s = Math.sin(row.errAxis!);
        const along = c * dx + s * dy;
        const across = -s * dx + c * dy;
        expect(Math.hypot(along / row.errAlong!, across / row.errCross)).toBeCloseTo(CmsTuning.ErrorSigmas, 10);
        expect(row.quality).toBeLessThan(quality);
    });

    test('a tentative range cannot reset a working infrared bearing', () =>
    {
        const book = create(), infrared = create();
        const visit = (book: ContactPicture, t: number, range: boolean) =>
        {
            const log = frame(t);
            line(log, 2, 0, 0.005, { kind: eBearingSensor.Ir });
            if (range) fix(log, 2, centre, { errCross: 240 });
            else log.Miss(eObservationChannel.Search, 2, 0, 0);
            for (const look of log.Looks) if (look.Detected) look.Centre = { Bearing: 0, Motion: centre };
            book.Integrate(log.Looks, t, OWN, noReading);
        };
        for (let t = 1; t <= 45; ++t)
        {
            visit(book, t, t === 40 || t >= 44);
            visit(infrared, t, false);
            if (t < 40) continue;
            const ray = book.Records[0];
            const control = infrared.Records[0];
            expect(ray).toMatchObject({ reference: control.reference, pos: null });
            if (t === 43) expect(book.Contacts[0].Estimate.Distance).toBe(0);
            expect(ray.quality).toBeGreaterThanOrEqual(control.quality!);
            expect(ray.errCross).toBeLessThanOrEqual(control.errCross);
        }
        const before = book.Records[0].quality!;
        visit(book, 46, true);
        expect(book.Records[0].pos).not.toBeNull();
        expect(book.Records[0].quality).toBeGreaterThanOrEqual(before);
    });

    test('the same angular path across north survives hidden range and closing rate changes', () =>
    {
        const watch = (range: number, closing: number) =>
        {
            const book = create();
            const samples = [];
            for (let t = 0; t < 24; ++t)
            {
                const a = Math.PI + (t - 12) / 1000;
                const x = Math.cos(a), y = Math.sin(a);
                const d = range - closing * t;
                const log = frame(t);
                if (t < 18 && t % 4 !== 3)
                {
                    line(log, 2, Math.atan2(y, x), 0.01, { snr: 1e4 });
                    const state = point(d * x, d * y, -closing * x - d * y / 1000, -closing * y + d * x / 1000);
                    log.Looks[0].Centre = { Bearing: Math.atan2(y, x), Motion: state };
                }
                book.Integrate(log.Looks, t, OWN, noReading);
                const row = book.Records[0];
                if (!row) continue;
                expect(row.pos).toBeNull();
                samples.push([row.bearing, row.errCross, row.quality!]);
            }
            return samples;
        };
        const near = watch(300, 1), far = watch(50_000, -100);
        expect(near).toHaveLength(22);
        for (const [t, row] of near.entries())
            for (const [i, value] of row.entries()) expect(value).toBeCloseTo(far[t][i], 10);
    });

    test('a change of inertial frame by 100 km/s leaves precision, offset and reported relative velocity unchanged', () =>
    {
        function observer(boost: number)
        {
            const p = create();
            for (let i = 0; i < 12; i++)
            {
                const time = i * interval;
                const source = point(6000, time * (boost + 0.25), 0, boost + 0.25);
                const looks = capture(time, source);
                for (const look of looks)
                    look.Centre = { Bearing: Math.atan2(0.25 * time, 6000), Motion: source };
                p.Integrate(looks, time, point(0, time * boost, 0, boost), noReading);
            }
            return p.Records[0];
        }
        const rest = observer(0), fast = observer(100);
        expect(fast.vel.x).toBeCloseTo(rest.vel.x, 12);
        expect(fast.vel.y - rest.vel.y).toBeCloseTo(100, 12);
        expect(fast.quality).toBeCloseTo(rest.quality!, 10);
        expect(fast.velocityVariance).toBeCloseTo(rest.velocityVariance, 10);
        expect(fast.pos!.y - 100 * 11 * interval).toBeCloseTo(rest.pos!.y, 8);
    });

    test.each([7200, 14400])('a line at %i km contributes only angular motion, never hidden depth or radial speed', depth =>
    {
        const p = new ContactPicture(() => 0.25, 12);
        for (let i = 0; i < 3; i++) p.Integrate(capture(i * interval, centre), i * interval, OWN, noReading);
        const control = p.Clone(noReading);
        const log = frame(3 * interval, interval);
        line(log, 2, 0, 0.01, { kind: eBearingSensor.Ir });
        const angularRate = 0.25 / 7200;
        log.Looks[0].Centre = { Bearing: 0, Motion: point(depth, 0, 1, depth * angularRate) };
        control.Integrate([], log.Time, OWN, noReading);
        p.Integrate(log.Looks, log.Time, OWN, noReading);
        expect(p.Records[0].lastRange).toBe(2 * interval);
        expect(p.Records[0].pos!.x).toBeCloseTo(6000, 9);
        expect(p.Records[0].vel.x).toBeCloseTo(control.Records[0].vel.x, 12);
        expect(p.Records[0].vel.y - control.Records[0].vel.y).toBeCloseTo(6000 * angularRate, 12);
    });

    test('a steady crossing feeds exactly the same velocity to every support packet', () =>
    {
        const scene = new Scene([{ Pos: { x: 8000, y: 0 }, Vel: cross.vel, Radar: true }], 2);
        scene.Order({ kind: 'radar', on: true });
        scene.Order({ kind: 'fireControl', on: true });
        let visits = 0;
        let supporting = 0;
        scene.Run(937, time =>
        {
            const row = scene.Record();
            if (!row?.pos) return;
            if (scene.Own.Cms.FireControl.LockedTrack !== row.number)
                scene.Order({ kind: 'lock', track: row.number, reference: row.reference });
            if (time < 300) return;
            if (row.lastRange === time) visits++;
            expect(Math.hypot(row.vel.x - cross.vel.x, row.vel.y - cross.vel.y)).toBeLessThanOrEqual(Math.sqrt(row.velocityVariance));
            const support = scene.Own.PublishPicture(time).SupportedTarget;
            if (support)
            {
                supporting++;
                expect(support.vel).toEqual(row.vel);
            }
            expect(row.velocityVariance).toBeGreaterThan(0);
        });
        expect(visits).toBeGreaterThan(1);
        expect(supporting).toBeGreaterThan(visits);
    });
});

describe('one joint correction per measurement epoch', () =>
{

    test('a short sweep of a crossing ship cannot calibrate its own antenna from Doppler', () =>
    {
        const crossing = { x: -0.4, y: 1.5 };
        const scene = new Scene([{ Pos: { x: 300, y: 0 }, Vel: crossing, Ship: 'pike' }], 29);
        scene.Listen({});
        scene.Order({ kind: 'radarRange', km: 500 });
        scene.Order({ kind: 'radar', on: true });
        const alignment = scene.Own.sensors.radar.spec.bearingAccuracy_deg * Math.PI / 180;
        scene.Run(12, () =>
        {
            const r = scene.Record();
            // Confirmation opens at the raw beam cell; once settled in TRK, Doppler never beats antenna alignment.
            if (!r?.pos || !r.motionKnown) return;
            const cross = r.errCross / Math.hypot(r.pos.x, r.pos.y);
            expect(cross).toBeGreaterThanOrEqual(alignment - 1e-6);
            expect(cross).toBeCloseTo(alignment, 4);
        });
        const record = scene.Record()!;
        expect(record.motionKnown).toBe(true);
        const miss = Math.hypot(record.vel.x - crossing.x, record.vel.y - crossing.y);
        expect(miss).toBeLessThan(3 * Math.sqrt(2 * record.velocityVariance));
    });

    test('range and measured rate move the prediction, an unobserved turn does not', () =>
    {
        const a = start();
        const b = start();
        const c = start();
        for (const p of [a, b, c])
        {
            take(p, 3, log => returnAt(log, search, p === a ? 6000 : 6001, p === a ? 0 : 0.15),
                p === c ? point(12000, 800, 3, 1) : centre);
            p.Integrate([], 4 * interval, OWN, () => undefined);
        }
        expect(b.Records).toEqual(c.Records);
        expect(b.Records[0].vel.x).toBeGreaterThan(a.Records[0].vel.x);
        expect(b.Records[0].pos!.x).toBeGreaterThan(a.Records[0].pos!.x);
    });

    test('an infrared update plus a missed range sweep equals the same update on its own', () =>
    {
        const a = start();
        const b = start();
        for (const p of [a, b]) take(p, 3, log =>
        {
            if (p === b) log.Miss(eObservationChannel.Search, 2, search.snr, 0);
            line(log, 2, 0.001, 0.003, { kind: eBearingSensor.Ir });
        });
        expect(a.Records).toEqual(b.Records);
        expect(a.Records[0].lastRange).toBe(2 * interval);
        expect(a.Records[0].lastBearing).toBe(3 * interval);
    });
});
