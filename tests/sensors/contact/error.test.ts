import { CmsTuning } from '../../../src/sim/sensors/units/CmsTuning';
import { describe, expect, test } from 'vitest';
import { SHIPS } from '../../../src/sim/blueprints';
import { Signature } from '../../../src/sim/sensors/signals/Signature';
import { Detection } from '../../../src/sim/sensors/signals/Detection';
import { Waveform } from '../../../src/sim/sensors/Waveform';
import { RadarEquation } from '../../../src/sim/sensors/radar/RadarEquation';
import { SearchRadar } from '../../../src/sim/sensors/units/SearchRadar';
import { eBearingSensor, eMotionNoiseModel, eObservationChannel, eRangeSensor, eTrackMode, eTrackQualityModel } from '../../../src/sim/sensors/enums';
import type { ContactPicture } from '../../../src/sim/sensors/contact/ContactPicture';
import type { ObservationBuffer } from '../../../src/sim/sensors/ObservationBuffer';
import { Irst } from '../../../src/sim/sensors/units/Irst';
import { MotionEstimate } from '../../../src/sim/sensors/contact/MotionEstimate';
import { TrackQuality } from '../../../src/sim/sensors/contact/TrackQuality';
import { AxisError } from '../../../src/sim/sensors/contact/AxisError';
import { createPicture } from '../picture/fixture';
import { fix, frame, line, OWN, point } from '../contacts/sample-looks';
import { Scene } from './scene';

// What must hold of the error and the quality of a contact, whatever computes them. Only published rows are read.

const Target = point(6_000);
const Turn_s = 16;
/** A search look, noise and own error of the set in km. The noise follows from the cell and the SNR. */
const Snr = 50;
const Noise = { Along: 2 / Math.sqrt(2 * Snr), Cross: 6_000 * 2 * Math.PI / 180 / (1.6 * Math.sqrt(2 * Snr)) };
type Look = (log: ObservationBuffer) => void;
const search = (own = 0): Look => log => fix(log, 2, Target, { snr: Snr, radial: undefined, errRadial: undefined,
    errAlong: Math.hypot(Noise.Along, own), errCross: Math.hypot(Noise.Cross, own) });
const lock: Look = log => fix(log, 2, Target, { lock: true, snr: 5_000, radial: undefined, errRadial: undefined, errAlong: 0.1, errCross: 5 });
const heat: Look = log => line(log, 2, 0, Irst.BearingSigma_rad(20), { kind: eBearingSensor.Ir, snr: 20 });
const miss: Look = log => log.Miss(eObservationChannel.Search, 2, Snr, 0);

/** One pass every turn. The target is a body that only drifts when `still`, so nothing but the looks moves the error. */
function watch(turns: readonly (readonly Look[])[], still = false, turn = Turn_s): ContactPicture
{
    const picture = createPicture(7);
    for (const [i, looks] of turns.entries())
    {
        const log = frame(i * turn, turn);
        for (const look of looks) look(log);
        const row = picture.Contacts[0]?.Publisher.Record;
        if (row && still) row.inert = true;
        picture.Integrate(log.Looks, i * turn, OWN, () => Target);
    }
    return picture;
}
const times = (count: number, ...looks: Look[]): Look[][] => Array.from({ length: count }, () => looks);
const error = (picture: ContactPicture): number => picture.Contacts[0].Estimate.Error;
/** Let time pass without a look. */
function wait(picture: ContactPicture, from: number, seconds: number, step = seconds): ContactPicture
{
    for (let i = 1; i <= Math.round(seconds / step); i++) picture.Integrate([], from + i * step, OWN, () => undefined);
    return picture;
}

describe('the error', () =>
{
    test('a missing revisit cannot initialise an infinite rate or poison the following contact', () =>
    {
        const picture = watch([[search()]], false, 0);
        expect(picture.Contacts).toHaveLength(0);
        for (let i = 1; i <= CmsTuning.Run; i++)
        {
            const log = frame(i * Turn_s, Turn_s);
            search()(log);
            picture.Integrate(log.Looks, i * Turn_s, OWN, () => Target);
        }
        expect(Number.isFinite(error(picture))).toBe(true);
    });

    test('an opening sweep derives its speed errors from the two cells and the revisit, without the calibration offsets', () =>
    {
        for (const turn of [4, 16]) for (const floor of [0, 20])
        {
            // Looks 1..2 stay in TEN without seeding the filter; look 3 is the opening sweep.
            const ten = watch(times(CmsTuning.Run - 1, search(floor)), false, turn).Contacts[0].Estimate;
            expect(ten.Distance).toBe(0);
            expect(ten.RadialVariance).toBe(Infinity);
            const m = watch(times(CmsTuning.Run, search(floor)), false, turn).Contacts[0].Estimate;
            expect(m.RadialVariance).toBeCloseTo(2 * (Noise.Along / turn) ** 2, 12);
            expect(m.AngularRateVariance).toBeCloseTo(2 * (Noise.Cross / 6_000 / turn) ** 2, 15);
            expect(m.Error).toBeCloseTo(m.Worst_km, 9);
            expect(m.Quality).toBe(0);
        }
    });

    test('an opening Doppler measurement supplies the radial component alone', () =>
    {
        const doppler: Look = log => fix(log, 2, Target, { snr: Snr, errAlong: Noise.Along, errCross: Noise.Cross,
            radial: 1, errRadial: 0.04, chance: 0.8 });
        // At p = 0.8, three hits in a row give p^3 = 0.512 >= 0.5 and confirm on look 3.
        const m = watch(times(CmsTuning.Run, doppler)).Contacts[0].Estimate;
        expect(m.RadialVariance).toBeCloseTo(0.04 ** 2 / 0.8, 12);
        expect(m.AngularRateVariance).toBeCloseTo(2 * (Noise.Cross / 6_000 / Turn_s) ** 2 / 0.8, 15);
    });

    test.each([10, Noise.Along])('a passive range with %f km error on the first sweep cannot delay or erase direct Doppler', errAlong =>
    {
        const range: Look = log => fix(log, 2, Target, { kind: eRangeSensor.Passive, snr: Snr, errAlong, errCross: 80 });
        const direct: Look = log => fix(log, 2, Target, { snr: Snr, errAlong: Noise.Along, errCross: Noise.Cross,
            radial: 1, errRadial: 0.04, chance: 0.8 });
        const p = watch(times(CmsTuning.Run, range, direct));
        const m = p.Contacts[0].Estimate;
        expect(m.RadialVariance).toBeCloseTo(0.04 ** 2 / 0.8, 12);
        const split = watch(times(CmsTuning.Run, range));
        const tOpen = (CmsTuning.Run - 1) * Turn_s;
        const log = frame(tOpen, Turn_s);
        direct(log);
        split.Integrate(log.Looks, tOpen, OWN, () => Target);
        expect(split.Contacts[0].Estimate.RadialVariance).toBeCloseTo(m.RadialVariance, 12);
        wait(p, tOpen, Turn_s);
        expect(Number.isFinite(m.Error)).toBe(true);
    });

    test('SearchRadar.MedianRange_km matches the reference SNR across every design hull', () =>
    {
        for (const hull of Object.values(SHIPS))
        {
            const { radar } = hull;
            const sigma = Signature.HullRcs(hull);
            const range = SearchRadar.MedianRange_km(radar, sigma);
            const frame = Waveform.SearchFrame_s(radar.beamWidth_deg, radar.pulsesPerBeam, range);
            const snr = RadarEquation.SearchSnrPerM2(radar, range, frame) * sigma;
            expect(snr).toBeCloseTo(Detection.ReferenceSnr, 9);
        }
    });

    test('a sweep reduces the forecast error throughout its turn, with no separate quality credit', () =>
    {
        const picture = watch(times(4, search(10)));
        const row = picture.Records[0];
        const last = row.lastRange;
        const forecast = picture.Contacts[0].Estimate.Clone();
        for (let t = last + 1; t <= last + Turn_s; t++)
        {
            forecast.Advance(t, OWN, CmsTuning.Acceleration_kms2 / 2);
            picture.Integrate([], t, OWN, () => undefined);
            expect(row.lastRange).toBe(last);
            expect(row.uncertainty).toBeLessThan(forecast.Error);
            expect(row.quality).toBeGreaterThan(forecast.Quality);
        }
    });

    test('the same timed exposures mature at the same pace on both simulation clocks', () =>
    {
        function replay(hz: number)
        {
            const picture = createPicture(7);
            const samples = [];
            for (let i = 0; i <= 16 * Turn_s * hz; i++)
            {
                const t = i / hz;
                if (i % (Turn_s * hz))
                {
                    picture.Integrate([], t, OWN, () => undefined);
                    continue;
                }
                const log = frame(t, Turn_s);
                search(10)(log);
                picture.Integrate(log.Looks, t, OWN, () => Target);
                const row = picture.Records[0];
                if (row) samples.push({ q: row.quality!, mode: row.mode, error: error(picture) });
            }
            return samples;
        }
        const fast = replay(1), fine = replay(60);
        expect(fast.length).toBeGreaterThan(0);
        expect(fine.map(row => row.mode)).toEqual(fast.map(row => row.mode));
        for (const [i, row] of fast.entries())
        {
            expect(fine[i].q).toBeCloseTo(row.q, 2);
            expect(fine[i].error / row.error).toBeCloseTo(1, 2);
        }
    });

    test('a second instrument at birth cannot replace a better estimate of the initial angular rate', () =>
    {
        const sweep = watch([[search(10)]]);
        const mixed = watch([[heat, search(10)]]);
        expect(mixed.Contacts[0].Estimate.AngularRateVariance).toBeLessThanOrEqual(sweep.Contacts[0].Estimate.AngularRateVariance);
    });

    test('looks at a body that only drifts average like one over the root of their number', () =>
    {
        // Two independent errors, place and speed, fitted to N looks: 2(2N − 1)/N(N + 1) of one look.
        const single = Noise.Along ** 2 + Noise.Cross ** 2;
        for (const n of [4, 16, 64])
            expect(error(watch(times(n, search()), true)) ** 2 / single / (2 * (2 * n - 1) / (n * (n + 1)))).toBeCloseTo(1, 0.4);
    });

    test('the own error of a set is never averaged away', () =>
    {
        const own = 20;
        const settled = error(watch(times(400, search(own)), true));
        expect(settled).toBeGreaterThanOrEqual(own * Math.SQRT2 * (1 - 1e-9));
        expect(settled).toBeLessThan(1.1 * own * Math.SQRT2);
        const bearing = watch(times(400, heat), true, 1).Records[0].errCross;
        expect(bearing).toBeGreaterThanOrEqual(Irst.BearingSigma_rad(Infinity) * (1 - 1e-9));
    });

    test('another set never makes it worse, and the order of the sets does not matter', () =>
    {
        const alone = error(watch(times(12, search(10))));
        for (const other of [heat, lock])
        {
            const both = error(watch(times(12, search(10), other)));
            // Passing the point from set to set costs a little of the correlation with the speed.
            expect(both).toBeLessThanOrEqual(alone * 1.01);
            expect(error(watch(times(12, other, search(10))))).toBeCloseTo(both, 9);
        }
    });

    test('a thermal line uses the infrared cell even when frames are independent', () =>
    {
        const estimate = watch(times(10, heat), true, 1).Contacts[0].Estimate;
        const cell = Irst.Cell().Bearing_rad;
        expect(estimate.Quality).toBeCloseTo((1 - estimate.ErrorBearing / cell) / 2, 10);
    });

    test('a weaker bearing cannot erase the motion learned from a long radar baseline', () =>
    {
        function follow(irst: boolean)
        {
            const scene = new Scene([{ Pos: { x: 6000, y: 0 }, Vel: { x: 0, y: 0 }, Ship: 'burevestnik' }], 29);
            scene.Listen({ irst });
            scene.Order({ kind: 'radar', on: true });
            scene.Run(600);
            const estimate = scene.Contact()!.Estimate;
            const variance = estimate.AngularRateVariance;
            scene.Order({ kind: 'radar', on: false });
            scene.Listen({});
            scene.Run(600);
            return { variance, error: estimate.Error };
        }
        const alone = follow(false), mixed = follow(true);
        expect(mixed.variance).toBeLessThan(alone.variance);
        expect(mixed.error).toBeLessThan(alone.error);
    });

    test('a vanishingly weak look leaves the subsequent speed update intact', () =>
    {
        const alone = new AxisError();
        alone.Open(4);
        alone.Fix(1, 1, eObservationChannel.Search);
        alone.Predict(1, 0);
        const mixed = alone.Clone();
        mixed.Fix(1e16, 5, eObservationChannel.Esm);
        for (const axis of [alone, mixed]) axis.Fix(1, 1, eObservationChannel.Search);
        expect(mixed.Speed).toBeCloseTo(alone.Speed, 12);
    });

    test('a miss tells nothing: it equals time without a look', () =>
    {
        const missed = watch([...times(6, search()), [miss], [miss], [miss]]);
        const silent = watch([...times(6, search()), [], [], []]);
        expect(error(missed)).toBeCloseTo(error(silent), 12);
        expect(error(missed)).toBeGreaterThan(error(watch(times(6, search()))));
    });

    test('in silence it only grows, and the size of the step does not matter', () =>
    {
        // The last look is counted until its turn is over. Coast inside E_max(6000 km) (~209 km for a 2° cell).
        const from = 10 * Turn_s;
        const whole = watch([...times(10, search()), []]);
        const start = error(whole);
        const fine = whole.Clone(() => 0.5);
        let last = start;
        for (let i = 1; i <= 6; i++)
        {
            wait(whole, from + (i - 1) * 30, 30);
            expect(error(whole)).toBeGreaterThan(last);
            last = error(whole);
        }
        wait(fine, from, 180, 1 / 4);
        expect(error(fine)).toBeCloseTo(last, 6);
    });

    test('an exact place widens in silence by the 1 g ballistic cone', () =>
    {
        const sigma = CmsTuning.Acceleration_kms2 / 2;
        for (const seconds of [600, 1_200, 1_800])
        {
            const picture = createPicture(3);
            const far = point(60_000);
            picture.Integrate([], 0, OWN, () => undefined, [{ Source: 2, Report: { Time: 0, Pos: far.pos, Vel: far.vel } }]);
            const lost = error(wait(picture, 0, seconds));
            // Two independent axes each carry 0.5 * sigma * t^2, giving RMS error sigma * t^2 / sqrt(2).
            expect(lost).toBeCloseTo(sigma * seconds ** 2 / Math.SQRT2, 9);
        }
    });

    test('it belongs to the target: after a lock silence approaches the same acceleration law as after a search', () =>
    {
        const slope = (looks: Look[]): number =>
        {
            const picture = watch([...times(12, ...looks), []]);
            wait(picture, 12 * Turn_s, 100);
            const v1 = Math.sqrt(picture.Contacts[0].Estimate.SpeedVariance);
            wait(picture, 12 * Turn_s + 100, 500);
            const v2 = Math.sqrt(picture.Contacts[0].Estimate.SpeedVariance);
            return (v2 - v1) / 500;
        };
        const sigma = CmsTuning.Acceleration_kms2 / 2;
        expect(slope([search(), lock])).toBeCloseTo(sigma, 4);
        expect(slope([search()])).toBeCloseTo(sigma, 4);
    });

    test('a line watched for a moment tells no speed across once the range is known, a long watch does', () =>
    {
        const speed = (seconds: number): number =>
        {
            const picture = createPicture(7);
            for (let t = 0; t <= seconds; t++)
            {
                const log = frame(t);
                line(log, 2, 0, Irst.BearingSigma_rad(20), { kind: eBearingSensor.Ir, snr: 20 });
                if (t > seconds - CmsTuning.Run) fix(log, 2, Target, { snr: Snr, errAlong: Noise.Along, errCross: Noise.Cross });
                picture.Integrate(log.Looks, t, OWN, () => Target);
            }
            return Math.sqrt(picture.Contacts[0].Estimate.SpeedVariance);
        };
        expect(speed(3)).toBeGreaterThan(Noise.Along / Turn_s);
        expect(speed(600)).toBeLessThan(speed(3));
    });

    test('rock, debris and a decoy known for what they are do not manoeuvre', () =>
    {
        const ship = watch(times(20, search()));
        const rock = watch([...times(20, search()), []], true);
        expect(error(rock)).toBeLessThan(error(ship));
        const before = rock.Contacts[0].Estimate.SpeedVariance;
        wait(rock, 20 * Turn_s, 600);
        expect(rock.Contacts[0].Estimate.SpeedVariance).toBeCloseTo(before, 12);
    });
});

/** A corvette in the open under the search radar of a hull, `seconds` after the start. */
function look(own: 'swift' | 'burevestnik' | 'sentinel', distance: number, seconds = 900): Scene
{
    const scene = new Scene([{ Pos: { x: 0, y: distance }, Vel: { x: 0.2, y: 0 }, Ship: 'pike' }], 2, own);
    scene.Order({ kind: 'radar', on: true });
    scene.Order({ kind: 'radarRange', km: Math.max(2_000, 1.5 * distance) });
    scene.Run(seconds);
    return scene;
}
const facts = (scene: Scene): number =>
{
    const { categorySure, rankSure, classSure, designSure, hullSure } = scene.Record()!;
    return [categorySure, rankSure, classSure, designSure, hullSure].filter(Boolean).length;
};

describe('track quality', () =>
{
    test('an exact direction with unknown range accounts for one of two coordinates', () =>
    {
        const cell = Irst.Cell().BearingLimit_rad!;
        expect(TrackQuality.Bearing(0, cell)).toBe(0.5);
        expect(TrackQuality.Bearing(cell / 2, cell)).toBe(0.25);
        expect(TrackQuality.Bearing(cell, cell)).toBe(0);
        expect(TrackQuality.Bearing(0, 0)).toBe(0);
    });

    test('repeated looks that leave the ellipse unchanged buy no additional quality', () =>
    {
        // The same calibration-limited position with negligible independent noise on a drifting body.
        // Look 3 opens at the cell ceiling (TQ = 0); look 4 settles onto the calibration floor and stays fixed.
        const calibrated: Look = log => fix(log, 2, Target, { snr: 1e30, chance: 1,
            radial: undefined, errRadial: undefined, errAlong: 3, errCross: 4 });
        const birth = watch(times(3, calibrated), true).Records[0];
        expect(birth.quality).toBe(0);
        const first = watch(times(4, calibrated), true).Records[0];
        const later = watch(times(24, calibrated), true).Records[0];
        expect(first.uncertainty).toBeCloseTo(5, 12);
        expect(later.uncertainty).toBeCloseTo(first.uncertainty, 12);
        expect(first.quality).toBeGreaterThan(0);
        expect(later.quality).toBeCloseTo(first.quality!, 12);
    });

    test('LogQuality and LinearQuality share one observer-local contract: 0 at worst, 1 only at exact zero', () =>
    {
        const worst = 10_000;
        expect(TrackQuality.LogQuality(0, worst)).toBe(1);
        expect(TrackQuality.LinearQuality(0, worst)).toBe(1);
        expect(TrackQuality.LogQuality(worst, worst)).toBe(0);
        expect(TrackQuality.LinearQuality(worst, worst)).toBe(0);
        expect(TrackQuality.LogQuality(Infinity, worst)).toBe(0);
        expect(TrackQuality.LinearQuality(Infinity, worst)).toBe(0);
        expect(TrackQuality.LogQuality(10, 0)).toBe(0);
        expect(TrackQuality.LinearQuality(10, 0)).toBe(0);
        // Any real sensor with positive error stays strictly below 1; logarithmic scaling spreads decades evenly.
        const decades = [1_000, 100, 10, 1, 0.1].map(e => TrackQuality.LogQuality(e, worst));
        for (let i = 0; i < decades.length; i++)
        {
            expect(decades[i]).toBeGreaterThan(0);
            expect(decades[i]).toBeLessThan(1);
            if (i > 0) expect(decades[i]).toBeGreaterThan(decades[i - 1]);
        }
        // LinearQuality gives direct proportional credit across the same bounds.
        expect(TrackQuality.LinearQuality(2_500, worst)).toBeCloseTo(0.75, 12);
        expect(TrackQuality.LinearQuality(5_000, worst)).toBeCloseTo(0.5, 12);
        // A fixed physical error represents a sharper angular solution at longer range.
        const error = Math.hypot(0.2, 500 * 0.3 * Math.PI / 180);
        expect(TrackQuality.Point(error, 6_000, 0)).toBeGreaterThan(TrackQuality.Point(error, 500, 0));
    });

    test('a ranged point smoothly bridges an exact point down to any surviving passive bearing at loss', () =>
    {
        const range = 6_000;
        const line = TrackQuality.Bearing(0, Irst.Cell().BearingLimit_rad!);
        const mid = TrackQuality.LogQuality(100, range);
        expect(TrackQuality.Point(0, range, line)).toBe(1);
        expect(TrackQuality.Point(100, range, 0)).toBeCloseTo(mid, 12);
        expect(TrackQuality.Point(100, range, line)).toBeCloseTo(Math.max(mid, line), 12);
        expect(TrackQuality.Point(range, range, line)).toBe(0.5);
        expect(TrackQuality.Point(Infinity, range, line)).toBe(0.5);
        expect(TrackQuality.Point(range, range, 0)).toBe(0);
        expect(TrackQuality.Point(Infinity, range, 0)).toBe(0);
    });

    test('AreaEntropy rewards both ellipse axes, vanishes continuously at circular loss and dispatches cleanly', () =>
    {
        const range = 10_000;
        const cell = Irst.Cell().BearingLimit_rad!;
        // Exact bounds: 1 at exact zero, continuous 0 at circular loss (a = b = R / sqrt(2)).
        expect(TrackQuality.AreaEntropy(0, 0, range, 0)).toBe(1);
        expect(TrackQuality.AreaEntropy(range * Math.SQRT1_2, range * Math.SQRT1_2, range, 0)).toBe(0);
        expect(TrackQuality.AreaEntropy(range * Math.SQRT1_2 * 0.9999, range * Math.SQRT1_2 * 0.9999, range, 0))
            .toBeLessThan(1e-4);
        expect(TrackQuality.AreaEntropy(range, 0, range, 0)).toBe(0);
        expect(TrackQuality.AreaEntropy(Infinity, 10, range, 0)).toBe(0);

        // Anisotropic radar ellipse (sharp range 1 km, wide cross-range 150 km): AreaEntropy exceeds LogHypot.
        const hypot = Math.hypot(1, 150);
        const area = TrackQuality.AreaEntropy(150, 1, range, 0);
        const logH = TrackQuality.Point(hypot, range, 0);
        expect(area).toBeGreaterThan(logH + 0.1);
        // Symmetric in semi-major / semi-minor order (rotation-invariant).
        expect(TrackQuality.AreaEntropy(1, 150, range, 0)).toBeCloseTo(area, 12);

        // LogBearing matches [0, 0.5] endpoints and stays strictly below linear Bearing at moderate error.
        expect(TrackQuality.LogBearing(0, cell)).toBe(0.5);
        expect(TrackQuality.LogBearing(cell, cell)).toBe(0);
        expect(TrackQuality.LogBearing(0, 0)).toBe(0);
        expect(TrackQuality.LogBearing(cell * 0.1, cell)).toBeLessThan(TrackQuality.Bearing(cell * 0.1, cell));

        // Evaluate dispatches every eTrackQualityModel cleanly and MotionEstimate preserves its model across Clone.
        const sample = {
            Ranged: true,
            Error_km: hypot,
            ErrorAlong_km: 1,
            ErrorAcross_km: 150,
            Worst_km: range,
            Bearing_rad: 0.01,
            BearingLimit_rad: cell,
        };
        expect(TrackQuality.Evaluate(sample, eTrackQualityModel.LogHypot))
            .toBeCloseTo(TrackQuality.Point(hypot, range, TrackQuality.Bearing(0.01, cell)), 12);
        expect(TrackQuality.Evaluate(sample, eTrackQualityModel.AreaEntropy))
            .toBeCloseTo(TrackQuality.AreaEntropy(1, 150, range, TrackQuality.LogBearing(0.01, cell)), 12);
        expect(TrackQuality.Evaluate(sample, eTrackQualityModel.LinearHypot))
            .toBeCloseTo(TrackQuality.LinearQuality(hypot, range), 12);

        const estimate = new MotionEstimate(0, OWN, 0, eMotionNoiseModel.DwnaRenewal, eTrackQualityModel.AreaEntropy);
        expect(estimate.QualityModel).toBe(eTrackQualityModel.AreaEntropy);
        expect(estimate.Clone().QualityModel).toBe(eTrackQualityModel.AreaEntropy);
    });

    test('reads the ellipse from the opening cell ceiling, falls in silence and reaches zero at loss', () =>
    {
        const picture = createPicture(7);
        let last = 0;
        for (let i = 0; i < 40; i++)
        {
            const log = frame(i * Turn_s, Turn_s);
            search(5)(log);
            picture.Integrate(log.Looks, i * Turn_s, OWN, () => Target);
            const row = picture.Records[0];
            if (!row) continue;
            const worst = picture.Contacts[0].Estimate.Worst_km;
            expect(row.quality).toBeCloseTo(TrackQuality.LogQuality(row.uncertainty, worst), 12);
            // Where looks and thrust balance, the quality stands still.
            expect(row.quality).toBeGreaterThan(last - 1e-4);
            last = row.quality!;
        }
        for (let time = 41 * Turn_s; ; time += 60)
        {
            picture.Integrate([], time, OWN, () => undefined);
            const { quality, mode } = picture.Records[0];
            expect(quality === 0).toBe(mode === eTrackMode.Lost);
            if (mode === eTrackMode.Lost) break;
            expect(quality).toBeLessThan(last);
            last = quality!;
        }
    });

    test('Worst_km follows the widest confirmed cell dynamically with range and never leaks TEN state', () =>
    {
        const picture = createPicture(7);
        // Two looks in TEN must not populate MotionEstimate, updates or identity evidence.
        for (let i = 0; i < CmsTuning.Run - 1; i++)
        {
            const log = frame(i * Turn_s, Turn_s);
            search()(log);
            picture.Integrate(log.Looks, i * Turn_s, OWN, () => Target);
            const contact = picture.Contacts[0];
            expect(picture.Records).toHaveLength(0);
            expect(contact.RangedUpdates).toBe(0);
            expect(contact.Estimate.Distance).toBe(0);
            expect(contact.Estimate.Worst_km).toBe(0);
            expect(contact.Publisher.Record.rcsLooks).toBeUndefined();
            expect(contact.Publisher.Record.sources).toEqual([]);
        }
        // Third look opens strictly on E_max(R) with TQ = 0; a narrower FCR beam later keeps Search's wider ceiling.
        const openLog = frame(2 * Turn_s, Turn_s);
        search()(openLog);
        picture.Integrate(openLog.Looks, 2 * Turn_s, OWN, () => Target);
        const est = picture.Contacts[0].Estimate;
        const sigma = CmsTuning.Acceleration_kms2 / 2;
        const expectedWorst = (r: number) => Math.min(r, Math.hypot(2, r * 2 * Math.PI / 180, Math.SQRT1_2 * sigma * Turn_s ** 2));
        expect(est.Worst_km).toBeCloseTo(expectedWorst(6_000), 9);
        expect(est.Error).toBeCloseTo(est.Worst_km, 9);
        expect(est.Quality).toBe(0);

        // Moving closer shrinks E_max(R) dynamically; adding a finer FCR cell preserves the wider Search cell.
        const near = point(3_000);
        const nearLog = frame(3 * Turn_s, Turn_s);
        nearLog.Configure(eObservationChannel.FireControl, { Revisit_s: 1, Range_km: 0.3, Bearing_rad: 0.5 * Math.PI / 180, Radial_kms: 0.01 });
        fix(nearLog, 2, near, { lock: true, snr: 5_000, errAlong: 0.1, errCross: 5 });
        picture.Integrate(nearLog.Looks, 3 * Turn_s, OWN, () => near);
        expect(est.Worst_km).toBeCloseTo(expectedWorst(3_000), 9);
        expect(est.Quality).toBeGreaterThan(0);
    });

    test.each([2_000, 4_000])('at %i km a finer radar has the smaller error, the higher quality and never knows less', distance =>
    {
        const [light, medium, fine] = (['swift', 'burevestnik', 'sentinel'] as const).map(own => look(own, distance));
        for (const [coarse, better] of [[light, medium], [medium, fine]])
        {
            expect(better.Record()!.uncertainty).toBeLessThan(coarse.Record()!.uncertainty);
            expect(better.Record()!.quality).toBeGreaterThan(coarse.Record()!.quality!);
            expect(facts(better)).toBeGreaterThanOrEqual(facts(coarse));
        }
    });

    test('the closer the target, the more is known of it, and a lock tells more than a search', () =>
    {
        const search = [8_000, 6_000, 3_600, 1_000].map(distance => look('burevestnik', distance));
        for (let i = 1; i < search.length; i++)
        {
            expect(search[i].Record()!.quality).toBeGreaterThan(search[i - 1].Record()!.quality!);
            expect(facts(search[i])).toBeGreaterThanOrEqual(facts(search[i - 1]));
        }
        expect(facts(search[0])).toBeLessThan(facts(search[3]));
        for (const distance of [6_000, 6_500])
        {
            const locked = look('burevestnik', distance);
            const before = facts(locked);
            locked.Order({ kind: 'fireControl', on: true });
            locked.Order({ kind: 'lock', track: locked.Record()!.number });
            locked.Run(120);
            expect(facts(locked)).toBeGreaterThan(before);
            const record = locked.Record()!;
            expect(record.designSure).toBe(true);
            expect(record.quality! >= CmsTuning.Confirmation.Registration).toBe(distance === 6_000);
            expect(record.hullSure).toBe(distance === 6_000);
        }
    });
});
