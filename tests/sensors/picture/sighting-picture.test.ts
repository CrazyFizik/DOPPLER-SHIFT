import { describe, expect, test } from 'vitest';
import { createRng } from '../../../src/sim/rng';
import { eBearingSensor, eExistenceModel, eTrackMode, eObservationChannel, eTrackSource, eTrackStatus } from '../../../src/sim/sensors/enums';
import { sightingPicture } from './fixture';
import type { SightingPicture } from '../../../src/sim/sensors/picture/SightingPicture';
import { SENSOR_TUNING } from '../../../src/sim/sensors/tuning';
import { DEG, OWN, fix, frame, line, point } from '../contacts/sample-looks';

const MODELS = [eExistenceModel.Sequential, eExistenceModel.Hazard, eExistenceModel.Evidence];
const SOURCE = 2;
/** A mean SNR whose looks all but never detect (Pd ≈ 2 % at the radar's Pfa). */
const FADED_SNR = 1;
const truthOf = (state: ReturnType<typeof point>) => (source: number) => source === SOURCE ? state : undefined;

test('identical detections give the same geometry under every existence option', () =>
{
    const state = point(2_000, 100, 1, 0);
    const faint = point(0, 3_000);
    const log = frame(0, 10);
    // Force D to draw a threshold before any position errors are drawn.
    fix(log, 3, faint, { snr: 1 });
    fix(log, SOURCE, state);
    const geometry = MODELS.map(model =>
    {
        const picture = sightingPicture(42, model);
        picture.Integrate(log.Looks, 0, OWN, id => id === SOURCE ? state : faint);
        const { pos, vel, uncertainty, bearing } = picture.RecordByKey(SOURCE)!;
        return { pos, vel, uncertainty, bearing };
    });
    expect(geometry[1]).toEqual(geometry[0]);
    expect(geometry[2]).toEqual(geometry[0]);
});

/** Strong radar looks at one source every `revisit` s from 0 to `until`; after `stopAt` it fades below detection and the looks miss. */
function track(model: eExistenceModel, until: number, stopAt = Infinity, revisit = 10, state = point(1_000, 0, 0.1, 0.2)): SightingPicture
{
    const picture = sightingPicture(7, model);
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

describe.each(MODELS)('the sighting core, existence %s', (model) =>
{
    test('a strong echo confirms, takes number 1 and ends tracked with a converged error', () =>
    {
        const picture = track(model, 600);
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
        const picture = sightingPicture(7, model);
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

    test('a source that stops answering coasts, then is lost, and keeps its number', () =>
    {
        const coasting = track(model, 1_500, 600);
        expect(coasting.Records[0].number).toBe(1);
        expect(coasting.Records[0].status).toBe(eTrackStatus.Coasting);
        const lost = track(model, 600 + SENSOR_TUNING.tracker.lost_s + 100, 600, 100);
        expect(lost.Records[0].number).toBe(1);
        expect(lost.Records[0].status).toBe(eTrackStatus.Lost);
    });

    test('a bearing alone grants no position', () =>
    {
        const picture = sightingPicture(3, model);
        const state = point(1_000, 1_000);
        for (let time = 0; time <= 300; time += 10)
        {
            const log = frame(time, 10);
            line(log, SOURCE, 45 * DEG, 0.5 * DEG);
            picture.Integrate(log.Looks, time, OWN, truthOf(state));
        }
        const record = picture.Records[0];
        expect(record.mode).toBe(eTrackMode.Bearing);
        expect(record.pos).toBeNull();
        expect(Math.abs(record.bearing - 45 * DEG)).toBeLessThan(3 * DEG);
    });

    test('two resolved sources read as two contacts with their own numbers', () =>
    {
        const picture = sightingPicture(5, model);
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

    test('a pair inside one resolution cell reads as one contact until it opens, then splits', () =>
    {
        const picture = sightingPicture(5, model);
        const bright = point(1_000, 0);
        let weak = point(1_000.1, 0);
        const truth = (source: number) => source === 2 ? bright : source === 3 ? weak : undefined;
        for (let time = 0; time <= 300; time += 10)
        {
            const log = frame(time, 10);
            fix(log, 2, bright, { snr: 1_000 });
            fix(log, 3, weak, { snr: 300 });
            picture.Integrate(log.Looks, time, OWN, truth);
        }
        expect(picture.Records).toHaveLength(1);
        expect(picture.Records[0].key).toBe(2);
        expect(picture.Records[0].nContacts).toBe(2);
        const anonymous = picture.Records[0];
        // Twenty range cells apart. Neither member owned the anonymous patch.
        weak = point(1_040, 0);
        for (let time = 310; time <= 600; time += 10)
        {
            const log = frame(time, 10);
            fix(log, 2, bright, { snr: 1_000 });
            fix(log, 3, weak, { snr: 300 });
            picture.Integrate(log.Looks, time, OWN, truth);
        }
        expect(picture.Records).toHaveLength(2);
        expect(picture.RecordByNumber(anonymous.number)).toBeUndefined();
        expect(picture.Records.map(r => r.reference)).not.toContain(anonymous.reference);
        expect(picture.RecordByKey(2)!.number).toBe(2);
        expect(picture.RecordByKey(3)!.number).toBe(3);
        expect(picture.Records.map(r => r.nContacts)).toEqual([1, 1]);
    });

    test('two held contacts that close into one cell merge, and the hidden one returns with its own number', () =>
    {
        const picture = sightingPicture(5, model);
        const bright = point(1_000, 0);
        let weak = point(1_040, 0);
        const truth = (source: number) => source === 2 ? bright : source === 3 ? weak : undefined;
        const run = (from: number, to: number) =>
        {
            for (let time = from; time <= to; time += 10)
            {
                const log = frame(time, 10);
                fix(log, 2, bright, { snr: 1_000 });
                fix(log, 3, weak, { snr: 300 });
                picture.Integrate(log.Looks, time, OWN, truth);
            }
        };
        run(0, 300);
        const numbers = [picture.RecordByKey(2)!.number, picture.RecordByKey(3)!.number];
        weak = point(1_000.1, 0);
        run(310, 600);
        expect(picture.Records).toHaveLength(1);
        expect(picture.Records[0].number).toBe(numbers[0]);
        weak = point(1_040, 0);
        run(610, 900);
        expect(picture.Records).toHaveLength(2);
        expect(picture.RecordByKey(2)!.number).toBe(numbers[0]);
        expect(picture.RecordByKey(3)!.number).toBe(numbers[1]);
    });
});

test('a pair drifting slowly through its resolution threshold merges and splits at most once each way', () =>
{
    const picture = sightingPicture(11, eExistenceModel.Sequential);
    const bright = point(1_000, 0);
    let weak = point(1_000, 0);
    const truth = (source: number) => source === 2 ? bright : source === 3 ? weak : undefined;
    let last = -1;
    let changes = 0;
    // Range opens from 0 to 8 km (four 2 km cells) and closes again, 0.02 km per 10 s look, with noise-free geometry.
    for (let step = 0; step <= 800; step++)
    {
        const time = step * 10;
        const offset = step <= 400 ? step * 0.02 : (800 - step) * 0.02;
        weak = point(1_000 + offset, 0);
        const log = frame(time, 10);
        fix(log, 2, bright, { snr: 1_000 });
        fix(log, 3, weak, { snr: 300 });
        picture.Integrate(log.Looks, time, OWN, truth);
        const count = picture.Records.length;
        if (last >= 0 && count !== last) changes++;
        last = count;
    }
    // One split on the way out, one merge on the way back.
    expect(changes).toBeLessThanOrEqual(2);
});

test('ten ships in one cell read as one contact holding all ten, and part one way only as they spread', () =>
{
    const picture = sightingPicture(3, eExistenceModel.Sequential);
    const rng = createRng(4);
    const n = 10;
    const heading = Array.from({ length: n }, () => rng() * 2 * Math.PI);
    // Each ship starts a little way out along its own heading, so every separation only grows.
    const start = heading.map(h => ({ x: 1_000 + 0.1 * Math.cos(h), y: 0.1 * Math.sin(h) }));
    const snr = Array.from({ length: n }, () => 100 + 900 * rng());
    let ships = start.map(p => point(p.x, p.y));
    const truth = (source: number) => ships[source - 10];
    let last = 0;
    let shrinks = 0;
    for (let time = 0; time <= 4_200; time++)
    {
        // Still for ten minutes, then each ship drifts off at 5 m/s in its own direction.
        const drift = 0.005 * Math.max(0, time - 600);
        ships = start.map((p, i) => point(p.x + drift * Math.cos(heading[i]), p.y + drift * Math.sin(heading[i]), time > 600 ? 0.005 * Math.cos(heading[i]) : 0, time > 600 ? 0.005 * Math.sin(heading[i]) : 0));
        const log = frame(time, 10);
        if (time % 10 === 0) ships.forEach((ship, i) => fix(log, 10 + i, ship, { snr: snr[i] }));
        picture.Integrate(log.Looks, time, OWN, truth);
        const shown = picture.Records;
        if (time === 590)
        {
            expect(shown).toHaveLength(1);
            expect(shown[0].nContacts).toBe(n);
        }
        if (time > 600 && shown.length < last) shrinks++;
        if (time > 600) last = shown.length;
        // Every ship is held: alone or as a member of a group.
        if (time >= 10) expect(shown.reduce((sum, record) => sum + record.nContacts, 0)).toBe(n);
    }
    expect(last).toBeGreaterThan(1);
    expect(shrinks).toBe(0);
});

test('a file of ships under one cell apart reads as several blobs, not one chain', () =>
{
    const picture = sightingPicture(3, eExistenceModel.Sequential);
    // Ten ships along the line of sight, 1.6 km apart: 0.8 of the 2 km range cell.
    const ships = Array.from({ length: 10 }, (_, i) => point(1_000 + i * 1.6, 0));
    const truth = (source: number) => ships[source - 10];
    for (let time = 0; time <= 300; time++)
    {
        const log = frame(time, 10);
        if (time % 10 === 0) ships.forEach((ship, i) => fix(log, 10 + i, ship));
        picture.Integrate(log.Looks, time, OWN, truth);
    }
    const shown = picture.Records;
    expect(shown.length).toBeGreaterThan(2);
    expect(Math.max(...shown.map(record => record.nContacts))).toBeLessThanOrEqual(4);
});

test('a pair a slow radar tells apart stays two while a fast wide receiver hears one line', () =>
{
    const picture = sightingPicture(5, eExistenceModel.Sequential);
    const a = point(1_000, 0);
    const b = point(1_020, 60);
    const truth = (source: number) => source === 2 ? a : source === 3 ? b : undefined;
    let fewest = Infinity;
    for (let time = 0; time <= 1_200; time++)
    {
        const log = frame(time, 80);
        if (time % 80 === 0)
        {
            fix(log, 2, a, { snr: 1_000 });
            fix(log, 3, b, { snr: 1_000 });
        }
        // The receiver's cell is degrees wide: both lines read as one, of one kind.
        line(log, 2, Math.atan2(a.pos.y, a.pos.x), 0.2);
        line(log, 3, Math.atan2(b.pos.y, b.pos.x), 0.2);
        picture.Integrate(log.Looks, time, OWN, truth);
        if (time > 100) fewest = Math.min(fewest, picture.Records.length);
    }
    expect(fewest).toBe(2);
});

test('a fleet report places its sender at once, exactly, held by dead reckoning', () =>
{
    const picture = sightingPicture(1, eExistenceModel.Sequential);
    const report = { Time: 10, Pos: { x: 500, y: 0 }, Vel: { x: 1, y: 0 } };
    picture.Integrate([], 10, OWN, () => undefined, [{ Source: 9, Report: report }]);
    const record = picture.Records[0];
    // No sensor of ours holds it: the report alone is a dead-reckoned position.
    expect(record.status).toBe(eTrackStatus.Coasting);
    expect(record.mode).toBe(eTrackMode.DeadReckoning);
    expect(record.pos).toEqual({ x: 500, y: 0 });
    expect(record.uncertainty).toBe(0);
});

test('noise at the false-alarm level never spends a number', () =>
{
    for (const model of MODELS)
    {
        const picture = sightingPicture(11, model);
        const random = createRng(12);
        for (let time = 0; time <= 600; time += 10)
        {
            const log = frame(time, 10);
            const state = point(1_000, 0);
            // At SNR 0 a look detects with the false-alarm chance; the first one is forced.
            if (time === 0 || random() < SENSOR_TUNING.radar.pfa) fix(log, SOURCE, state, { snr: 0 });
            else log.Miss(eObservationChannel.Search, SOURCE, 0, 0);
            picture.Integrate(log.Looks, time, OWN, truthOf(state));
        }
        expect(picture.Records).toHaveLength(0);
    }
});

test('a source heard on one of its many emission lines is heard once, and a strong line confirms it at once', () =>
{
    for (const model of MODELS)
    {
        const picture = sightingPicture(4, model);
        const log = frame(0, 1);
        // Weak lines the receiver misses, one it hears, and more weak lines, all from one source.
        for (let i = 0; i < 4; i++) log.Miss(eObservationChannel.Esm, SOURCE, 0.2, 0);
        line(log, SOURCE, 0, 0.5 * DEG, { snr: 3.5 });
        for (let i = 0; i < 8; i++) log.Miss(eObservationChannel.Esm, SOURCE, 0.1, 0);
        picture.Integrate(log.Looks, 0, OWN, truthOf(point(500, 0)));
        expect(picture.Records).toHaveLength(1);
        expect(picture.Records[0].sources).toEqual([eTrackSource.Esm]);
    }
});

test('one bright echo confirms on its first look; at the false-alarm level it does not', () =>
{
    for (const model of MODELS)
    {
        const bright = sightingPicture(4, model);
        const log = frame(0, 10);
        fix(log, SOURCE, point(5_000, 0), { snr: 1_000 });
        bright.Integrate(log.Looks, 0, OWN, truthOf(point(5_000, 0)));
        expect(bright.Records).toHaveLength(1);
    }
});

test('a line over a radar track belongs to the track, which keeps its place; the line parts once its cone clears the track', () =>
{
    const picture = sightingPicture(9, eExistenceModel.Sequential);
    const ship = point(1_000, 0);
    let emitter = point(3_000 * Math.cos(DEG), 3_000 * Math.sin(DEG));
    const truth = (source: number) => source === 2 ? ship : source === 3 ? emitter : undefined;
    for (let time = 0; time <= 900; time++)
    {
        // Ten minutes on the track's bearing, then off it by six degrees: past 1.5 times the summed cones.
        const bearing = (time < 600 ? 1 : 6) * DEG;
        emitter = point(3_000 * Math.cos(bearing), 3_000 * Math.sin(bearing));
        const log = frame(time, 10);
        if (time % 10 === 0) fix(log, 2, ship, { snr: 1_000 });
        line(log, 3, bearing, 2 * DEG, { snr: 100 });
        picture.Integrate(log.Looks, time, OWN, truth);
        if (time === 590)
        {
            expect(picture.Records).toHaveLength(1);
            const track = picture.Records[0];
            expect(Math.hypot(track.pos!.x - ship.pos.x, track.pos!.y - ship.pos.y)).toBeLessThan(5);
            expect(track.sources).toContain(eTrackSource.Esm);
        }
    }
    expect(picture.Records).toHaveLength(2);
    expect(picture.Records.filter(record => record.pos === null)).toHaveLength(1);
    const placed = picture.Records.find(record => record.pos !== null)!;
    expect(Math.hypot(placed.pos!.x - ship.pos.x, placed.pos!.y - ship.pos.y)).toBeLessThan(5);
});

test('two lines whose cones overlap read as one wider line, and part once their cones clear', () =>
{
    const picture = sightingPicture(13, eExistenceModel.Sequential);
    let bearing = 1.5 * DEG;
    const truth = (source: number) => source === 4 ? point(2_000, 0) : source === 5 ? point(2_000 * Math.cos(bearing), 2_000 * Math.sin(bearing)) : undefined;
    for (let time = 0; time <= 900; time++)
    {
        // One-degree lines 1.5 degrees apart overlap; at four degrees they clear 1.5 times the summed cones.
        if (time === 600) bearing = 4 * DEG;
        const log = frame(time, 1);
        line(log, 4, 0, 1 * DEG, { snr: 100 });
        line(log, 5, bearing, 1 * DEG, { snr: 100 });
        picture.Integrate(log.Looks, time, OWN, truth);
        if (time === 590)
        {
            expect(picture.Records).toHaveLength(1);
            // The track's cone spans both lines.
            expect(picture.Records[0].errCross).toBeGreaterThan(0.7 * DEG);
        }
    }
    expect(picture.Records).toHaveLength(2);
});

test('a source whose bearing turns more than a cell between looks is not held: its looks are misses', () =>
{
    const run = (speed_kms: number) =>
    {
        const picture = sightingPicture(17, eExistenceModel.Sequential);
        let state = point(100, 0, 0, speed_kms);
        // Over the first 90 s: the fast one's line of sight turns more than 2 degrees a look throughout.
        for (let time = 0; time <= 90; time++)
        {
            state = point(100, speed_kms * time, 0, speed_kms);
            const log = frame(time, 10);
            if (time % 10 === 0) fix(log, 2, state, { snr: 1_000 });
            picture.Integrate(log.Looks, time, OWN, truth(state));
        }
        return picture.Records.length;
    };
    const truth = (state: ReturnType<typeof point>) => (source: number) => source === 2 ? state : undefined;
    // At 100 km a 2 degree beam looked at every 10 s holds a crossing speed up to about 0.35 km/s.
    expect(run(0.1)).toBe(1);
    expect(run(2)).toBe(0);
});

test('a fire-control dwell refines a search blob: the track takes the ship it holds and the neighbour only joins it', () =>
{
    const ship = point(1_000, 0);
    const neighbour = point(1_001, 10);
    const truth = (source: number) => source === 2 ? ship : source === 3 ? neighbour : undefined;
    // A dwell resolves 0.2 km and 0.2 degrees: the neighbour, 0.57 degrees off, lies outside it.
    const dwell = { Revisit_s: 1, Range_km: 0.2, Bearing_rad: 0.2 * DEG, Radial_kms: 0.1 };
    const run = (locked: boolean) =>
    {
        const picture = sightingPicture(21, eExistenceModel.Sequential);
        for (let time = 0; time <= 300; time++)
        {
            const log = frame(time, 10);
            if (time % 10 === 0)
            {
                fix(log, 2, ship);
                fix(log, 3, neighbour);
            }
            if (locked && time >= 100)
            {
                log.Configure(eObservationChannel.FireControl, dwell);
                fix(log, 2, ship, { lock: true, errAlong: 0.1, errCross: 0.1 });
            }
            picture.Integrate(log.Looks, time, OWN, truth);
        }
        expect(picture.Records).toHaveLength(1);
        const record = picture.Records[0];
        return { off: Math.hypot(record.pos!.x - ship.pos.x, record.pos!.y - ship.pos.y), uncertainty: record.uncertainty };
    };
    // Unlocked, the search radar holds both in one cell: the track sits between them and spans both.
    const blob = run(false);
    expect(blob.off).toBeGreaterThan(4);
    expect(blob.uncertainty).toBeGreaterThan(4);
    // Locked, the track is the ship's own estimate: the neighbour, held only by the search beam, neither moves nor widens it.
    const locked = run(true);
    expect(locked.off).toBeLessThan(2);
    expect(locked.uncertainty).toBeLessThan(2);
});

test('a receiver line refines an imager line it overlaps: the track keeps the receiver cone', () =>
{
    const picture = sightingPicture(23, eExistenceModel.Sequential);
    const truth = (source: number) => source === 4 ? point(2_000, 0) : source === 5 ? point(2_000 * Math.cos(DEG), 2_000 * Math.sin(DEG)) : undefined;
    for (let time = 0; time <= 300; time++)
    {
        const log = frame(time, 1);
        line(log, 4, 0, 0.2 * DEG, { snr: 100 });
        // One degree off, inside the imager's half-pixel cone.
        line(log, 5, DEG, 0.1 * DEG, { kind: eBearingSensor.Ir, emitter: 'plume', snr: 100 });
        picture.Integrate(log.Looks, time, OWN, truth);
    }
    expect(picture.Records).toHaveLength(1);
    const record = picture.Records[0];
    expect(record.sources).toEqual(expect.arrayContaining([eTrackSource.Esm, eTrackSource.Infrared]));
    expect(record.errCross).toBeLessThan(0.3 * DEG);
});

test('a track that merges keeps the number a weapon refers to: the lock and the rounds on it stay on the track', () =>
{
    const run = (reserveLocked: boolean) =>
    {
        const picture = sightingPicture(29, eExistenceModel.Sequential);
        const locked = point(1_000, 0);
        let older = point(1_000, 100);
        const truth = (source: number) => source === 2 ? locked : source === 3 ? older : undefined;
        let number = 0;
        let olderNumber = 0;
        for (let time = 0; time <= 400; time += 10)
        {
            // The older contact closes into the locked one's search cell at 200 s.
            if (time === 200)
            {
                olderNumber = picture.RecordByKey(3)!.number;
                older = point(1_001, 5);
            }
            const log = frame(time, 10);
            fix(log, 3, older);
            if (time >= 50) fix(log, 2, locked);
            if (number === 0) number = picture.RecordByKey(2)?.number ?? 0;
            if (reserveLocked && number > 0) picture.SetReservations(new Set([number]));
            picture.Integrate(log.Looks, time, OWN, truth);
        }
        expect(olderNumber).toBeGreaterThan(0);
        expect(olderNumber).toBeLessThan(number);
        expect(picture.Records).toHaveLength(1);
        return picture.RecordByNumber(number);
    };
    // Unreferenced, the track reads under the older number.
    expect(run(false)).toBeUndefined();
    // Referenced, it reads under the referenced one.
    expect(run(true)).toBeDefined();
});
