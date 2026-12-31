import { CmsTuning } from '../../../src/sim/sensors/units/CmsTuning';
import { describe, expect, test } from 'vitest';
import { eEmitterKind, eTrackSource, eTrackStatus } from '../../../src/sim/sensors/enums';
import { eSide } from '../../../src/sim/ship/enums';
import { iffReply } from '../../../src/sim/ship/registry';
import { createSpaceShip, PlayerHelm } from '../../../src/sim/ship/spaceShip';
import { createPicture } from './fixture';
import { OWN, fix, frame, line, point } from '../contacts/sample-looks';

test('the first RV stays on the observed axis while the plot drifts without a course', () =>
{
    const picture = createPicture(29);
    // A broad angle keeps this fix in ACQ even with an accurate Doppler reading.
    const state = point(6_000, 8_000, -.03, -.04);
    for (const time of [-20, -10, 0])
    {
        const log = frame(time, 10);
        fix(log, 2, state, { errCross: 400, radial: -.05, errRadial: .005 });
        picture.Integrate(log.Looks, time, OWN, () => state);
    }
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
});

test('a known course still updates the estimated RV as a contact passes by', () =>
{
    const picture = createPicture(29);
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
    const make = () => createPicture(12);
    test('a new range cannot renew an old measured RV but a fresh Doppler can', () =>
    {
        const picture = make();
        const ttl = CmsTuning.SourceRecent_s[eTrackSource.Radar];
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

test('a channel holds through three revisits, regardless of silent update spacing', () =>
{
    function coast(rate: number)
    {
        const picture = createPicture(11);
        const state = point(1_000, 0, 1);
        for (let time = 0; time <= 200; time += 10)
        {
            state.pos.x = 1_000 + time;
            const log = frame(time, 10);
            fix(log, 2, state, { radial: 1 });
            picture.Integrate(log.Looks, time, OWN, () => state);
        }
        for (let i = 1; i <= 31 * rate; i++)
        {
            picture.Integrate([], 200 + i / rate, OWN, () => undefined);
            if (i === 30 * rate) expect(picture.Records[0].rangeHeld).toBe(true);
        }
        if (rate === 0) picture.Integrate([], 231, OWN, () => undefined);
        return picture.Records[0].rangeHeld;
    }
    expect([coast(0), coast(1), coast(60)]).toEqual([false, false, false]);
});

test('the transmitted fix precedes the later bearing that carries it, even under a stronger line', () =>
{
    const picture = createPicture(17);
    const source = createSpaceShip(2, { side: eSide.Blue, hullNumber: 12 }, new PlayerHelm());
    const state = point(5_000, 0, 1);
    for (const time of [-120, -60, 0])
    {
        const plot = frame(time, 60);
        fix(plot, 2, state, { radial: 1 });
        picture.Integrate(plot.Looks, time, OWN, () => state);
    }
    expect(picture.Records[0].uncertainty).toBeGreaterThan(0);
    const reply = { Time: 1, Pos: { x: 5_001, y: 0 }, Vel: state.vel, Identity: iffReply(source.identity) };
    const later = frame(2, 60);
    line(later, 2, 0, .01, { emitter: eEmitterKind.Radar, snr: 100 });
    line(later, 2, 0, .01, { emitter: eEmitterKind.Transponder, snr: 20 });
    picture.Integrate(later.Looks, 2, OWN, () => ({ ...point(5_002, 0, 1), reply }));
    expect(picture.Tracks[0].LastReport).toBe(1);
    expect(picture.Records[0].lastRange).toBe(1);
    // The message replaces the point and its error. A second has passed since it was sent.
    expect(picture.BridgeRecords[0].uncertainty).toBeLessThan(0.05);
    expect(Math.abs(picture.BridgeRecords[0].pos!.x - 5_002)).toBeLessThan(0.05);
});
