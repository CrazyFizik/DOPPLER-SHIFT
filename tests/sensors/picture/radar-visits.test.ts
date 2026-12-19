import { expect, test } from 'vitest';
import { eObservationChannel, eSearchStage, eTrackMode, eTrackStatus } from '../../../src/sim/sensors/enums';
import { CONTACT_CORE } from '../../../src/sim/sensors/picture/ContactCore';
import { fix, frame, OWN, point } from '../contacts/sample-looks';
import { sightingPicture } from './fixture';

function watch()
{
    const picture = sightingPicture(41, CONTACT_CORE.Existence);
    const state = point(4_205);
    let time = 0;
    function visit(search?: boolean, directed?: boolean)
    {
        time += 10;
        const log = frame(time, 10);
        for (const [channel, detected] of [[eObservationChannel.Search, search], [eObservationChannel.FireControl, directed]] as const)
        {
            if (detected) fix(log, 2, state, { lock: channel === eObservationChannel.FireControl ? true : undefined, errAlong: .01, errCross: .01 });
            if (detected === false) log.Miss(channel, 2, 0, 0);
        }
        picture.Integrate(log.Looks, time, OWN, () => state);
        return picture.Contacts[0];
    }
    return { picture, visit };
}

test('three consecutive search hits earn range before course, independent of signal strength', () =>
{
    const { picture, visit } = watch();
    for (const result of [true, true, false, true, true])
    {
        const contact = visit(result);
        expect(contact.Mode).toBe(eTrackMode.Tentative);
        expect(picture.Records).toHaveLength(0);
        if (result) expect(contact.SearchStage()).toBe(eSearchStage.Search);
    }
    expect(visit(true).Mode).toBe(eTrackMode.Acquiring);
    expect(picture.Records[0].searchStage).toBe(eSearchStage.RangeWhileSearch);
    expect(visit().Mode).toBe(eTrackMode.Acquiring);
    expect(visit(true).Mode).toBe(eTrackMode.Tracking);
    expect(picture.Records[0].searchStage).toBe(eSearchStage.TrackWhileScan);
});

test('independent receiver histories count visits, hold two misses and need a fresh run after three', () =>
{
    const { picture, visit } = watch();
    visit(true, true);
    visit(true, false);
    const row = visit(true, true);
    const directed = row.Channels.get(eObservationChannel.FireControl)!;
    expect(directed.Confirmed).toBe(false);
    expect(row.Channels.get(eObservationChannel.Search)?.Confirmed).toBe(true);
    visit(true, true);
    visit(true, true);
    expect(directed.Confirmed).toBe(true);
    const number = picture.Records[0].number;
    // Let the last correction settle over its revisit before comparing predictions.
    visit(false, false);
    const initialError = picture.Records[0].gateError;
    visit(false, false);
    expect(directed.Confirmed).toBe(true);
    expect(picture.Records[0].gateError).toBeGreaterThan(initialError);
    expect(visit(false, false).Status).toBe(eTrackStatus.Coasting);
    expect(directed.Confirmed).toBe(false);
    for (const result of [true, false, true, true]) expect(visit(result).Status).toBe(eTrackStatus.Coasting);
    expect(visit(true).Status).toBe(eTrackStatus.Confirmed);
    expect(picture.Records[0].number).toBe(number);
});

test('an isolated skipped sweep neither votes nor discards an unfinished run', () =>
{
    const { visit } = watch();
    visit(true);
    visit();
    expect(visit(true).Mode).toBe(eTrackMode.Tentative);
    expect(visit(true).Mode).toBe(eTrackMode.Acquiring);
    visit();
    expect(visit(false).Status).toBe(eTrackStatus.Confirmed);
});

test('a fractional scan keeps its second scheduled pass on the one-second clock', () =>
{
    const picture = sightingPicture(41, CONTACT_CORE.Existence);
    const state = point(4_205);
    // 10.4 s per sweep. The first tick seeing sweep four is t=42, 21 s after sweep two.
    for (let time = 0; time <= 64; time++)
    {
        const log = frame(time, 10.4);
        if ([0, 11, 21, 42].includes(time)) fix(log, 2, state);
        picture.Integrate(log.Looks, time, OWN, () => state);
        if (time >= 21 && time <= 63) expect(picture.Contacts[0].Status, 'tick ' + time).toBe(eTrackStatus.Confirmed);
    }
    expect(picture.Contacts[0].Status).toBe(eTrackStatus.Coasting);
});

test.each([true, false])('an expired search hold cannot return on the first resumed visit (hit %s)', hit =>
{
    const { picture, visit } = watch();
    for (let i = 0; i < 4; i++) visit(true);
    const number = picture.Records[0].number;
    // The set stops looking. Ordinary time between revisits gives no votes.
    expect(visit().Status).toBe(eTrackStatus.Confirmed);
    expect(visit().Status).toBe(eTrackStatus.Confirmed);
    expect(visit().Status).toBe(eTrackStatus.Coasting);
    expect(visit(hit).Status).toBe(eTrackStatus.Coasting);
    if (!hit) expect(visit(true).Status).toBe(eTrackStatus.Coasting);
    expect(visit(true).Status).toBe(eTrackStatus.Coasting);
    expect(visit(true).Status).toBe(eTrackStatus.Confirmed);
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
});
