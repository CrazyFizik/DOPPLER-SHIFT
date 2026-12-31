import { expect, test } from 'vitest';
import { eBridgeStation } from '../src/ui/enums';
import { ContactRows } from '../src/ui/models/ContactRows';
import { eCategory, eStandardIdentity, eTrackMode, eTrackSource, eTrackStatus } from '../src/sim/sensors/enums';
import { eSide } from '../src/sim/ship/enums';
import { createSpaceShip, PlayerHelm } from '../src/sim/ship/spaceShip';
import { shipView, type TrackView } from '../src/sim/ship/view';

const view = shipView(createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm()));

function contact(number: number, range: number, identity: eStandardIdentity, more: Partial<TrackView> = {}): TrackView
{
    return {
        number, reference: 100 + number, status: eTrackStatus.Confirmed, mode: eTrackMode.Tracking, identity,
        pos: { x: view.own.pos.x + range, y: view.own.pos.y }, vel: { x: 0, y: 0 }, radial: 0, bearing: 0,
        origin: { ...view.own.pos }, errAlong: 1, errCross: 1, age: 0, uncertainty: 1, mature: false,
        sources: [eTrackSource.Radar], ...more,
    };
}
const numbers = (tracks: TrackView[], ...rest: [eBridgeStation?, boolean?, { kind: 'track'; number: number }?]) =>
    ContactRows.Read({ ...view, tracks }, ...rest).map(row => row.selection.number);

const scene = (step: number) => [
    contact(9, 500, eStandardIdentity.Friend),
    contact(8, 7_000 - 400 * step, eStandardIdentity.Hostile),
    contact(3, 6_000 + 300 * step, eStandardIdentity.Unknown),
    contact(5, 5_000 + 500 * step, eStandardIdentity.Hostile),
    contact(4, 100, eStandardIdentity.Neutral),
    contact(2, 9_000 - 900 * step, eStandardIdentity.Unknown),
];

test('contacts stand by group and by number, however their ranges change', () =>
{
    for (const station of [eBridgeStation.Navigation, eBridgeStation.Weapon])
        for (let step = 0; step < 10; step++)
            expect(numbers(scene(step), station)).toEqual([5, 8, 2, 3, 4, 9]);
});

test('a new contact joins the end of its group and a changed affiliation moves only its own row', () =>
{
    const joined = [...scene(0), contact(11, 50, eStandardIdentity.Hostile)];
    expect(numbers(joined)).toEqual([5, 8, 11, 2, 3, 4, 9]);
    const revealed = joined.map(track => track.number === 3 ? { ...track, identity: eStandardIdentity.Suspect } : track);
    expect(numbers(revealed)).toEqual([3, 5, 8, 11, 2, 4, 9]);
});

test('VE hides lost contacts and inert bodies but never the selected contact', () =>
{
    const lost = contact(6, 3_000, eStandardIdentity.Hostile, { status: eTrackStatus.Lost, mode: eTrackMode.Lost });
    const rock = contact(7, 2_000, eStandardIdentity.Unknown, { inert: true, category: eCategory.Rock });
    const tracks = [...scene(0), lost, rock];
    expect(numbers(tracks, eBridgeStation.Navigation, true)).toEqual([5, 8, 2, 3, 4, 9]);
    expect(numbers(tracks, eBridgeStation.Navigation, true, { kind: 'track', number: 6 })).toEqual([5, 8, 2, 3, 4, 9, 6]);
    expect(numbers(tracks, eBridgeStation.Navigation)).toContain(7);
    expect(numbers(tracks, eBridgeStation.Navigation).at(-1)).toBe(6);
});
