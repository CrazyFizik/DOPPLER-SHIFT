import { describe, expect, test } from 'vitest';
import { AxisError } from '../../../src/sim/sensors/contact/AxisError';
import { MotionNoise } from '../../../src/sim/sensors/contact/MotionNoise';
import { CmsTuning } from '../../../src/sim/sensors/units/CmsTuning';
import { LinkMargin } from '../../../src/sim/sensors/LinkMargin';
import { SensorTuning } from '../../../src/sim/sensors/SensorTuning';
import { eBearingSensor, eObservationChannel } from '../../../src/sim/sensors/enums';
import { EsmReceiver } from '../../../src/sim/sensors/units/EsmReceiver';
import { Irst } from '../../../src/sim/sensors/units/Irst';
import { fix, frame, line, OWN, point } from '../contacts/sample-looks';
import { createPicture } from '../picture/fixture';
import { Scene } from './scene';

const ir = eObservationChannel.Infrared, radio = eObservationChannel.Esm;

describe('one error from independent receiver readings', () =>
{
    test('a passive frame counts at its own time on either ship clock', () =>
    {
        function twoLines(hz: number)
        {
            const p = createPicture(7), rows: number[][] = [];
            for (let tick = 0; tick <= 10 * hz; ++tick)
            {
                const time = tick / hz, log = frame(time);
                if (tick % hz === 0)
                {
                    line(log, 2, 0, 0.05);
                    line(log, 2, 0, Irst.BearingSigma_rad(20), { kind: eBearingSensor.Ir, snr: 20 });
                }
                p.Integrate(log.Looks, time, OWN, () => undefined);
                const row = p.Records[0];
                if (row && tick % hz === 0) rows.push([time, row.quality!, row.errCross, p.Contacts[0].Estimate.AngularRateVariance]);
            }
            return rows;
        }
        const slow = twoLines(1), fine = twoLines(60);
        expect(slow.length).toBeGreaterThan(6);
        expect(fine.length).toBe(slow.length);
        for (const [i, row] of slow.entries())
            for (const [j, value] of row.entries()) expect(fine[i][j]).toBeCloseTo(value, 12);
    });

    test('the first admitted IR image counts in full and its rate scale uses the effective independent frame span', () =>
    {
        const p = createPicture(7);
        const cell = Irst.Cell(), sigma = Irst.BearingSigma_rad(20);
        const variance = sigma ** 2 - cell.BearingFloor_rad! ** 2;
        const tau = SensorTuning.ir.integration_s;
        for (let t = 1; t <= CmsTuning.Run; t++)
        {
            const log = frame(t);
            line(log, 2, 0, sigma, { kind: eBearingSensor.Ir, correlation_s: tau, chance: 1 });
            p.Integrate(log.Looks, t, OWN, () => undefined);
            if (t < CmsTuning.Run) expect(p.Contacts[0].Estimate.ErrorBearing).toBe(Math.PI);
        }
        const m = p.Contacts[0].Estimate;
        const span = cell.Revisit_s / Math.tanh(cell.Revisit_s / (2 * tau));
        expect(m.ErrorBearing).toBeCloseTo(sigma, 12);
        expect(m.AngularRateVariance).toBeCloseTo(2 * variance / span ** 2, 12);
    });

    test('an idle search never changes the weight of an already held direction', () =>
    {
        const p = createPicture(7), other = createPicture(7);
        for (let t = 1; t <= 120; ++t)
        {
            const log = frame(t, 16);
            line(log, 2, 0, 0.02, { kind: eBearingSensor.Ir });
            p.Integrate(log.Looks, t, OWN, () => undefined);
            if (t % 16 === 0) log.Miss(eObservationChannel.Search, 2, 0, 0);
            other.Integrate(log.Looks, t, OWN, () => undefined);
        }
        expect(other.Records[0].quality).toBe(p.Records[0].quality);
        expect(other.Records[0].pos).toBeNull();
        expect(other.Contacts[0].Holds.has(eObservationChannel.Search)).toBe(false);
    });

    test('a precise Doppler stream still has the uncertainty of motion between its visits', () =>
    {
        const period = 10, p = createPicture(7), body = point(6000);
        for (let t = 0; t <= 600; ++t)
        {
            const log = frame(t, period);
            if (t % period === 0) fix(log, 2, body, { chance: 1, snr: 1e12,
                errAlong: 1e-5, errCross: 5, radial: 0, errRadial: 1e-7 });
            p.Integrate(log.Looks, t, OWN, () => body);
        }
        const sigma = CmsTuning.Acceleration_kms2 / 2;
        // With an exact fix each turn, age L is uniform on [0, T) so exposure adds sigma^2 * T^2 / 3;
        // fusing with the prior after one turn leaves ~1/sqrt(2) of the single-exposure deviation.
        const mean = sigma ** 2 * period ** 2 / 3;
        const speed = Math.sqrt(p.Contacts[0].Estimate.RadialVariance / mean);
        expect(speed).toBeGreaterThan(0.5);
        expect(speed).toBeLessThan(1.1);
    });

    test('only confirmed directions extend a line, including a receiver that joined later', () =>
    {
        function watch(irAt: number, radioAt: number, radioEnd = 600)
        {
            const p = createPicture(7);
            let boundary = 0;
            for (let t = 1; t <= 600; ++t)
            {
                const log = frame(t);
                if (t >= irAt) line(log, 2, 0, 0.02, { kind: eBearingSensor.Ir, chance: 1 });
                if (t >= radioAt && t <= radioEnd) line(log, 2, 0, 0.04, { chance: 1 });
                p.Integrate(log.Looks, t, OWN, () => undefined);
                const c = p.Contacts[0];
                if (!p.Records.length) continue;
                if (c.Holds.get(ir)?.Held) boundary = Math.max(boundary, Irst.Cell().BearingLimit_rad!);
                if (c.Holds.get(radio)?.Held) boundary = Math.max(boundary, EsmReceiver.Cell().BearingLimit_rad!);
                expect(c.Quality).toBeCloseTo((1 - c.Estimate.ErrorBearing / boundary) / 2, 10);
            }
            const c = p.Contacts[0];
            const quality = c.Quality;
            let coast = 0;
            while (c.Quality > 0 && coast < 10_000)
                p.Integrate([], 600 + ++coast, OWN, () => undefined);
            expect(c.Quality).toBe(0);
            return { quality, coast };
        }
        const both = watch(1, 1);
        for (const other of [watch(1, 2), watch(2, 1), watch(1, 61), watch(61, 1)])
        {
            expect(other.quality).toBeCloseTo(both.quality, 4);
            expect(Math.abs(other.coast - both.coast)).toBeLessThanOrEqual(1);
        }
        const irOnly = watch(1, Infinity);
        for (const single of [watch(1, 1, 1), watch(1, 90, 90)])
            expect(Math.abs(single.coast - irOnly.coast)).toBeLessThanOrEqual(1);
        expect(watch(1, 60, 62).coast).toBeGreaterThan(irOnly.coast);
    });

    test('a direction uses its passive field, without an assumed radar range', () =>
    {
        const irField = Irst.Cell().BearingField_km!;
        expect(LinkMargin.Infrared(1, irField, 1)).toBeCloseTo(SensorTuning.ir.detectionSnr, 10);
        expect(EsmReceiver.Cell().BearingField_km).toBe(SensorTuning.esm.maxRange_km);
        const sigma = CmsTuning.Acceleration_kms2 / 2;
        // Characteristic RMS radius of a uniform disk of radius R is R / sqrt(2), so angular acceleration scale is sqrt(2) * sigma / R.
        expect(MotionNoise.AngularSigma(sigma, irField)).toBeCloseTo(Math.SQRT2 * sigma / irField, 12);
        expect(MotionNoise.AngularSigma(0, irField)).toBe(0);
        expect(MotionNoise.AngularSigma(sigma, 0)).toBe(0);
    });

    test('one alignment survives a long watch, a second independent one has its own weight', () =>
    {
        const x = new AxisError();
        x.Open(0);
        for (let i = 0; i < 100; i++) x.Fix(4, 1, ir);
        const first = 1 + 4 / 100;
        expect(x.Position).toBeCloseTo(first, 12);
        x.Fix(9, 4, radio);
        expect(x.Position).toBeCloseTo(1 / (1 / first + 1 / 13), 12);
        const copy = x.Clone();
        copy.Fix(9, 4, radio);
        expect(x.Position).toBeCloseTo(1 / (1 / first + 1 / 13), 12);
        // A repeated observation shares the same bias. It cannot count as a fresh calibration.
        expect(copy.Position).toBeGreaterThan(1 / (1 / first + 2 / 13));
        expect(copy.Position).toBeLessThan(x.Position);
    });

    test('a fraction of the phases receives the whole reading, including a sharp rate', () =>
    {
        const x = new AxisError();
        x.Open(9);
        x.Fix(4, 1, ir);
        // In a quarter of phases position contracts from 5 to 3. A perfect rate only affects those phases.
        x.Fix(4, 1, ir, 0.25);
        x.Rate(0, 0.25);
        expect(x.Position).toBeCloseTo(4.5, 12);
        expect(x.Speed).toBeCloseTo(6.75, 12);
    });

    test('beam, frame and subdivision of a single independent exposure give one variance', () =>
    {
        for (const chunks of [1, 4, 60])
        {
            const axis = new AxisError();
            axis.Open(0);
            axis.Fix(9, 1, ir);
            for (let i = 0; i < chunks; i++) axis.Fix(12 * chunks, 1, ir);
            expect(axis.Position).toBeCloseTo(1 + 1 / (1 / 9 + 1 / 12), 11);
        }
    });

    test('an active search with no return contributes no weight to an infrared line', () =>
    {
        function watch(active: boolean)
        {
            const scene = new Scene([{ Pos: { x: 6_000, y: 0 }, Vel: { x: 0, y: 0 } }], 29);
            scene.Listen({ irst: true });
            scene.Order({ kind: 'radarRange', km: 2_000 });
            scene.Order({ kind: 'radar', on: active });
            const series: number[][] = [];
            scene.Run(100, t =>
            {
                const row = scene.Record();
                if (!row) return;
                expect(row.pos).toBeNull();
                const c = scene.Contact()!;
                expect(c.Holds.get(eObservationChannel.Search)?.Held).toBeFalsy();
                series.push([t, row.bearing, row.errCross, c.Estimate.AngularRateVariance, row.quality!]);
            });
            expect(series.length).toBeGreaterThan(90);
            scene.Listen({});
            const p = scene.Picture;
            for (let t = 101; p.Records[0].quality && t < 100_000; t += 10)
            {
                p.Integrate([], t, OWN, () => undefined);
                series.push([t, p.Records[0].quality!]);
            }
            expect(p.Records[0].quality).toBe(0);
            return series;
        }
        expect(watch(true)).toEqual(watch(false));
    });

    test('independent passive apertures beat either calibration with the same motion', () =>
    {
        function observe(thermal: boolean, rf: boolean)
        {
            const p = createPicture(7);
            for (let t = 1; t <= 30; t++)
            {
                const log = frame(t);
                if (thermal) line(log, 2, 0, Irst.Cell().BearingFloor_rad!, { kind: eBearingSensor.Ir, chance: 1 });
                if (rf) line(log, 2, 0, EsmReceiver.Cell().BearingFloor_rad!, { chance: 1 });
                p.Integrate(log.Looks, t, OWN, () => undefined);
            }
            expect(p.Records[0].pos).toBeNull();
            return p.Records[0].errCross;
        }
        expect(observe(true, true)).toBeLessThan(Math.min(observe(true, false), observe(false, true)));
    });
});
