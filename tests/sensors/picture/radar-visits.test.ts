import { expect, test } from 'vitest';
import { eObservationChannel, eSearchStage, eTrackMode, eTrackStatus } from '../../../src/sim/sensors/enums';
import { fix, frame, OWN, point } from '../contacts/sample-looks';
import { createPicture } from './fixture';

function watch()
{
    const picture = createPicture(41);
    const state = point(4_205);
    let time = 0;
    function visit(search?: boolean, directed?: boolean, errCross = .01)
    {
        time += 10;
        const log = frame(time, 10);
        for (const [channel, detected] of [[eObservationChannel.Search, search], [eObservationChannel.FireControl, directed]] as const)
        {
            if (detected) fix(log, 2, state, { lock: channel === eObservationChannel.FireControl ? true : undefined, errAlong: .01, errCross });
            if (detected === false) log.Miss(channel, 2, 0, 0);
        }
        picture.Integrate(log.Looks, time, OWN, () => state);
        return picture.Contacts[0];
    }
    return { picture, visit };
}

test('three consecutive broad returns earn range, a precise follow-up earns course', () =>
{
    const { picture, visit } = watch();
    for (const result of [true, true, false, true, true])
    {
        const contact = visit(result, undefined, 400);
        expect(contact.Mode).toBe(eTrackMode.Tentative);
        expect(picture.Records).toHaveLength(0);
        if (result) expect(contact.SearchStage).toBe(eSearchStage.Search);
    }
    expect(visit(true, undefined, 400).Mode).toBe(eTrackMode.Acquiring);
    expect(picture.Records[0].searchStage).toBe(eSearchStage.RangeWhileSearch);
    expect(visit().Mode).toBe(eTrackMode.Acquiring);
    expect(visit(true).Mode).toBe(eTrackMode.Tracking);
    expect(picture.Records[0].searchStage).toBe(eSearchStage.TrackWhileScan);
});

test('independent receiver histories count visits, hold two misses and return on one hit after three', () =>
{
    const { picture, visit } = watch();
    visit(true, true);
    visit(true, false);
    const row = visit(true, true);
    const search = row.Holds.get(eObservationChannel.Search)!;
    expect(row.Holds.get(eObservationChannel.FireControl)?.Held).toBe(false);
    expect(search.Held).toBe(true);
    const number = picture.Records[0].number;
    visit(false);
    const initialError = picture.Records[0].gateError;
    visit(false);
    expect(search.Held).toBe(true);
    expect(picture.Records[0].gateError).toBeGreaterThan(initialError);
    visit(false);
    expect(search.Held).toBe(false);
    // The set has held this echo before. One detection is enough to hold it again.
    visit(true);
    expect(search.Held).toBe(true);
    expect(picture.Contacts[0].Status).toBe(eTrackStatus.Confirmed);
    expect(picture.Records[0].number).toBe(number);
});

test('an isolated skipped sweep neither votes nor discards an unfinished run', () =>
{
    const { visit } = watch();
    visit(true);
    visit();
    expect(visit(true).Mode).toBe(eTrackMode.Tentative);
    expect(visit(true).Mode).toBe(eTrackMode.Acquiring);
    expect(visit(true).Mode).toBe(eTrackMode.Tracking);
    visit();
    expect(visit(false).Status).toBe(eTrackStatus.Confirmed);
});

test('a fractional scan keeps its second scheduled pass on the one-second clock', () =>
{
    const picture = createPicture(41);
    const state = point(4_205);
    // 10.4 s per sweep. The first tick seeing sweep four is t=42, 21 s after sweep two.
    for (let time = 0; time <= 64; time++)
    {
        const log = frame(time, 10.4);
        if ([0, 11, 21, 42].includes(time)) fix(log, 2, state);
        picture.Integrate(log.Looks, time, OWN, () => state);
        if (time >= 21 && time < 42) expect(picture.Records.length, 'tick ' + time).toBe(1);
    }
    expect(picture.Contacts[0].Holds.get(eObservationChannel.Search)?.Held).toBe(true);
});

test('a set that has stopped looking starts a new watch, with three detections', () =>
{
    const { picture, visit } = watch();
    for (let i = 0; i < 4; i++) visit(true);
    const { number } = picture.Records[0];
    const search = picture.Contacts[0].Holds.get(eObservationChannel.Search)!;
    // Ordinary time between revisits gives no votes. After three turns nobody is looking any more.
    for (let i = 0; i < 3; i++) { visit(); expect(search.Held).toBe(true); }
    visit();
    expect(search.Held).toBe(false);
    for (const held of [false, false, true])
    {
        visit(true);
        expect(search.Held).toBe(held);
    }
    expect(picture.Records[0].number).toBe(number);
});

test('duplicate returns in the same visit cannot confirm an echo and ticks in between do not vote', () =>
{
    const { picture, visit } = watch();
    const log = frame(0, 10);
    const state = point(4_205);
    for (let i = 0; i < 3; i++) fix(log, 2, state);
    log.Miss(eObservationChannel.Search, 2, 10, 0);
    picture.Integrate(log.Looks, 0, OWN, () => state);
    for (let t = 1; t < 10; t++) picture.Integrate([], t, OWN, () => state);
    expect(visit(true).Mode).toBe(eTrackMode.Tentative);
    expect(visit(true).Mode).toBe(eTrackMode.Acquiring);
    expect(visit(true).Mode).toBe(eTrackMode.Tracking);
});
