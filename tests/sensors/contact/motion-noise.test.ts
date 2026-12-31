import { describe, expect, test } from 'vitest';
import { AxisError } from '../../../src/sim/sensors/contact/AxisError';
import { MotionEstimate } from '../../../src/sim/sensors/contact/MotionEstimate';
import { MotionNoise } from '../../../src/sim/sensors/contact/MotionNoise';
import { PlanarError } from '../../../src/sim/sensors/contact/PlanarError';
import { SensorHistory } from '../../../src/sim/sensors/contact/SensorHistory';
import { eBearingSensor, eMotionNoiseModel, eObservationChannel } from '../../../src/sim/sensors/enums';
import { CmsTuning } from '../../../src/sim/sensors/units/CmsTuning';
import { Irst } from '../../../src/sim/sensors/units/Irst';
import { fix, frame, line, OWN, point } from '../contacts/sample-looks';

const Sigma = CmsTuning.Acceleration_kms2 / 2;
const Target = point(6_000);
const AllModels = [eMotionNoiseModel.DwnaRenewal, eMotionNoiseModel.Persistent, eMotionNoiseModel.CwnaRevisit] as const;

/** Run one MotionEstimate with periodic radar looks (and optional 1 Hz IRST) on a chosen simulation step. */
function runTrack(
    model: eMotionNoiseModel,
    period_s: number,
    duration_s: number,
    hz: number,
    options: { errAlong?: number; errCross?: number; errRadial?: number; irst?: boolean; silence_s?: number } = {},
): MotionEstimate
{
    const errAlong = options.errAlong ?? 0.5;
    const errCross = options.errCross ?? 10;
    const errRadial = options.errRadial ?? 0.02;
    const estimate = new MotionEstimate(0, OWN, 0.25, model);
    const holds = new Map<eObservationChannel, SensorHistory>();
    const totalTicks = Math.round((duration_s + (options.silence_s ?? 0)) * hz);
    const activeTicks = Math.round(duration_s * hz);
    const periodTicks = Math.round(period_s * hz);

    for (let tick = 0; tick <= totalTicks; tick++)
    {
        const time = tick / hz;
        estimate.Advance(time, OWN, Sigma, holds);
        const log = frame(time, period_s);
        let observed = false;
        if (tick <= activeTicks)
        {
            if (tick % periodTicks === 0)
            {
                fix(log, 2, Target, { snr: 200, errAlong, errCross, radial: 0, errRadial, chance: 1 });
                observed = true;
            }
            if (options.irst && tick % hz === 0)
            {
                line(log, 2, 0, Irst.BearingSigma_rad(30), { kind: eBearingSensor.Ir, snr: 30, chance: 1 });
                observed = true;
            }
        }
        else if (tick === activeTicks + hz)
        {
            for (const hold of holds.values()) hold.Release();
        }
        for (const look of log.Looks)
        {
            let hold = holds.get(look.Channel);
            if (!hold)
            {
                hold = new SensorHistory(look);
                holds.set(look.Channel, hold);
            }
            hold.Detect(look);
        }
        for (const hold of holds.values()) hold.Count(time);
        if (observed)
        {
            estimate.Observe(holds);
            for (const hold of holds.values()) if (hold.Hit) estimate.Apply(hold, Sigma);
        }
        for (const hold of holds.values()) hold.Close();
        if (holds.get(eObservationChannel.Search)?.Held) estimate.Resolve();
    }
    return estimate;
}

describe('single-knob 1 g modular motion-noise models', () =>
{
    test.each(AllModels)('%s is invariant to simulation step size (1 s vs 1/60 s) in tracking and silence', model =>
    {
        const coarse = runTrack(model, 12, 180, 1, { silence_s: 120 });
        const fine = runTrack(model, 12, 180, 60, { silence_s: 120 });
        expect(Number.isFinite(coarse.Error)).toBe(true);
        expect(Number.isFinite(fine.Error)).toBe(true);
        expect(fine.Error / coarse.Error).toBeCloseTo(1, 2);
        expect(fine.SpeedVariance / coarse.SpeedVariance).toBeCloseTo(1, 2);
        expect(fine.ErrorAlong / coarse.ErrorAlong).toBeCloseTo(1, 2);
        expect(fine.ErrorAcross / coarse.ErrorAcross).toBeCloseTo(1, 2);
    });

    test.each([eMotionNoiseModel.DwnaRenewal, eMotionNoiseModel.CwnaRevisit])(
        '%s gives dramatically lower steady-state error for fast FCR cadence (2 s) than slow search (60 s)',
        model =>
        {
            const fast = runTrack(model, 2, 360, 1, { errAlong: 0.2, errCross: 3, errRadial: 0.005 });
            const slow = runTrack(model, 60, 360, 1, { errAlong: 0.2, errCross: 3, errRadial: 0.005 });
            expect(fast.Error).toBeLessThan(slow.Error * 0.4);
            expect(Math.sqrt(fast.SpeedVariance)).toBeLessThan(Math.sqrt(slow.SpeedVariance) * 0.4);
        },
    );

    test.each([eMotionNoiseModel.DwnaRenewal, eMotionNoiseModel.CwnaRevisit])(
        '%s lets a 1 Hz IRST bearing suppress transverse drift between 60 s radar sweeps',
        model =>
        {
            const radarOnly = runTrack(model, 60, 360, 1, { errAlong: 0.5, errCross: 120, errRadial: 0.05 });
            const fused = runTrack(model, 60, 360, 1, { errAlong: 0.5, errCross: 120, errRadial: 0.05, irst: true });
            expect(fused.ErrorAcross).toBeLessThan(radarOnly.ErrorAcross * 0.5);
            expect(fused.Error).toBeLessThan(radarOnly.Error * 0.55);
        },
    );

    test.each(AllModels)('%s obeys the exact 1 g ballistic cone in silence from an exact report', model =>
    {
        const coarse = new MotionEstimate(0, OWN, 0, model);
        const fine = new MotionEstimate(0, OWN, 0, model);
        const report = { Time: 0, Pos: { x: 20_000, y: 0 }, Vel: { x: 0, y: 0 } };
        coarse.Report(report, Sigma, 0);
        fine.Report(report, Sigma, 0);
        coarse.Advance(300, OWN, Sigma);
        for (let t = 1; t <= 300; t++) fine.Advance(t, OWN, Sigma);
        const expected = Sigma * 300 ** 2 / Math.SQRT2;
        expect(coarse.Error).toBeCloseTo(expected, 10);
        expect(fine.Error).toBeCloseTo(expected, 10);
    });

    test('PlanarError.Renew and AxisError.Renew preserve total covariance exactly across arbitrary axes and resets', () =>
    {
        const axis = new AxisError();
        axis.Open(1);
        axis.Fix(4, 1, eObservationChannel.Search);
        axis.PredictConsider(20, Sigma);
        const beforeAxis = { p: axis.Position, d: axis.Drift, v: axis.Speed };
        axis.Renew(0.63);
        expect(axis.Position).toBeCloseTo(beforeAxis.p, 12);
        expect(axis.Drift).toBeCloseTo(beforeAxis.d, 12);
        expect(axis.Speed).toBeCloseTo(beforeAxis.v, 12);
        expect(Math.abs(axis.AccPosition)).toBeGreaterThan(0);

        const planar = new PlanarError();
        planar.OpenAlong(1, 0.3);
        planar.OpenAcross(1, 0.3);
        planar.FixRange(0.3, 4, 0.04, eObservationChannel.Search);
        planar.FixBearing(0.3, 25, 1, eObservationChannel.Search);
        planar.PredictConsider(25, Sigma);
        const beforeP = planar.PositionVariance;
        const beforeV = planar.SpeedVariance;
        const beforeProj = planar.ProjectedPositionVariance(1.1);
        planar.Renew(0.7, 0.8);
        expect(planar.PositionVariance).toBeCloseTo(beforeP, 12);
        expect(planar.SpeedVariance).toBeCloseTo(beforeV, 12);
        expect(planar.ProjectedPositionVariance(1.1)).toBeCloseTo(beforeProj, 12);
    });

    test('PlanarError.PredictConsider preserves closing boresight floor and strict PSD under DWNA renewal', () =>
    {
        const align = 0.3 * Math.PI / 180;
        const planar = new PlanarError();
        planar.OpenAlong(10, 0);
        planar.OpenAcross(10, 0);
        let range = 10_000;
        for (let step = 0; step < 30; step++)
        {
            if (step > 0) planar.PredictConsider(20, Sigma);
            const floor = align * range;
            planar.FixBearing(0, (floor * 0.01) ** 2, floor * floor, eObservationChannel.Search);
            planar.FixRange(0, 1e-4, 0.04, eObservationChannel.Search);
            planar.FixRate(0, 1e-4, 1, true, 0);
            planar.Renew(0, 0.63);
            planar.Renew(Math.PI / 2, 0.63);
            const el = planar.Ellipse(0);
            expect(Number.isFinite(el.Along) && Number.isFinite(el.Across)).toBe(true);
            expect(el.Across).toBeGreaterThanOrEqual(floor * (1 - 1e-9));
            expect(el.Along).toBeGreaterThanOrEqual(0.2 * (1 - 1e-9));
            range = Math.max(1_000, range - 240);
        }
    });

    test('MotionNoise.Exposure matches exact geometric-uniform age moments without Burn_s', () =>
    {
        const base = { Fresh: 1, Bearing: 0, BearingOwn: 0, Range: 0, RangeOwn: 0, Radial: 0 };
        for (const chance of [1, 0.5, 0.25])
        {
            const period = 20;
            const dwna = MotionNoise.Exposure(base, period, chance, 6_000, Sigma, eMotionNoiseModel.DwnaRenewal);
            const a = period * (1 / chance - 0.5);
            const eL2 = 2 * a * a - period * period / 6;
            const eL4 = 24 * a ** 4 - 6 * a * a * period * period + period ** 4 / 5;
            expect(dwna.Radial).toBeCloseTo(Sigma * Sigma * eL2, 12);
            expect(dwna.Bearing).toBeCloseTo(0.25 * Sigma * Sigma * eL4 / (6_000 ** 2), 14);
        }
    });
});
