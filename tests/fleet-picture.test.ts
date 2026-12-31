/** Enemies that only the fleet has seen: a circle that stands still, and which reports are contacts of ours. */
import { describe, expect, test } from 'vitest';
import type { Observation } from '../src/game/ceres/CeresCommand';
import { Passage } from '../src/game/ceres/Passage';
import { CERES } from '../src/game/ceres/tuning';
import { FleetPicture, type IFleetMark } from '../src/game/FleetPicture';
import { FleetZones } from '../src/render/FleetZones';
import { SHIPS } from '../src/sim/blueprints';
import { eStandardIdentity, eTrackMode, eTrackStatus } from '../src/sim/sensors/enums';
import type { TrackView } from '../src/sim/ship/view';
import { shipView } from '../src/sim/ship/view';
import { duel } from './fixtures/sensors';

const own = shipView(duel().player, null, 0);
/** 20 km for the error of the report and 1,200 km that the enemy can go in 300 s. */
const Reach = 20 + 4 * 300;

const report = (over: Partial<Observation> = {}): Observation => ({ Cause: 1, Source: 13, Track: 6, Point: { x: 9_000, y: 0 }, Time: 0, Strength: 1,
    Lost: false, Call: 'F13', Error: 10, Cruise_kms: 4, ...over });

const contact = (number: number, x: number, over: Partial<TrackView> = {}): TrackView => ({
    number, reference: number, pos: { x, y: 0 }, uncertainty: 30, age: 0, status: eTrackStatus.Confirmed, mode: eTrackMode.Acquiring,
    identity: eStandardIdentity.Unknown, classification: '', activeEmitters: [], ...over }) as unknown as TrackView;

/** Our picture from a place on the way to the reported enemy. */
const seen = (tracks: TrackView[] = [], x = 0): Parameters<FleetPicture['Update']>[0] => ({ identity: own.identity, tracks, own: { pos: { x, y: 0 } } });

describe('a mark stands still until we are there', () =>
{
    test('later reports inside the circle change only its age', () =>
    {
        const picture = new FleetPicture();
        const [first] = picture.Update(seen(), [report()], 0);
        expect(first).toEqual({ At: { x: 9_000, y: 0 }, Radius_km: Reach, Callers: ['F13'], Count: 1, Time: 0 });
        for (let time = 60; time <= 3_600; time += 60)
        {
            const last = 300 * Math.floor(time / 300);
            const [mark, ...rest] = picture.Update(seen(), [report({ Point: { x: 9_000 + 1_100 * Math.sin(time), y: 0 }, Time: last })], time);
            expect(rest).toEqual([]);
            expect(mark).toEqual({ ...first, Time: last });
        }
    });

    test('a lost enemy and a dead link leave it where it is', () =>
    {
        const picture = new FleetPicture();
        const before = picture.Update(seen(), [report()], 0);
        expect(picture.Update(seen(), [report({ Lost: true, Time: 200, Error: 0 })], 200)).toEqual(before);
        expect(picture.Update(seen(), [], 5_000)).toEqual(before);
        // Found again under its number: the same mark with a fresh age.
        expect(picture.Update(seen(), [report({ Point: { x: 9_500, y: 0 }, Time: 5_100 })], 5_100)).toEqual([{ ...before[0], Time: 5_100 }]);
    });

    test('it goes when we have come to the circle and the fleet has lost the enemy, and does not return', () =>
    {
        const picture = new FleetPicture();
        const lost = report({ Lost: true, Time: 200 });
        picture.Update(seen(), [report()], 0);
        expect(picture.Update(seen([], 9_000 - Reach - 1), [lost], 1_000)).toHaveLength(1);
        expect(picture.Update(seen([], 9_000 - Reach + 1), [lost], 1_010)).toEqual([]);
        expect(picture.Update(seen(), [lost], 1_020)).toEqual([]);
    });

    test('it stays around us while the fleet holds an enemy there', () =>
    {
        const picture = new FleetPicture();
        picture.Update(seen(), [report()], 0);
        expect(picture.Update(seen([], 9_000), [report()], 600)).toHaveLength(1);
        // LOST and CONTACT within one interval do not make it blink.
        expect(picture.Update(seen([], 9_000), [report({ Lost: true, Time: 700 })], 700)).toHaveLength(1);
        expect(picture.Update(seen([], 9_000), [report({ Time: 900 })], 900)).toHaveLength(1);
    });

    test('it moves for a report from outside, and once for a better one', () =>
    {
        const picture = new FleetPicture();
        const [rough] = picture.Update(seen(), [report({ Error: 400 })], 0);
        expect(rough.Radius_km).toBe(2_000);
        expect(picture.Update(seen(), [report({ Point: { x: 9_300, y: 0 }, Time: 300 })], 300)).toMatchObject([{ At: { x: 9_300, y: 0 }, Radius_km: Reach }]);
        expect(picture.Update(seen(), [report({ Point: { x: 9_600, y: 0 }, Time: 600 })], 600)).toMatchObject([{ At: { x: 9_300, y: 0 } }]);
        expect(picture.Update(seen(), [report({ Point: { x: 10_600, y: 0 }, Time: 900 })], 900)).toMatchObject([{ At: { x: 10_600, y: 0 } }]);
    });

    test('a group is one mark, also when two ships call it', () =>
    {
        const group = [report(), report({ Track: 7, Point: { x: 9_300, y: 0 } }), report({ Track: 8, Point: { x: 9_000, y: 500 }, Time: 60 })];
        expect(new FleetPicture().Update(seen(), group, 130)).toMatchObject([{ At: { x: 9_000, y: 0 }, Callers: ['F13'], Count: 3, Time: 60 }]);
        const second = report({ Source: 14, Call: 'F14', Track: 2, Point: { x: 9_040, y: 0 } });
        expect(new FleetPicture().Update(seen(), [...group, second], 130)).toMatchObject([{ Callers: ['F13', 'F14'], Count: 3 }]);
        const far = report({ Track: 9, Point: { x: 14_000, y: 0 } });
        expect(new FleetPicture().Update(seen(), [...group, far], 130).map(mark => mark.Count)).toEqual([3, 1]);
    });

    test('the circle holds an unknown ship until the next report: one g over the cruise distance, v = √(a·D)', () =>
    {
        expect(Passage.Unidentified_kms).toBeCloseTo(Math.sqrt(9.80665e-3 * 1_800), 2);
        expect(FleetPicture.Reach_km(report({ Error: 0, Cruise_kms: Passage.Unidentified_kms }))).toBeCloseTo(Passage.Unidentified_kms * CERES.reportInterval);
        // No design flies an order more than one per cent faster, so an unidentified ship is always inside its circle.
        for (const ship of Object.values(SHIPS)) expect(Passage.Ceiling(ship), ship.name).toBeLessThanOrEqual(Passage.Unidentified_kms * 1.01);
    });
});

describe('a report and a contact of ours', () =>
{
    test('are one enemy within three deviations of both errors', () =>
    {
        const gate = 3 * Math.hypot(10, 30);
        expect(new FleetPicture().Update(seen([contact(1, 9_000 + gate - 1)]), [report()], 0)).toEqual([]);
        expect(new FleetPicture().Update(seen([contact(1, 9_000 + gate + 1)]), [report()], 0)).toHaveLength(1);
    });

    test('stay one enemy while we hold the contact, and a weak echo does not make the mark blink', () =>
    {
        const picture = new FleetPicture(), call = report(), datum = { mode: eTrackMode.Datum };
        expect(picture.Update(seen([contact(1, 9_020)]), [call], 0)).toEqual([]);
        expect(picture.Update(seen([contact(1, 12_500)]), [call], 900)).toEqual([]);
        expect(picture.Update(seen([contact(1, 12_500, { ...datum, age: 200 })]), [call], 1_100)).toEqual([]);
        expect(picture.Update(seen([contact(1, 12_600)]), [call], 1_110)).toEqual([]);
        expect(picture.Update(seen([contact(1, 12_600, { ...datum, age: 301 })]), [call], 1_420)).toHaveLength(1);
    });

    test('are one enemy when it can have come from the reported place before we saw it', () =>
    {
        const picture = new FleetPicture(), call = report();
        expect(picture.Update(seen(), [call], 0)).toHaveLength(1);
        expect(picture.Update(seen([contact(1, 9_400)]), [call], 100)).toEqual([]);
        const other = new FleetPicture();
        other.Update(seen(), [call], 0);
        expect(other.Update(seen([contact(1, 9_600)]), [call], 100)).toHaveLength(1);
        // A stranger that was compared once does not become the enemy only because time goes on.
        expect(other.Update(seen([contact(1, 9_600)]), [call], 300)).toHaveLength(1);
    });

    test('pair one to one, the nearest first', () =>
    {
        const near = report(), far = report({ Track: 7, Point: { x: 9_060, y: 0 }, Time: 30 });
        expect(new FleetPicture().Update(seen([contact(1, 9_055)]), [near, far], 30)).toMatchObject([{ Count: 1, Time: 0 }]);
        const second = report({ Source: 14, Call: 'F14', Point: { x: 9_030, y: 0 } });
        expect(new FleetPicture().Update(seen([contact(1, 9_055)]), [far, second], 30)).toEqual([]);
    });

    test('a close group that we hold leaves no mark, whichever contact a report took first', () =>
    {
        const picture = new FleetPicture();
        // The first report is rough and lies nearer to the other ship.
        const rough = report({ Error: 60, Point: { x: 9_130, y: 0 } });
        const group = [contact(1, 9_000), contact(2, 9_200)];
        expect(picture.Update(seen(group), [rough], 0)).toEqual([]);
        expect(picture.Update(seen(group), [rough, report({ Track: 7, Error: 3, Point: { x: 9_210, y: 0 }, Time: 150 })], 150)).toEqual([]);
        // A third enemy that we do not hold is still left over.
        expect(picture.Update(seen(group), [rough, report({ Track: 8, Error: 3, Point: { x: 9_100, y: 40 }, Time: 160 })], 160)).toMatchObject([{ Count: 1 }]);
    });

    test('a false contact that took a report gives it back when it goes', () =>
    {
        const picture = new FleetPicture(), call = report();
        const enemy = contact(1, 9_060), ghost = contact(2, 9_010);
        expect(picture.Update(seen([enemy, ghost]), [call], 0)).toEqual([]);
        expect(picture.Update(seen([enemy]), [call], 30)).toEqual([]);
        expect(picture.Update(seen(), [call], 60)).toHaveLength(1);
    });

    test('a rough report from outside does not move the mark', () =>
    {
        const picture = new FleetPicture();
        const [mark] = picture.Update(seen(), [report()], 0);
        expect(picture.Update(seen(), [report({ Error: 1_249, Point: { x: 11_260, y: 0 }, Time: 600 })], 600)).toEqual([{ ...mark, Time: 600 }]);
    });

    test('a friend, a neutral, a round, a bearing and a first plot are not the enemy, a wreck may be', () =>
    {
        for (const other of [{ identity: eStandardIdentity.Friend }, { identity: eStandardIdentity.Neutral }, { category: 'ORDNANCE' },
            { pos: null }, { status: eTrackStatus.Tentative }, { inert: true }] as Partial<TrackView>[])
            expect(new FleetPicture().Update(seen([contact(1, 9_000, other)]), [report()], 0), JSON.stringify(other)).toHaveLength(1);
        expect(new FleetPicture().Update(seen([contact(1, 9_000, { inert: true, wreck: true })]), [report()], 0)).toEqual([]);
    });
});

test('the caption names the callers, the number of enemies and the age of the newest place', () =>
{
    const mark: IFleetMark = { At: { x: 0, y: 0 }, Radius_km: Reach, Callers: ['F13'], Count: 1, Time: 0 };
    expect(FleetZones.Label(mark, 130)).toBe('F13 2 MIN');
    expect(FleetZones.Label({ ...mark, Callers: ['F13', 'F14'], Count: 3, Time: 60 }, 130)).toBe('F13+F14 ×3 1 MIN');
});
