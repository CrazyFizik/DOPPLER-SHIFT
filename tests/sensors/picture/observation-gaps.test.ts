import { describe, expect, test } from 'vitest';
import { createRng } from '../../../src/sim/rng';
import { eEmitterKind, eExistenceModel, eObservationChannel, eTrackSource, eTrackStatus } from '../../../src/sim/sensors/enums';
import { ErrorProcess, type Density } from '../../../src/sim/sensors/picture/ErrorProcess';
import { eSide } from '../../../src/sim/ship/enums';
import { iffReply } from '../../../src/sim/ship/registry';
import { createSpaceShip, PlayerHelm } from '../../../src/sim/ship/spaceShip';
import { sightingPicture } from './fixture';
import { SENSOR_TUNING } from '../../../src/sim/sensors/tuning';
import { OWN, fix, frame, line, point } from '../contacts/sample-looks';

test('decaying uncertainty has the same covariance after one long prediction or several shorter ones', () =>
{
    const error = new ErrorProcess(createRng(13), 0);
    error.Report(0);
    const noise = (time: number): Density => ({ Along: 1e-5 * Math.exp(-time / 150), Cross: 0, Decay_s: 150 });
    const whole = error.PredictedVariance(900, noise(0));
    expect(whole.Along).toBeCloseTo(877.332684228, 7);
    expect(whole.Cross).toBe(0);
    expect(error.PredictedVariance(1 / 60, noise(0)).Along).toBeCloseTo(1.543167e-11, 16);
    for (const end of [1 / 60, 1, 30, 450, 900]) error.Predict(end, noise(error.Time));
    expect(error.PredictedVariance(900, 0).Along).toBeCloseTo(whole.Along, 9);
    expect(error.VelocitySigma ** 2).toBeCloseTo(.00149628187, 10);
});

test('a manoeuvring contact accumulates uncertainty throughout a silent coast, even beyond 450 seconds', () =>
{
    const picture = sightingPicture(13, eExistenceModel.Sequential);
    const report = (time: number, speed: number) =>
    {
        const state = point(10_000 + speed * time / 2, 0, speed);
        picture.Integrate([], time, OWN, () => undefined, [
            { Source: 2, Report: { Time: time, Pos: state.pos, Vel: state.vel } },
        ]);
    };
    report(0, 0);
    report(10, .01);
    expect(picture.BridgeRecords[0].uncertainty).toBe(0);
    // 1 m/s² over a 10 s revisit, q(0) = 1e−5 km²/s³ on each axis. Integrate exp(−t/150).
    let previous = 0;
    for (const [gap, sigma, speedVariance] of [[150, 4.22330149, .00094818084], [450, 18.18732377, .0014253194],
        [900, 41.88872603, .00149628187], [1800, 90.74689620, .00149999078]])
    {
        picture.Integrate([], 10 + gap, OWN, () => undefined);
        const row = picture.BridgeRecords[0];
        expect(row.gateError).toBeCloseTo(sigma, 6);
        expect(row.velocityVariance).toBeCloseTo(speedVariance, 9);
        expect(row.uncertainty).toBeGreaterThan(previous);
        previous = row.uncertainty;
    }
    report(1811, .01);
    expect(picture.BridgeRecords[0].uncertainty).toBe(0);
});

test.each([.1, 40])('unobserved motion cannot join or part a pair initially %s km apart', gap =>
{
    function replay(hidden: boolean)
    {
        const picture = sightingPicture(11, eExistenceModel.Sequential);
        const pair = [point(1_000), point(1_000 + gap)];
        const log = frame(0, 60);
        fix(log, 2, pair[0]);
        fix(log, 3, pair[1]);
        picture.Integrate(log.Looks, 0, OWN, id => pair[id - 2]);
        expect(picture.Records).toHaveLength(gap < 2 ? 1 : 2);
        // Even a caller that reuses its vectors cannot change an earlier sample.
        if (hidden) pair[1].pos.x = gap < 2 ? 1_040 : 1_000.1;
        let reads = 0;
        const silent = (id: number) => { reads++; return pair[id - 2]; };
        picture.Integrate([], 1, OWN, silent);
        const miss = frame(2, 60);
        miss.Miss(eObservationChannel.Search, 3, 10, 0);
        picture.Integrate(miss.Looks, 2, OWN, silent);
        return { rows: picture.BridgeRecords, records: picture.Records, reads };
    }
    const control = replay(false);
    const changed = replay(true);
    expect(changed.rows).toEqual(control.rows);
    expect(changed.records).toEqual(control.records);
    expect(changed.reads).toBe(0);
});

test('the first RV stays on the observed axis while the plot drifts without a course', () =>
{
    const picture = sightingPicture(29);
    const state = point(600, 800, -.03, -.04);
    const log = frame(0, 10);
    fix(log, 2, state, { radial: -.05, errRadial: .005 });
    picture.Integrate(log.Looks, 0, OWN, () => state);
    const first = picture.BridgeRecords[0];
    const initial = first.radialReading!.value;
    const initialPos = { ...first.pos! };
    expect(first.motionKnown).toBe(false);
    expect(first.radialReading?.estimated).toBe(false);
    expect(initial).toBeLessThan(0);
    for (const time of [1 / 60, 1, 4, 9])
    {
        picture.Integrate([], time, OWN, () => undefined);
        const held = picture.BridgeRecords[0];
        expect(held.motionKnown).toBe(false);
        expect(held.pos).not.toEqual(initialPos);
        expect(held.radialReading?.value).toBeCloseTo(initial, 10);
    }
    // The observer's own change of speed is known, even between visits.
    picture.Integrate([], 9.5, point(0, 0, -.06, -.08), () => undefined);
    expect(picture.BridgeRecords[0].radialReading?.value).toBeCloseTo(initial + .1, 10);
});

test('a known course still updates the estimated RV as a contact passes by', () =>
{
    const picture = sightingPicture(29);
    picture.Integrate([], 0, OWN, () => undefined, [
        { Source: 2, Report: { Time: 0, Pos: { x: 100, y: -1 }, Vel: { x: 0, y: 1 } } },
    ]);
    const initial = picture.BridgeRecords[0].radialReading!;
    expect(initial.estimated).toBe(true);
    expect(initial.value).toBeLessThan(0);
    picture.Integrate([], 2, OWN, () => undefined);
    expect(picture.BridgeRecords[0].radialReading?.value).toBeCloseTo(-initial.value, 10);
});

describe('velocity evidence', () =>
{
    const make = () => sightingPicture(12, eExistenceModel.Sequential);
    test('a new range cannot renew an old measured RV but a fresh Doppler can', () =>
    {
        const picture = make();
        const ttl = SENSOR_TUNING.tracker.sourceRecent_s[eTrackSource.Radar];
        const sample = (time: number, doppler: boolean) =>
        {
            const source = point(4_000 + time, 0, 1);
            const log = frame(time, 10);
            fix(log, 2, source, doppler ? { radial: 1 } : { radial: undefined, errRadial: undefined });
            picture.Integrate(log.Looks, time, OWN, () => source);
            return picture.BridgeRecords[0];
        };
        for (let t = 0; t <= 600; t += 10) sample(t, true);
        for (let t = 610; t < 600 + ttl; t += 10) sample(t, false);
        expect(sample(600 + ttl, false).radialReading?.estimated).toBe(false);
        const old = sample(601 + ttl, false);
        expect(old.status).toBe(eTrackStatus.Confirmed);
        expect(old.radialReading?.estimated).toBe(true);
        expect(sample(602 + ttl, true).radialReading?.estimated).toBe(false);
    });
});

test('a channel holds through two revisits, regardless of silent update spacing', () =>
{
    function coast(rate: number)
    {
        const picture = sightingPicture(11);
        const state = point(1_000, 0, 1);
        for (let time = 0; time <= 200; time += 10)
        {
            state.pos.x = 1_000 + time;
            const log = frame(time, 10);
            fix(log, 2, state, { radial: 1 });
            picture.Integrate(log.Looks, time, OWN, () => state);
        }
        for (let i = 1; i <= 21 * rate; i++)
        {
            picture.Integrate([], 200 + i / rate, OWN, () => undefined);
            if (i === 20 * rate) expect(picture.Records[0].status).toBe(eTrackStatus.Confirmed);
        }
        if (rate === 0) picture.Integrate([], 221, OWN, () => undefined);
        return picture.Records[0].status;
    }
    expect([coast(0), coast(1), coast(60)]).toEqual(Array(3).fill(eTrackStatus.Coasting));
});

test('a timed-out position freezes at the end of memory even across a skipped frame', () =>
{
    const limit = SENSOR_TUNING.tracker.lost_s;
    const run = (next: number) =>
    {
        const picture = sightingPicture(17);
        picture.Integrate([], 0, OWN, () => undefined, [
            { Source: 2, Report: { Time: 0, Pos: { x: 1_000, y: 0 }, Vel: { x: 1, y: 0 } } },
        ]);
        picture.Integrate([], next, OWN, () => undefined);
        const row = picture.Records[0];
        return { status: row.status, lostAt: row.lostAt, x: row.pos?.x };
    };
    // A late update announces LOST on that pass, but never extrapolates beyond the deadline.
    for (const delay of [0, 1 / 60, 1, 90])
        expect(run(limit + delay)).toEqual({ status: eTrackStatus.Lost, lostAt: limit + delay, x: 1_000 + limit });
});

test.each([1, 30])('independent reported positions separate an unresolved line after %i seconds', gap =>
{
    const picture = sightingPicture(42);
    const states = [point(1_000), point(2_000)];
    const log = frame(0);
    line(log, 2, 0, .01, { snr: 100 });
    line(log, 3, 0, .01, { snr: 100 });
    picture.Integrate(log.Looks, 0, OWN, id => states[id - 2]);
    expect(picture.Records).toHaveLength(1);
    const anonymous = picture.Records[0].number;
    const reports = states.map((state, index) => ({
        Source: index + 2, Report: { Time: gap, Pos: state.pos, Vel: state.vel },
    }));
    picture.Integrate([], gap, OWN, () => undefined, reports);
    expect(picture.RecordByNumber(anonymous)).toBeUndefined();
    expect(picture.BridgeRecords.map(row => row.pos?.x)).toEqual([1_000, 2_000]);
    picture.Integrate([], gap + 1, OWN, () => undefined);
    expect(picture.BridgeRecords).toHaveLength(2);
});

test('the transmitted fix precedes the later bearing that carries it, even under a stronger line', () =>
{
    const picture = sightingPicture(17);
    const source = createSpaceShip(2, { side: eSide.Blue, hullNumber: 12 }, new PlayerHelm());
    const state = point(5_000, 0, 1);
    const plot = frame(0, 60);
    fix(plot, 2, state, { radial: 1 });
    picture.Integrate(plot.Looks, 0, OWN, () => state);
    expect(picture.Records[0].uncertainty).toBeGreaterThan(0);
    const reply = { Time: 1, Pos: { x: 5_001, y: 0 }, Vel: state.vel, Identity: iffReply(source.identity) };
    const later = frame(2, 60);
    line(later, 2, 0, .01, { emitter: eEmitterKind.Radar, snr: 100 });
    line(later, 2, 0, .01, { emitter: eEmitterKind.Transponder, snr: 20 });
    picture.Integrate(later.Looks, 2, OWN, () => ({ ...point(5_002, 0, 1), reply }));
    expect(picture.Tracks[0].LastReport).toBe(1);
    expect(picture.Records[0].lastRange).toBe(1);
    expect(picture.BridgeRecords[0].uncertainty).toBe(0);
    expect(picture.BridgeRecords[0].pos?.x).toBeCloseTo(5_002, 8);
});

test.each([1, 5])('a coarser return between reports %i s apart cannot briefly combine two known senders', gap =>
{
    const picture = sightingPicture(42);
    const states = [point(1_000), point(1_000.1)];
    for (const time of [0, gap])
    {
        picture.Integrate([], time, OWN, () => undefined, states.map((state, index) => ({
            Source: index + 2, Report: { Time: time, Pos: state.pos, Vel: state.vel },
        })));
    }
    const numbers = (): number[] => picture.BridgeRecords.map(row => row.number);
    expect(numbers()).toEqual([1, 2]);
    const measure = (time: number): void =>
    {
        const log = frame(time);
        fix(log, 2, states[0]);
        fix(log, 3, states[1]);
        picture.Integrate(log.Looks, time, OWN, id => states[id - 2]);
    };
    const until = gap + Math.max(SENSOR_TUNING.iff.burst_s, gap);
    measure(gap + .5);
    expect(numbers()).toEqual([1, 2]);
    measure(until);
    expect(numbers()).toEqual([1, 2]);
    // Once reports stop, the two coarser measurements alone cannot resolve the pair.
    measure(until + 1 / 60);
    expect(picture.BridgeRecords).toHaveLength(1);
    expect(picture.BridgeRecords[0].nContacts).toBe(2);
});
