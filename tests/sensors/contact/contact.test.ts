import { CmsTuning } from '../../../src/sim/sensors/units/CmsTuning';
import { TrackQuality } from '../../../src/sim/sensors/contact/TrackQuality';
import { describe, expect, test } from 'vitest';
import { designAcceleration, SHIPS } from '../../../src/sim/blueprints';
import { eObservationChannel, eTrackMode, eTrackStatus } from '../../../src/sim/sensors/enums';
import { MotionNoise } from '../../../src/sim/sensors/contact/MotionNoise';
import { ContactQueries } from '../../../src/sim/sensors/picture/ContactQueries';
import { applyOrder } from '../../../src/sim/ship/spaceShip';
import { Torpedo } from '../../../src/sim/weapons/torpedo/Torpedo';
import { DefencePattern } from '../../../src/sim/encounter/DefencePattern';
import { Scene } from './scene';

const at = (km: number) => [{ Pos: { x: km, y: 0 }, Vel: { x: -0.3, y: 0.4 } }];

describe('one contact', () =>
{
    test('three detections in a row open it, and a point needs three of a set that ranges it', () =>
    {
        // This hull is large enough to resolve at the rim, with an initial error above the TRK boundary.
        const scene = new Scene([{ ...at(12_000)[0], Ship: 'sentinel' }]);
        scene.Listen({});
        scene.Order({ kind: 'radar', on: true });
        let hits = 0;
        let acquiring = false;
        let established = false;
        scene.Run(600, () =>
        {
            for (const look of scene.Own.Cms.Looks)
                if (look.Channel === eObservationChannel.Search && look.Source === scene.Others[0].id) hits = look.Detected ? hits + 1 : 0;
            const record = scene.Record();
            if (hits < 3 && !record) expect(scene.Picture.Records).toHaveLength(0);
            if (!record) return;
            expect(record.updates).toBeGreaterThanOrEqual(1);
            if (!established && record.lastRange === scene.Time && record.quality! >= CmsTuning.Tracking) established = true;
            if (!established) acquiring = true;
            expect(record.mode).toBe(established ? eTrackMode.Tracking : eTrackMode.Acquiring);
            expect(record.motionKnown).toBe(established);
        });
        expect(acquiring && established).toBe(true);
        scene.Order({ kind: 'fireControl', on: true });
        scene.Order({ kind: 'lock', track: scene.Record()!.number });
        scene.Run(120);
        expect(scene.Record()?.mode).toBe(eTrackMode.Tracking);
        expect(scene.Record()?.motionKnown).toBe(true);
    });

    test('a bearing never earns a range or more than one half of the spatial quality', () =>
    {
        const scene = new Scene(at(8_000));
        scene.Listen({ irst: true });
        scene.Run(1_800, () =>
        {
            const record = scene.Record();
            if (!record) return;
            expect(record.pos).toBeNull();
            expect(record.mode).toBe(eTrackMode.Bearing);
            expect(record.quality).toBeLessThanOrEqual(0.5);
        });
        expect(scene.Record()?.quality).toBeGreaterThan(0.25);
    });

    test('a short second range sets the transverse scale even without Doppler', () =>
    {
        const scene = new Scene([{ Pos: { x: 6_000, y: 0 } }], 29, 'swift');
        scene.Listen({});
        scene.Own.Pds.Issue(0);
        // Fit three sweeps before closest approach without relying on a second beam crossing during a turn.
        scene.Order({ kind: 'radarRange', km: 6_000 });
        scene.Order({ kind: 'radar', on: true });
        const launcher = scene.Others[0];
        launcher.Cms.SetSwitchedOff(true);
        const { Encounter } = scene;
        const round = Torpedo.Launch(Encounter.AllocateRoundId(), {
            ownerId: launcher.id, trackNumber: 99, launchNumber: 1, type: 'cmd', size: launcher.blueprint.tubeSize,
            launched: 0, aim: { pos: { x: 0, y: 0 }, vel: { x: 0, y: 0 }, time: 0 },
            pos: { x: 120, y: 0 }, vel: { x: -6, y: 0.4 },
        });
        Encounter.AddRounds(round);
        const hits: number[] = [];
        scene.Run(18, time =>
        {
            const look = scene.Own.Cms.Looks.find(l => l.Source === round.id && l.Detected);
            if (!look) return;
            hits.push(time);
            expect(look.Radial).toBeNull();
            const contact = scene.Picture.Contacts.find(c => c.Source === round.id)!;
            if (hits.length < CmsTuning.Run)
            {
                // Unconfirmed TEN echoes never seed MotionEstimate, while PDS gets raw preliminary fixes.
                expect(contact.Estimate.Mark).toBeNull();
                expect(contact.Publisher.Range?.fix).toBeDefined();
                return;
            }
            const point = contact.Estimate.Mark!;
            expect(Math.hypot(point.x - round.pos.x, point.y - round.pos.y)).toBeLessThan(3 * contact.Estimate.Error);
            if (hits.length > CmsTuning.Run) expect(contact.Estimate.Velocity.x).toBeLessThan(-5);
        });
        expect(hits.length).toBeGreaterThanOrEqual(4);
    });

    test('a turning ray keeps transverse motion through an incoming close pass', () =>
    {
        const scene = new Scene([{ Pos: { x: 6000, y: 0 }, Ship: 'pike' }], 40, 'sentinel');
        scene.Listen({});
        scene.Order({ kind: 'radar', on: true });
        scene.Order({ kind: 'radarRange', km: 500 });
        scene.Own.Pds.Issue(0);
        const launcher = scene.Others[0];
        launcher.Cms.SetSwitchedOff(true);
        const bearing = 2 * Math.PI * 11.5 / 32;
        const rotate = (x: number, y: number) =>
            ({ x: x * Math.cos(bearing) - y * Math.sin(bearing), y: x * Math.sin(bearing) + y * Math.cos(bearing) });
        const round = Torpedo.Launch(scene.Encounter.AllocateRoundId(), {
            ownerId: launcher.id, trackNumber: 1, launchNumber: 1, type: 'cmd', size: launcher.blueprint.tubeSize,
            launched: 0, aim: { pos: { x: 0, y: 0 }, vel: { x: 0, y: 0 }, time: 0 },
            pos: rotate(300, 0), vel: rotate(-2, 0.4),
        });
        scene.Encounter.AddRounds(round);
        scene.Run(130);
        const contact = scene.Picture.Contacts.find(c => c.Source === round.id)!;
        expect(contact.TrackEstablished).toBe(true);
        const mark = contact.Estimate.Mark!;
        const miss = Math.hypot(mark.x - round.pos.x, mark.y - round.pos.y);
        expect(miss).toBeLessThan(DefencePattern.Radius_km(scene.Own.helm.s.pos, mark, scene.Own.Pds.spec.set.patternSpread_deg));
    });

    test('passive support refines the direction without inventing depth, velocity or active support', () =>
    {
        const scene = new Scene([{ Pos: { x: 3_500, y: -60 }, Vel: { x: 0, y: 0.2 } }], 42);
        scene.Listen({ irst: true });
        scene.Order({ kind: 'radar', on: true });
        scene.Run(300);
        const number = scene.Record()!.number;
        const search = scene.Record()!.rangePeriod!;
        expect(search).toBeGreaterThan(0);
        scene.Order({ kind: 'fireControl', on: true });
        scene.Order({ kind: 'lock', track: number });
        scene.Run(120);
        const { lastRange, reference } = scene.Record()!;
        expect(scene.Record()!.rangeHeld).toBe(true);
        expect(scene.Record()!.rangePeriod).toBeGreaterThan(0);
        expect(scene.Record()!.rangePeriod).toBeLessThan(search);
        scene.Order({ kind: 'fireControl', on: false });
        scene.Order({ kind: 'radar', on: false });
        // Finish crediting the last scan that already arrived before locking the coasting velocity baseline.
        scene.Run(Math.ceil(search));
        const { vel: settledVel } = scene.Record()!;
        let updates = 0;
        scene.Run(400, () =>
        {
            const row = scene.Record()!;
            expect(row.reference).toBe(reference);
            expect(row.rangeHeld).toBe(false);
            expect(row.rangePeriod).toBeUndefined();
            expect(row.lastRange).toBe(lastRange);
            expect(row.vel.x).toBeCloseTo(settledVel.x, 12);
            expect(row.vel.y).toBeCloseTo(settledVel.y, 12);
            if (row.lastBearing === scene.Time) ++updates;
        });
        expect(updates).toBeGreaterThan(3);
        expect(scene.Record()!.mode).toBe(eTrackMode.Passive);
        expect(scene.Miss()).toBeLessThan(CmsTuning.ErrorSigmas * scene.Record()!.uncertainty);
        // The forecast can continue without extending weapons support.
        scene.Listen({});
        scene.Run(1);
        expect(scene.Record()!.status).toBe(eTrackStatus.Coasting);
    });

    test('one number from the first bearing through search, fire control and silence to the loss', () =>
    {
        const scene = new Scene(at(6_000), 11);
        const numbers = new Set<number>();
        const quality: Record<string, number> = {};
        const error: Record<string, number> = {};
        const note = (name: string): void =>
        {
            const record = scene.Record()!;
            quality[name] = record.quality!;
            error[name] = record.uncertainty;
        };
        const run = (seconds: number): void => scene.Run(seconds, () => { const r = scene.Record(); if (r) numbers.add(r.number); });
        scene.Listen({ irst: true, esm: true });
        run(300);
        note('bearing');
        scene.Order({ kind: 'radar', on: true });
        run(600);
        note('search');
        scene.Order({ kind: 'fireControl', on: true });
        scene.Order({ kind: 'lock', track: scene.Record()!.number });
        run(120);
        note('control');
        scene.Listen({});
        scene.Order({ kind: 'fireControl', on: false });
        scene.Order({ kind: 'radar', on: false });
        run(450);
        expect(scene.Record()?.mode).toBe(eTrackMode.DeadReckoning);
        expect(scene.Record()?.status).toBe(eTrackStatus.Coasting);
        note('silence');
        expect(quality.bearing).toBeLessThanOrEqual(0.5);
        expect(quality.search).toBeGreaterThanOrEqual(CmsTuning.Tracking);
        expect(quality.search).toBeLessThan(CmsTuning.Confirmation.Rank);
        expect(quality.control).toBeGreaterThan(CmsTuning.Confirmation.Registration);
        expect(quality.control).toBeGreaterThan(quality.search);
        expect(quality.silence).toBeLessThan(quality.control);
        // Other bearings can refine the radar alignment. A beam should still improve the point.
        expect(error.search).toBeLessThan(60);
        expect(error.control).toBeLessThan(Math.min(error.search, 5));
        const sigma = MotionNoise.Sigma(scene.Record()!);
        // Single-knob 1 g consider acceleration widens each axis by 0.5 * sigma * t^2 in silence.
        expect(error.silence).toBeGreaterThanOrEqual(sigma * 450 ** 2 / Math.SQRT2);
        expect(error.silence).toBeGreaterThan(error.control);
        // The two independent acceleration terms alone eventually cover the last observed distance.
        const last = scene.Contact()!.Estimate;
        const separationBound = last.Distance + Math.hypot(last.Velocity.x, last.Velocity.y) * 600;
        const limit = Math.sqrt(Math.SQRT2 * separationBound / sigma);
        const own = scene.Contact()!.Estimate.Own;
        scene.Picture.Integrate([], scene.Time + Math.ceil(limit), own, () => undefined);
        expect(scene.Record()?.status ?? eTrackStatus.Lost).toBe(eTrackStatus.Lost);
        expect(numbers.size).toBe(1);
    });

    test('the error shown is honest: over many scenes the mark misses by about as much', () =>
    {
        let sum = 0;
        let covered = 0;
        const count = 32;
        for (let seed = 1; seed <= count; seed++)
        {
            const scene = new Scene(at(6_000), seed);
            scene.Listen({});
            scene.Order({ kind: 'radar', on: true });
            scene.Run(600);
            const record = scene.Record()!;
            const share = scene.Miss() / record.uncertainty;
            // A point on the ellipse of two deviations is never farther off than twice the joint error.
            if (share <= CmsTuning.ErrorSigmas * (1 + 1e-9)) covered++;
            sum += share * share;
        }
        expect(covered).toBe(count);
        const rms = Math.sqrt(sum / count);
        expect(rms).toBeGreaterThan(0.5 * CmsTuning.ErrorSigmas);
        expect(rms).toBeLessThan(CmsTuning.ErrorSigmas);
    });

    test('the mark slides and never leaps, also when the target burns under the radar', () =>
    {
        const scene = new Scene(at(6_000), 3);
        scene.Listen({ irst: true });
        scene.Order({ kind: 'radar', on: true });
        scene.Run(400);
        applyOrder(scene.Others[0], { kind: 'waypoint', pos: { x: 6_000, y: 9_000 } } as never);
        let last = scene.Record()!.pos!;
        let velocity = scene.Record()!.vel;
        scene.Run(600, () =>
        {
            const { pos, vel, uncertainty } = scene.Record()!;
            const step = Math.hypot(pos!.x - last.x - velocity.x, pos!.y - last.y - velocity.y);
            expect(step).toBeLessThan(Math.max(5, uncertainty));
            last = pos!;
            velocity = vel;
        });
    });

    test('what is known of the target sets how fast it is lost', () =>
    {
        const life = (known: 'trader' | 'burevestnik', certain: boolean): number =>
        {
            const scene = new Scene([{ Pos: { x: 5_000, y: 0 } }], 4);
            scene.Listen({});
            scene.Order({ kind: 'radar', on: true });
            scene.Run(400);
            const record = scene.Record()!;
            Object.assign(record, { classSure: true, classGuess: known === 'trader' ? 'Merchant' : 'Corvette',
                designSure: certain, designGuess: SHIPS[known].name, category: 'VESSEL', categorySure: true, inert: false });
            const subject = scene.Contact()!;
            scene.Order({ kind: 'radar', on: false });
            const own = subject.Estimate.Own;
            // What the last look told is counted over its turn. The silence begins after it.
            scene.Run(120);
            const sigma = (certain ? designAcceleration(SHIPS[known]) : CmsTuning.Acceleration_kms2) / 2;
            const v = subject.Estimate.SpeedVariance;
            for (let h = 10; h <= 20_000; h += 10)
            {
                scene.Picture.Integrate([], scene.Time + h, own, () => undefined);
                if (h === 10)
                {
                    const delta = subject.Estimate.SpeedVariance - v;
                    expect(delta).toBeGreaterThan((sigma * h) ** 2);
                    expect(Math.sqrt(subject.Estimate.SpeedVariance) - Math.sqrt(v)).toBeLessThanOrEqual(sigma * h * (1 + 1e-9));
                }
                if (subject.Status === eTrackStatus.Lost) return h;
            }
            throw new Error('the coasting point did not expire');
        };
        // Only a firm project replaces the common 1 g prior. Hold the measurement history fixed.
        expect(life('trader', false)).toEqual(life('burevestnik', false));
        const merchant = life('trader', true);
        const warship = life('burevestnik', true);
        expect(warship).toBeGreaterThan(350);
        expect(merchant).toBeGreaterThan(warship);
    }, 60_000);

    test('a slow search inside one hundred kilometres does not declare a loss between hits', () =>
    {
        const scene = new Scene([{ Pos: { x: 90, y: 0 }, Ship: 'pike' }]);
        scene.Listen({});
        scene.Order({ kind: 'radarRange', km: scene.Own.sensors.radar.spec.maxRange_km });
        scene.Order({ kind: 'radar', on: true });
        let ticks = 0;
        scene.Run(480, () =>
        {
            const row = scene.Record();
            if (!row) return;
            ticks++;
            // Confirmation opens at exact cell error (TQ === 0 in ACQ); every subsequent tick holds positive quality.
            if (ticks === 1) expect(row.quality).toBe(0);
            else expect(row.quality).toBeGreaterThan(0);
            expect(row.status).toBe(eTrackStatus.Confirmed);
        });
        expect(ticks).toBeGreaterThan(0);
    });

    test('a working CMS keeps a course through receiver loss', () =>
    {
        const scene = new Scene(at(6_000), 11);
        scene.Listen({ irst: true });
        scene.Order({ kind: 'radar', on: true });
        scene.Run(529);
        // Once established the course is never in doubt while the radar looks.
        scene.Run(71, () => expect(scene.Record()).toMatchObject({ mode: eTrackMode.Tracking, rangeHeld: true }));
        scene.Order({ kind: 'fireControl', on: true });
        scene.Order({ kind: 'lock', track: scene.Record()!.number });
        scene.Run(120);
        expect(scene.Record()?.mode).toBe(eTrackMode.Tracking);
        const { number, pos } = scene.Record()!;
        scene.Listen({});
        scene.Order({ kind: 'radar', on: false });
        scene.Order({ kind: 'fireControl', on: false });
        scene.Run(601);
        expect([...scene.Contact()!.Holds.values()].some(hold => hold.Held)).toBe(false);
        const later = scene.Record()!;
        expect(later).toMatchObject({ number, mode: eTrackMode.DeadReckoning, status: eTrackStatus.Coasting });
        expect(Math.hypot(later.pos!.x - pos!.x, later.pos!.y - pos!.y)).toBeGreaterThan(250);
    });

    test.each([500, 2_000, 6_000, 9_000])('a resolved point at %i km opens at its cell ceiling and matures smoothly', km =>
    {
        const scene = new Scene([{ Pos: { x: km, y: 0 }, Ship: 'pike' }], 29);
        scene.Listen({});
        scene.Order({ kind: 'radar', on: true });
        // A faint echo takes more than the three looks of a certain one.
        while (!scene.Record()?.pos && scene.Time < 600) scene.Run(1);
        const track = scene.Record()!;
        const estimate = scene.Contact()!.Estimate;
        // Birth sits strictly on the observer's opening cell E_max(R) -> TQ === 0 in ACQ, 1 admitted update.
        expect(track.uncertainty).toBeCloseTo(estimate.Worst_km, 9);
        expect(track.quality).toBe(0);
        expect(track).toMatchObject({ mode: eTrackMode.Acquiring, motionKnown: false, updates: 1 });
        scene.Run(480);
        const later = scene.Record()!;
        expect(later.quality).toBeCloseTo(TrackQuality.LogQuality(later.uncertainty, estimate.Worst_km), 12);
        expect(later.mode).toBe(eTrackMode.Tracking);
    });

    test('a working CMS below tracking quality keeps a fixed last point and a growing uncertainty', () =>
    {
        const scene = new Scene([{ ...at(12_000)[0], Ship: 'sentinel' }], 11);
        scene.Listen({});
        scene.Order({ kind: 'radar', on: true });
        while (!scene.Record()?.pos && scene.Time < 600) scene.Run(1);
        expect(scene.Record()?.quality).toBe(0);
        expect(scene.Record()?.mode).toBe(eTrackMode.Acquiring);
        scene.Order({ kind: 'radar', on: false });
        scene.Order({ kind: 'fireControl', on: false });
        // Even immediate EMCON at ACQ birth retains a fixed DATUM whose uncertainty widens in silence.
        scene.Run(16);
        const first = scene.Record()!.datum!;
        expect(first).toBeDefined();
        scene.Run(15);
        const later = scene.Record()!;
        expect(later.mode).toBe(eTrackMode.Datum);
        expect(later.datum?.pos).toEqual(first.pos);
        expect(later.datum!.radius).toBeGreaterThan(first.radius);
        expect(ContactQueries.Position(later, scene.Time)).toEqual(first.pos);
        expect(ContactQueries.Position(later, scene.Time + 1)).toEqual(first.pos);
        expect(ContactQueries.ErrorAt(later, scene.Time, later.gateError)).toEqual(later.datum!.radius);
        expect(scene.Own.PublishPicture(scene.Time).Resolve(later.number)).toMatchObject({
            pos: first.pos, vel: { x: 0, y: 0 }, uncertainty: later.datum!.radius, mature: false,
        });
        // The radius counts the drift of the source once, however far the mark has slid with its error.
        const real = scene.Others[0].helm.s, gone = Math.hypot(real.vel.x, real.vel.y) * (scene.Time - later.lastRange);
        expect(later.datum!.radius).toBeCloseTo(later.uncertainty + gone / CmsTuning.ErrorSigmas);
        expect(Math.hypot(real.pos.x - first.pos.x, real.pos.y - first.pos.y)).toBeLessThan(CmsTuning.ErrorSigmas * later.datum!.radius);
    });

    test('exhausted PSV range falls back to BRG under continuous 1 Hz IRST identically on 1 Hz and 60 Hz', () =>
    {
        function run(rate: 1 | 60): { number: number; reference: number; fellBackAt: number; mode: eTrackMode; quality: number }
        {
            const scene = new Scene(at(3_000), 17);
            scene.Listen({ irst: true });
            scene.Order({ kind: 'radar', on: true });
            const step = (seconds: number): void =>
            {
                for (let s = 0; s < seconds; s++)
                {
                    for (let k = 0; k < rate; k++) scene.Encounter.Step(1 / rate);
                    scene.Time++;
                }
            };
            step(120);
            const before = scene.Record()!;
            expect(before.mode).toBe(eTrackMode.Tracking);
            scene.Order({ kind: 'radar', on: false });
            let fellBackAt = -1;
            let sawPsv = false;
            for (let s = 0; s < 1_000; s++)
            {
                step(1);
                const row = scene.Record()!;
                if (row.mode === eTrackMode.Passive) sawPsv = true;
                if (row.mode === eTrackMode.Bearing)
                {
                    fellBackAt = scene.Time;
                    break;
                }
            }
            expect(sawPsv).toBe(true);
            const after = scene.Record()!;
            expect(after.pos).toBeNull();
            expect(after.number).toBe(before.number);
            expect(after.reference).toBe(before.reference);
            expect(after.quality).toBeGreaterThan(0);
            return { number: after.number, reference: after.reference, fellBackAt, mode: after.mode, quality: after.quality! };
        }
        const slow = run(1), fine = run(60);
        expect(slow.fellBackAt).toBeGreaterThan(120);
        expect(fine.fellBackAt).toBe(slow.fellBackAt);
        expect(fine.quality).toBeCloseTo(slow.quality, 4);
    });

    test('an unfinished run continues the same way in a copy', () =>
    {
        const scene = new Scene(at(8_000), 21);
        scene.Listen({ irst: true, esm: true });
        scene.Order({ kind: 'radar', on: true });
        scene.Run(230);
        const picture = scene.Picture;
        const copy = picture.Clone(() => 0.5);
        expect(copy.Records).toEqual(picture.Records);
        const own = { pos: scene.Own.helm.s.pos, vel: scene.Own.helm.s.vel };
        for (let t = scene.Time + 1; t < scene.Time + 300; t += 7)
            for (const each of [picture, copy]) each.Integrate([], t, own, () => undefined);
        expect(copy.Records).toEqual(picture.Records);
    });
});
