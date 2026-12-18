import { expect, test } from 'vitest';
import { createRng } from '../../../src/sim/rng';
import { sightingPicture } from './fixture';
import { eEmitterKind, eExistenceModel, eRangeSensor, eTrackMode, eObservationChannel, eTrackStatus } from '../../../src/sim/sensors/enums';
import { LookLog } from '../../../src/sim/sensors/Look';
import { createIrstMemory, esmCell, irCell, stepEsm, stepInfrared } from '../../../src/sim/sensors/passive';
import { RADARS } from '../../../src/sim/sensors/radarBlueprints';
import { esmPowerOf } from '../../../src/sim/sensors/radarEquation';
import { at } from '../../fixtures/sensors';
import { DEG, fix, frame, line, OWN, point } from '../contacts/sample-looks';

const own = at(1, 0, 0);
const radiating = (id: number, x: number, y: number) => at(id, x, y, {
    ir: 1, transmissions: [{ kind: eEmitterKind.Radar, power: esmPowerOf(RADARS.mr25, false),
        params: { carrier_GHz: 9.4, prf_kHz: 1.2, pulse_us: 20 } }],
});

// The IRST resolves two steady plumes within one nominal ESM cell.
test.each([70, 71, 73])('a pair any one channel resolves stays two tracks under ESM and IRST together (picture seed %i)', seed =>
{
    const infrared = createRng(71);
    const esm = createRng(72);
    const memory = createIrstMemory();
    const picture = sightingPicture(seed, eExistenceModel.Sequential);
    const angle = 0.9 * esmCell().Bearing_rad;
    const targets = [radiating(2, 10_000, 0), radiating(3, 10_000 * Math.cos(angle), 10_000 * Math.sin(angle))];
    const established = new Set<number>();
    const changes: number[] = [];
    for (let time = 1; time <= 900; time++)
    {
        const log = new LookLog(time);
        log.Configure(eObservationChannel.Esm, esmCell());
        log.Configure(eObservationChannel.Infrared, irCell());
        stepEsm(own, targets, 1, esm, log);
        stepInfrared(own, targets, 1, infrared, memory, log);
        picture.Integrate(log.Looks, time, own, id => targets.find(target => target.id === id));
        const live = picture.BridgeRecords.filter(record => record.status !== eTrackStatus.Lost);
        if (established.size === 0 && live.length === 2 && live.every(record => record.status === eTrackStatus.Confirmed))
            for (const record of live) established.add(record.number);
        const changed = live.length !== 2 || live.some(record => !established.has(record.number) || record.nContacts !== 1);
        if (live.length > 2 || (established.size > 0 && changed)) changes.push(time);
    }
    const held = picture.Records.filter(record => record.status === eTrackStatus.Confirmed);
    expect(held).toHaveLength(2);
    expect(held.map(record => record.nContacts)).toEqual([1, 1]);
    expect(picture.BridgeRecords.map(record => record.number)).toEqual(held.map(record => record.number));
    expect(established.size).toBe(2);
    expect(changes).toEqual([]);
});

test('overlapping error cones cannot regroup sources that the receiver resolves', () =>
{
    const picture = sightingPicture(71);
    const sources = [point(1_000), point(1_000, 70)];
    const numbers = new Set<number>();
    for (let time = 0; time <= 120; time++)
    {
        const log = frame(time);
        line(log, 2, 0, DEG, { snr: 100 });
        line(log, 3, Math.atan2(70, 1_000), DEG, { snr: 100 });
        picture.Integrate(log.Looks, time, OWN, id => sources[id - 2]);
        expect(picture.Records).toHaveLength(2);
        expect(picture.BridgeRecords).toHaveLength(2);
        expect(picture.BearingOwners.size).toBe(0);
        for (const row of picture.BridgeRecords) numbers.add(row.number);
    }
    expect(numbers.size).toBe(2);
});

test('the one direction of a genuinely unresolved pair is marked on the bridge', () =>
{
    const picture = sightingPicture(71);
    const log = frame(1);
    line(log, 2, 0, DEG, { snr: 100 });
    line(log, 3, 0, DEG, { snr: 100 });
    picture.Integrate(log.Looks, 1, OWN, () => point(1_000));
    expect(picture.BridgeRecords).toHaveLength(1);
    expect(picture.BridgeRecords[0]).toMatchObject({ pos: null, unresolvedBearing: true, nContacts: 2 });
});

test.each([[1_000.1, 1], [7_000, 2]])('a remembered point and a new return at %s km give %s rows', (distance, rows) =>
{
    const picture = sightingPicture(7);
    const near = point(1_000), next = point(distance);
    for (let t = 0; t <= 12; t++)
    {
        const log = frame(t);
        if (t < 9) fix(log, 2, near, { errAlong: 0.05, errCross: 0.05 });
        else line(log, 2, 0, DEG, { snr: 100 });
        if (t === 12) fix(log, 3, next);
        picture.Integrate(log.Looks, t, OWN, id => id === 2 ? near : next);
        if (t === 11) expect(picture.RecordByKey(2)?.mode).toBe(eTrackMode.Passive);
    }
    expect(picture.BridgeRecords).toHaveLength(rows);
    if (rows === 1)
    {
        expect(picture.RecordByKey(2)).toBe(picture.RecordByKey(3));
        expect(picture.BridgeRecords[0].nContacts).toBe(2);
    }
    else
    {
        expect(picture.RecordByKey(2)).toMatchObject({ number: 1, mode: eTrackMode.Passive, lastRange: 8 });
        expect(picture.RecordByKey(2)!.pos!.x).toBeCloseTo(1_000, 0);
        expect(picture.RecordByKey(3)!.pos!.x).toBeGreaterThan(6_900);
    }
});

test.each([true, false])('a coarse cell preserves only independently known positions (first seen apart: %s)', resolved =>
{
    const picture = sightingPicture(7);
    const points = [point(1_000), point(1_030)];
    for (let t = 0; t <= 12; t++)
    {
        const log = frame(t);
        if (!resolved || t >= 9)
            log.Configure(eObservationChannel.Search, { Revisit_s: 1, Range_km: 100, Bearing_rad: DEG, Radial_kms: 1 });
        for (const [i, state] of points.entries()) fix(log, i + 2, state, { errAlong: 0.05, errCross: 0.05 });
        picture.Integrate(log.Looks, t, OWN, id => points[id - 2]);
        expect(picture.BridgeRecords.map(r => r.nContacts)).toEqual(resolved ? [1, 1] : [2]);
    }
});

test('one earlier position cannot resolve a new member inside a shared range cell', () =>
{
    const picture = sightingPicture(7);
    const known = point(1_000);
    for (let t = 0; t <= 12; t++)
    {
        const log = frame(t);
        log.Configure(eObservationChannel.Search, { Revisit_s: 1, Range_km: 100, Bearing_rad: DEG, Radial_kms: 1 });
        const next = point(1_000 + (t < 11 ? 60 : t === 11 ? 120 : 151));
        fix(log, 2, known, { errAlong: 0.05, errCross: 0.05 });
        if (t >= 9) fix(log, 3, next, { errAlong: 0.05, errCross: 0.05 });
        picture.Integrate(log.Looks, t, OWN, id => id === 2 ? known : next);
        if (t < 9) expect(picture.BridgeRecords[0].nContacts).toBe(1);
        else if (t < 12) expect(picture.BridgeRecords.map(r => r.nContacts)).toEqual([2]);
        else expect(picture.BridgeRecords.map(r => r.nContacts)).toEqual([1, 1]);
    }
});

test('an independent finer return cannot replace a known point elsewhere in a coarse cell', () =>
{
    const picture = sightingPicture(7);
    const known = point(1_000);
    const next = point(1_030);
    for (let t = 0; t <= 10; t++)
    {
        const log = frame(t);
        log.Configure(eObservationChannel.Passive, { Revisit_s: 1, Range_km: 100, Bearing_rad: DEG, Radial_kms: Infinity });
        fix(log, 2, known, { kind: eRangeSensor.Passive, errAlong: 0.05, errCross: 0.05 });
        if (t >= 9) fix(log, 3, next);
        picture.Integrate(log.Looks, t, OWN, id => id === 2 ? known : next);
        if (t >= 9) expect(picture.BridgeRecords.map(r => r.nContacts)).toEqual([1, 1]);
    }
});

test('a new range separates a shared bearing from an incompatible remembered point', () =>
{
    const picture = sightingPicture(7);
    const near = point(1_000), far = point(7_000);
    for (let t = 0; t <= 13; t++)
    {
        const log = frame(t);
        if (t < 9) fix(log, 2, near, { errAlong: 0.05, errCross: 0.05 });
        else line(log, 2, 0, DEG, { snr: 100 });
        if (t === 12) line(log, 3, 0, DEG, { snr: 100 });
        if (t === 13) fix(log, 3, far);
        picture.Integrate(log.Looks, t, OWN, id => id === 2 ? near : far);
        if (t === 12) expect(picture.RecordByKey(2)?.nContacts).toBe(2);
    }
    expect(picture.BridgeRecords).toHaveLength(2);
    expect(picture.RecordByKey(2)).toMatchObject({ number: 1, mode: eTrackMode.Passive, lastRange: 8 });
});

test('a current report still places a shared point while its receiver holds only a line', () =>
{
    const picture = sightingPicture(7);
    const known = point(1_000), other = point(1_001);
    for (let t = 0; t <= 2; t++)
    {
        const log = frame(t);
        line(log, 2, 0, DEG, { snr: 100 });
        if (t === 1) fix(log, 3, other, { errAlong: 25, errCross: 25 });
        picture.Integrate(log.Looks, t, OWN, id => id === 2 ? known : other, [
            { Source: 2, Report: { Time: t, Pos: known.pos, Vel: known.vel } },
        ]);
        const row = picture.RecordByKey(2)!;
        expect(row.nContacts).toBe(t === 0 ? 1 : 2);
        expect(row.uncertainty).toBe(0);
        expect(row.pos).toEqual(known.pos);
    }
});

test('a coarse group cannot link two positions resolved by the finer channel', () =>
{
    const picture = sightingPicture(7);
    const points = [point(1_000), point(1_060), point(1_030), point(1_030)];
    for (let t = 0; t <= 2; t++)
    {
        const log = frame(t);
        log.Configure(eObservationChannel.Passive, { Revisit_s: 1, Range_km: 100, Bearing_rad: DEG, Radial_kms: Infinity });
        for (const id of [4, 5]) fix(log, id, points[id - 2], { kind: eRangeSensor.Passive, errAlong: 100 });
        if (t > 0) for (const id of [2, 3]) fix(log, id, points[id - 2]);
        picture.Integrate(log.Looks, t, OWN, id => points[id - 2]);
        if (t === 0) expect(picture.BridgeRecords[0].nContacts).toBe(2);
        else expect(picture.RecordByKey(2)).not.toBe(picture.RecordByKey(3));
    }
    expect(picture.BridgeRecords).toHaveLength(2);
});

test('a past overlap with a different group cannot absorb an unobserved position', () =>
{
    const picture = sightingPicture(7);
    const points = [point(1_000), point(5_000), point(9_000)];
    for (let t = 0; t <= 12; t++)
    {
        const log = frame(t);
        fix(log, 2, points[0]);
        if (t < 9) fix(log, 3, points[1], { errAlong: 0.05, errCross: 0.05 });
        // One line overlaps both points, but only the first row carries it.
        if (t >= 9 && t < 12) line(log, 4, 0, DEG, { snr: 100 });
        if (t === 12) fix(log, 4, points[2]);
        picture.Integrate(log.Looks, t, OWN, id => points[id - 2]);
        if (t === 11)
        {
            expect(picture.RecordByKey(4)).toBe(picture.RecordByKey(2));
            expect(picture.RecordByKey(3)).toMatchObject({ number: 2, status: eTrackStatus.Coasting });
        }
    }
    expect(picture.BridgeRecords).toHaveLength(3);
    expect(picture.RecordByKey(3)).toMatchObject({ number: 2, nContacts: 1, lastRange: 8 });
    expect(picture.RecordByKey(3)!.pos!.x).toBeCloseTo(5_000, 0);
    expect(picture.RecordByKey(4)!.number).not.toBe(2);
});

test.each([4, 11])('a single range resolves a known line until a miss or its next look at %s s', end =>
{
    const picture = sightingPicture(7);
    const near = point(1_000), far = point(7_000);
    for (const t of [0, 1, 1 + 1 / 60, 2, end - 1, end])
    {
        const log = frame(t, 10);
        line(log, 3, 0, DEG, { snr: 100 });
        if (t === 0) fix(log, 2, near);
        if (t === 1) fix(log, 3, far, { snr: 1 });
        if (t === end && end === 4) log.Miss(eObservationChannel.Search, 3, 1, 0);
        picture.Integrate(log.Looks, t, OWN, id => id === 2 ? near : far);
        if (t === 0 || t === end) expect(picture.BridgeRecords).toHaveLength(1);
        else
        {
            expect(picture.BridgeRecords).toHaveLength(2);
            expect(picture.RecordByKey(3)).toMatchObject({ mode: eTrackMode.Bearing, pos: null });
        }
    }
});

test('a line joining and leaving a point cannot change its error or ellipse', () =>
{
    const run = (withLine: boolean) =>
    {
        const picture = sightingPicture(7);
        const source = point(1_000);
        const trace = [];
        for (let t = 0; t <= 8; t++)
        {
            const log = frame(t);
            const error = t === 0 ? 100 : 0.2;
            fix(log, 2, source, { errAlong: error, errCross: error });
            const other = point(2_000, t < 6 ? 0 : 800);
            if (withLine && t >= 4) line(log, 3, Math.atan2(other.pos.y, other.pos.x), DEG, { snr: 100 });
            picture.Integrate(log.Looks, t, OWN, id => id === 2 ? source : other);
            const row = picture.RecordByKey(2)!;
            expect(row.nContacts).toBe(withLine && t >= 4 && t < 6 ? 2 : 1);
            trace.push([row.uncertainty, row.errAlong, row.errCross]);
        }
        return trace;
    };
    expect(run(true)).toEqual(run(false));
});
