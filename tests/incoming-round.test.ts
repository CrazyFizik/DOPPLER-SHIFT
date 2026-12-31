import { describe, expect, test } from 'vitest';
import { IncomingRound } from '../src/game/IncomingRound';
import { drawTracks } from '../src/render/tracks';
import { ChartCaptions } from '../src/render/ChartCaptions';
import { ContactLabelLayout } from '../src/render/ContactLabelLayout';
import { eCaption } from '../src/game/enums';
import { eCategory, eStandardIdentity, eTrackMode, eTrackSource, eTrackStatus } from '../src/sim/sensors/enums';
import { shipView, type TrackView } from '../src/sim/ship/view';
import { duel } from './fixtures/sensors';

const camera = { center: { x: 0, y: 0 }, kmPerPx: 1, widthPx: 800, heightPx: 600, followOffset: null };
const view = () =>
{
    const seen = shipView(duel().player, null);
    return { ...seen, own: { ...seen.own, pos: { x: 0, y: 0 }, vel: { x: 0, y: 0 } } };
};
const round = (number: number, x: number, vx: number, rest: Partial<TrackView> = {}): TrackView => ({
    number, pos: { x, y: 0 }, vel: { x: vx, y: 0 }, radial: vx, sources: [eTrackSource.Radar], status: eTrackStatus.Confirmed, mode: eTrackMode.Tracking,
    errAlong: 0, errCross: 0, bearing: 0, origin: { x: 0, y: 0 }, age: 0, uncertainty: 0, velocitySigma: 0.1, mature: true, category: eCategory.Ordnance, ...rest });

describe('the round that arrives first', () =>
{
    const nearest = (...tracks: TrackView[]) => IncomingRound.Nearest({ ...view(), tracks });

    test('it is the one with the least time to go, not the nearest', () =>
        expect(nearest(round(1, 100, -1), round(2, 200, -4))).toBe(2));

    test('a round that opens, a friend’s, a burnt-out one, a lost one and a ship do not count', () =>
        expect(nearest(round(1, 100, 2), round(2, 100, -2, { identity: eStandardIdentity.Friend }), round(3, 100, -2, { inert: true }),
            round(4, 100, -2, { status: eTrackStatus.Lost }), round(5, 100, -2, { category: eCategory.Vessel }), round(6, 100, -2, { pos: null }))).toBeNull());
});

test('a round that flies past gives way to one that comes at us, and is marked while there is no other', () =>
{
    const passing = round(1, 1_000, -3, { vel: { x: -3, y: 3 } }), coming = round(2, 3_000, -6);
    const nearest = (...tracks: TrackView[]) => IncomingRound.Nearest({ ...view(), tracks });
    for (const order of [[passing, coming], [coming, passing]]) expect(nearest(...order)).toBe(2);
    expect(nearest(passing)).toBe(1);
    // A course nobody is sure of can still end here.
    expect(nearest({ ...passing, velocitySigma: 3 }, coming)).toBe(1);
});

test('a round of unknown course points at us, one that nobody holds is a cross', () =>
{
    const draw = (track: TrackView) =>
    {
        const heads: { x: number; y: number }[][] = [];
        let path: { x: number; y: number }[] = [];
        const ctx = new Proxy({ beginPath() { path = []; }, moveTo(x: number, y: number) { path.push({ x, y }); }, lineTo() {},
            fill() { heads.push(path); }, measureText: () => ({ width: 20 }) },
        { get: (target, key) => Reflect.get(target, key) ?? (() => {}) }) as unknown as CanvasRenderingContext2D;
        drawTracks(ctx, camera, { ...view(), tracks: [track] }, null, { echoes: false, vectors: false });
        return heads;
    };
    // It flies away to the right. We are on the left.
    const opening = round(1, 100, 3);
    expect(draw(opening)[0][0].x).toBeGreaterThan(500);
    expect(draw({ ...opening, mode: eTrackMode.Acquiring, mature: false })[0][0].x).toBeLessThan(500);
    expect(draw({ ...opening, mode: eTrackMode.DeadReckoning })).toEqual([]);
});

test('a weapon is a filled arrowhead along its course, and one ring marks the first to arrive', () =>
{
    const heads: { x: number; y: number }[][] = [], rings: { x: number; radius: number }[] = [];
    let path: { x: number; y: number }[] = [];
    const ctx = new Proxy({
        beginPath() { path = []; },
        moveTo(x: number, y: number) { path.push({ x, y }); },
        lineTo(x: number, y: number) { path.push({ x, y }); },
        arc(x: number, _y: number, radius: number) { rings.push({ x, radius }); },
        fill() { heads.push(path); },
        measureText: () => ({ width: 20 }),
    }, { get: (target, key) => Reflect.get(target, key) ?? (() => {}) }) as unknown as CanvasRenderingContext2D;
    const seen = { ...view(), tracks: [round(1, 100, -1), round(2, 200, -4)] };
    drawTracks(ctx, camera, seen, null, { echoes: false, vectors: false });
    expect(heads).toHaveLength(2);
    // The first point of the path is the nose. Both fly to the left.
    for (const [i, x] of [500, 600].entries())
    {
        const nose = heads[i][0];
        expect(nose.x).toBeLessThan(x);
        expect(nose.y).toBeCloseTo(300, 6);
    }
    expect(rings).toHaveLength(1);
    expect(rings[0].x).toBe(600);
});

test('names on the chart never overprint each other: the selected one is written first, one without room is left out', () =>
{
    const written: { text: string; x: number; y: number }[] = [];
    const ctx = new Proxy({ measureText: (text: string) => ({ width: 10 * text.length }), fillText(text: string, x: number, y: number) { written.push({ text, x, y }); } },
        { get: (target, key) => Reflect.get(target, key) ?? (() => {}) }) as unknown as CanvasRenderingContext2D;
    const captions = new ChartCaptions();
    for (let i = 0; i < 8; i++) captions.Add('PLACE ' + i, { x: 400, y: 300 }, 4, 'white', eCaption.Place);
    captions.Add('CHOSEN', { x: 400, y: 300 }, 4, 'white', eCaption.Selected);
    captions.Draw(ctx, new ContactLabelLayout(camera));
    expect(written[0].text).toBe('CHOSEN');
    expect(written.length).toBeGreaterThan(1);
    for (const [i, a] of written.entries()) for (const b of written.slice(i + 1))
        expect(Math.abs(a.y - b.y) >= 15 || a.x + 10 * a.text.length <= b.x || b.x + 10 * b.text.length <= a.x).toBe(true);
});
