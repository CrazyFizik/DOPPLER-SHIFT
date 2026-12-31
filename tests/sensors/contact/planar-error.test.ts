import { describe, expect, test } from 'vitest';
import { AxisError } from '../../../src/sim/sensors/contact/AxisError';
import { PlanarError } from '../../../src/sim/sensors/contact/PlanarError';
import { eObservationChannel } from '../../../src/sim/sensors/enums';
import { wrapAngle } from '../../../src/sim/vec';

const Alignment_rad = 0.3 * Math.PI / 180;
const OneGIntensity = (0.00981 ** 2) * 20;

describe('consider-filter boresight floor under changing range', () =>
{
    test.each([0, OneGIntensity])('AxisError never collapses below the boresight floor or yields NaN on fast closing (q=%f)', q =>
    {
        const axis = new AxisError();
        axis.Open(10);
        let range = 10_000;
        for (let step = 0; step < 30; step++)
        {
            if (step > 0) axis.Predict(30, q);
            const floor = Alignment_rad * range;
            const noise = (floor * 0.01) ** 2;
            axis.Fix(noise, floor * floor, eObservationChannel.Search);
            const sigma = Math.sqrt(axis.Position);
            expect(Number.isFinite(sigma)).toBe(true);
            expect(Number.isFinite(axis.Speed)).toBe(true);
            expect(sigma).toBeGreaterThanOrEqual(floor * (1 - 1e-9));
            range = Math.max(1_000, range - 240);
        }
    });

    test.each([0, OneGIntensity])('AxisError stays PSD and above floor on fast recession (q=%f)', q =>
    {
        const axis = new AxisError();
        axis.Open(10);
        let range = 2_000;
        for (let step = 0; step < 30; step++)
        {
            if (step > 0) axis.Predict(30, q);
            const floor = Alignment_rad * range;
            const noise = (floor * 0.01) ** 2;
            axis.Fix(noise, floor * floor, eObservationChannel.Search);
            const sigma = Math.sqrt(axis.Position);
            expect(Number.isFinite(sigma)).toBe(true);
            expect(sigma).toBeGreaterThanOrEqual(Alignment_rad * 2_000 * (1 - 1e-9));
            range += 240;
        }
    });

    test.each([0, OneGIntensity])('PlanarError preserves the boresight floor on high-SNR closing head-on tracks (q=%f)', q =>
    {
        const planar = new PlanarError();
        planar.OpenAlong(10, 0);
        planar.OpenAcross(10, 0);
        let range = 10_000;
        for (let step = 0; step < 30; step++)
        {
            if (step > 0) planar.Predict(30, q);
            const floor = Alignment_rad * range;
            planar.FixBearing(0, (floor * 0.01) ** 2, floor * floor, eObservationChannel.Search);
            planar.FixRange(0, 1e-4, 0.04, eObservationChannel.Search);
            planar.FixRate(0, 1e-4, 1, true, 0);
            const ellipse = planar.Ellipse(0);
            expect(Number.isFinite(ellipse.Along)).toBe(true);
            expect(Number.isFinite(ellipse.Across)).toBe(true);
            expect(ellipse.Across).toBeGreaterThanOrEqual(floor * (1 - 1e-9));
            expect(ellipse.Along).toBeGreaterThanOrEqual(0.2 * (1 - 1e-9));
            range = Math.max(1_000, range - 240);
        }
    });
});

describe('world-frame 2D CV covariance', () =>
{
    test('a 77-degree monostatic crossing preserves both range and antenna boresight floors', () =>
    {
        const planar = new PlanarError();
        const vx = -0.4, vy = 1.5;
        for (let t = 0; t <= 400; t += 2)
        {
            const x = 300 + vx * t, y = vy * t;
            const range = Math.hypot(x, y);
            const sight = Math.atan2(y, x);
            const nx = -Math.sin(sight), ny = Math.cos(sight);
            const angularRate = (nx * vx + ny * vy) / range;
            if (t > 0) planar.Predict(2, OneGIntensity);
            if (t === 0)
            {
                planar.OpenAlong(1e4, sight);
                planar.OpenAcross(1e4, sight);
            }
            planar.FixBearing(sight, 1e-9 * range * range, (Alignment_rad * range) ** 2, eObservationChannel.Search);
            planar.FixRange(sight, 1e-6, 0.04, eObservationChannel.Search);
            planar.FixRate(sight, 1e-4, 1, true, angularRate);
            const ellipse = planar.Ellipse(sight);
            expect(ellipse.Across / range).toBeCloseTo(Alignment_rad, 5);
            expect(ellipse.Along).toBeCloseTo(0.2, 4);
        }
    });

    test('bearing-only updates across a 90-degree LOS turn do not rotate an initial range uncertainty', () =>
    {
        // Initial fix at angle 0: huge 100 km range uncertainty along X, tight 1 km bearing uncertainty along Y.
        const planar = new PlanarError();
        planar.OpenAlong(1e-6, 0);
        planar.OpenAcross(1e-6, 0);
        planar.FixRange(0, 100 ** 2, 0, eObservationChannel.Search);
        planar.FixBearing(0, 1 ** 2, 0, eObservationChannel.Search);

        // During a silent coast, looking at the ellipse from sight = 90° keeps the 100 km axis
        // strictly along world X (Across) and the 1 km axis along world Y (Along) — zero rotation.
        const coastOnly = planar.Clone();
        coastOnly.Predict(60, 0);
        const coastEllipse = coastOnly.Ellipse(Math.PI / 2);
        expect(coastEllipse.Axis).toBeCloseTo(Math.PI / 2, 12);
        expect(coastEllipse.Along).toBeCloseTo(1, 1);
        expect(coastEllipse.Across).toBeCloseTo(100, 1);
        expect(Math.sqrt(coastOnly.ProjectedPositionVariance(0))).toBeCloseTo(100, 1);
        expect(Math.sqrt(coastOnly.ProjectedPositionVariance(Math.PI / 2))).toBeCloseTo(1, 1);

        // Even 60 weak 1 Hz bearing-only updates turning 90° cannot rotate the 100 km world-X range
        // uncertainty into world Y (unlike decoupled AxisError.Turn where Δθ²/N → 0 rotated it for free).
        const turning = planar.Clone();
        for (let step = 1; step <= 60; step++)
        {
            const angle = (Math.PI / 2) * (step / 60);
            turning.FixBearing(angle, 1e6 ** 2, 0, eObservationChannel.Infrared);
        }
        expect(Math.sqrt(turning.ProjectedPositionVariance(0))).toBeCloseTo(100, 1);
        expect(Math.sqrt(turning.ProjectedPositionVariance(Math.PI / 2))).toBeCloseTo(1, 1);

        // A tight 90° bearing look measures world X (cutting the 100 km axis down to ~2 km) without widening Y.
        planar.FixBearing(Math.PI / 2, 2 ** 2, 0, eObservationChannel.Infrared);
        expect(Math.sqrt(planar.ProjectedPositionVariance(0))).toBeCloseTo(2, 1);
        expect(Math.sqrt(planar.ProjectedPositionVariance(Math.PI / 2))).toBeCloseTo(1, 1);
    });

    test('MarkOffset is C-infinity smooth across an isotropic circle with zero eigenvector jump', () =>
    {
        const worldDir = { x: Math.cos(0.7), y: Math.sin(0.7) };
        let previous: { x: number; y: number } | undefined;
        // Sweep across p_xx === p_yy where an eigenvector basis flips discontinuously by 45 degrees.
        for (let i = -20; i <= 20; i++)
        {
            const planar = new PlanarError();
            planar.FixRange(0, 100 + i * 0.25, 0, eObservationChannel.Search);
            planar.FixBearing(0, 100 - i * 0.25, 0, eObservationChannel.Search);
            const offset = planar.MarkOffset(worldDir, 2);
            const el = planar.Ellipse(0);
            const c = Math.cos(el.Axis), s = Math.sin(el.Axis);
            const u = c * offset.x + s * offset.y;
            const v = -s * offset.x + c * offset.y;
            expect(Math.hypot(u / el.Along, v / el.Across)).toBeCloseTo(2, 10);
            if (previous) expect(Math.hypot(offset.x - previous.x, offset.y - previous.y)).toBeLessThan(0.05);
            previous = offset;
        }
    });

    test('two independent channels fuse below a single radar boresight floor regardless of update order', () =>
    {
        const specs: Partial<Record<eObservationChannel, { noise: number; own: number }>> = {
            [eObservationChannel.Search]: { noise: 4, own: 9 },
            [eObservationChannel.Infrared]: { noise: 2, own: 1 },
        };
        const run = (order: [eObservationChannel, eObservationChannel]) =>
        {
            const planar = new PlanarError();
            for (const channel of order)
            {
                const spec = specs[channel]!;
                planar.FixBearing(0.4, spec.noise, spec.own, channel);
            }
            return {
                axis: wrapAngle(planar.Ellipse(0.4).Axis),
                across: planar.Ellipse(0.4).Across,
            };
        };
        const ab = run([eObservationChannel.Search, eObservationChannel.Infrared]);
        const ba = run([eObservationChannel.Infrared, eObservationChannel.Search]);
        expect(ab.across).toBeLessThan(Math.sqrt(9));
        expect(ab.across).toBeCloseTo(ba.across, 12);
        expect(ab.axis).toBeCloseTo(ba.axis, 12);
    });

    test('VelocityOffset is C-infinity smooth, zero until both velocity axes are finite, and bounded strictly by velocitySigma', () =>
    {
        const planar = new PlanarError();
        expect(planar.VelocityOffset({ x: 1, y: 0 }, Math.SQRT1_2)).toEqual({ x: 0, y: 0 });
        planar.OpenAlong(0.001, 0);
        // Only radial velocity finite: still returns zero until both velocity axes exist.
        expect(planar.VelocityOffset({ x: 1, y: 0 }, Math.SQRT1_2)).toEqual({ x: 0, y: 0 });
        planar.OpenAcross(0.64, 0);
        const speedSigma = Math.sqrt(planar.SpeedVariance);
        for (let deg = 0; deg < 360; deg += 5)
        {
            const a = deg * Math.PI / 180;
            const offset = planar.VelocityOffset({ x: Math.cos(a), y: Math.sin(a) }, Math.SQRT1_2);
            expect(Math.hypot(offset.x, offset.y)).toBeLessThan(speedSigma);
        }
        // Smooth sweep across an isotropic circle with zero eigenvector jump.
        const dir = { x: Math.cos(0.7), y: Math.sin(0.7) };
        let previous: { x: number; y: number } | undefined;
        for (let i = -20; i <= 20; i++)
        {
            const iso = new PlanarError();
            iso.OpenAlong(1 + i * 0.01, 0);
            iso.OpenAcross(1 - i * 0.01, 0);
            const v = iso.VelocityOffset(dir, Math.SQRT1_2);
            if (previous) expect(Math.hypot(v.x - previous.x, v.y - previous.y)).toBeLessThan(0.01);
            previous = v;
        }
        planar.Exact();
        expect(planar.VelocityOffset({ x: 1, y: 0 }, Math.SQRT1_2)).toEqual({ x: 0, y: 0 });
    });
});
