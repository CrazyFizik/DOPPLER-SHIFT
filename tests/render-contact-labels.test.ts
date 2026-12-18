import { expect, test } from 'vitest';
import { worldToScreen } from '../src/render/camera';
import { ContactLabelLayout } from '../src/render/ContactLabelLayout';
import { drawPlot } from '../src/render/plot';
import { drawTracks } from '../src/render/tracks';
import { eTrackMode, eTrackSource, eTrackStatus } from '../src/sim/sensors/enums';
import { SENSOR_TUNING } from '../src/sim/sensors/tuning';
import { shipView, type TrackView } from '../src/sim/ship/view';
import { duel } from './fixtures/sensors';

const camera = { center: { x: 0, y: 0 }, widthPx: 400, heightPx: 260, kmPerPx: 1, followOffset: null };

function Track(number: number, x: number, y: number): TrackView
{
    return {
        number, pos: { x: x - 200, y: 130 - y }, vel: { x: 0, y: 0 }, radial: 0,
        sources: [eTrackSource.Radar], status: eTrackStatus.Confirmed, mode: eTrackMode.Tracking,
        errAlong: 0, errCross: 0, bearing: 0, origin: { x: 0, y: 0 }, age: 0, uncertainty: 0, mature: false,
    };
}

function Paint(tracks: TrackView[], selected?: number, options: { top?: number; radius?: number; clock?: boolean; warning?: boolean } = {})
{
    const base = shipView(duel().player, null);
    const view = { ...base, own: { ...base.own, pos: camera.center }, tracks, plots: [], torpedoes: [] };
    if (options.warning) view.rwr = { ...base.rwr, radarSignal: true };
    const text = new Map<string, { x: number; y: number; right: number; bottom: number }>();
    const lines: number[][] = [];
    const symbols: number[][] = [];
    const ink: [string, string, number, number][] = [];
    const ctx = new Proxy({
        globalAlpha: 1,
        measureText(label: string) { return { width: label.length * 7.2 }; },
        lineTo(x: number, y: number) { lines.push([x, y]); },
        rect(x: number, y: number) { symbols.push([x, y]); },
        strokeText(label: string, x: number, y: number)
        {
            ink.push(['outline', label, x, y]);
        },
        fillText(label: string, x: number, y: number)
        {
            ink.push(['fill', label, x, y]);
            if (/^T\d+|^\d+:\d+$/.test(label))
                text.set(label, { x, y: y - 12, right: x + Math.ceil(label.length * 7.2), bottom: y + 3 });
        },
    }, { get: (obj, key) => Reflect.get(obj, key) ?? (() => {}) }) as unknown as CanvasRenderingContext2D;
    if (options.clock || options.warning)
    {
        const path = options.clock ? [{ tick: 0, pos: camera.center }, { tick: 3600, pos: { x: -25, y: 0 } }] : [];
        drawPlot(ctx, camera, view, path, null, null, null, null, undefined, undefined, options.top);
    }
    else
    {
        drawTracks(ctx, camera, view, selected ? { kind: 'track', number: selected } : null,
            { echoes: false, vectors: false, labels: new ContactLabelLayout(camera, options.top, options.radius) });
    }
    return { text, lines, symbols, ink };
}

test('each live caption masks crossing lines just beneath its letters', () =>
{
    const { ink } = Paint([Track(1, 120, 100), Track(2, 145, 85)], 2);
    expect(ink.length).toBeGreaterThan(0);
    for (let i = 0; i < ink.length; i += 2)
    {
        const [kind, label, x, y] = ink[i];
        expect(kind).toBe('outline');
        expect(ink[i + 1]).toEqual(['fill', label, x, y]);
    }
});

test('adjacent contacts keep their positions and each caption stays closest to its owner', () =>
{
    const tracks = [Track(1, 120, 100), Track(2, 145, 85)];
    const { text, symbols } = Paint(tracks);
    expect(text.size).toBe(2);
    expect(text.get('T01')!.right).toBeLessThan(120);
    expect(text.get('T02')!.x).toBeGreaterThan(145);
    expect(symbols).toEqual(expect.arrayContaining([[111.5, 91.5], [136.5, 76.5]]));
    expect(Paint(tracks.reverse()).text).toEqual(text);
});

test('captions avoid the toolbar, plot edges, own ship and invisible owners', () =>
{
    const { text } = Paint([Track(1, 385, 52), Track(2, -12, 80), Track(3, 177, 145)], undefined, { top: 48 });
    expect(text.size).toBe(2);
    expect(text.get('T01')!.right).toBeLessThan(385);
    expect(text.get('T01')!.y).toBeGreaterThan(48);
    expect(text.get('T03')!.right).toBeLessThan(177);
});

test('the outer corners of a caption stay inside the circular scope', () =>
{
    const { text } = Paint([Track(1, 294, 130), Track(2, 350, 130)], 1, { radius: 110 });
    expect(text.size).toBe(1);
    const box = text.get('T01')!;
    for (const x of [box.x, box.right])
        for (const y of [box.y, box.bottom])
            expect(Math.hypot(x - 200, y - 130)).toBeLessThan(110);
});

test('a bracketed contact in a tight cluster gets the first free caption and a leader', () =>
{
    const tracks = [Track(1, 96, 110), Track(2, 144, 110), Track(3, 96, 150), Track(4, 144, 150), Track(5, 120, 130)];
    const { text, lines } = Paint(tracks, 5);
    expect([...text.keys()][0]).toBe('T05');
    const box = text.get('T05')!;
    expect(box.x).toBeGreaterThan(155);
    expect(lines).toContainEqual([box.x, (box.y + box.bottom) / 2]);
    for (const other of [...text.values()].slice(1))
        expect(other.right < box.x || other.x > box.right || other.bottom < box.y || other.y > box.bottom).toBe(true);
});

test('an expired datum no longer obstructs a visible caption', () =>
{
    const expired = { ...Track(2, 145, 85), status: eTrackStatus.Coasting, mode: eTrackMode.Datum, age: SENSOR_TUNING.tracker.lost_s };
    const { text } = Paint([Track(1, 120, 100), expired]);
    expect([...text.keys()]).toEqual(['T01']);
    expect(text.get('T01')!.x).toBeGreaterThan(120);
});

test('a forecast clock next to the ship changes side and yields to contact text', () =>
{
    const clock = Paint([], undefined, { clock: true }).text.get('00:01')!;
    expect(clock.right).toBeLessThan(175);
    const crowded = Paint([Track(1, 150, 130)], undefined, { clock: true }).text;
    expect(crowded.has('T01')).toBe(true);
    expect(crowded.has('00:01')).toBe(false);
});

test('the warning below wrapped controls reserves only its own rectangle', () =>
{
    const { text } = Paint([Track(1, 60, 88), Track(2, 300, 88)], undefined, { warning: true, top: 48 });
    expect(text.get('T01')!.y).toBeGreaterThan(77);
    expect(text.get('T02')!.bottom).toBeLessThan(88);
});

test.each([[145, 216], [250, 76], [255, 81]])('a long selected caption fits the narrow scope arc at %i, %i', (x, y) =>
{
    const owner = { x, y };
    const own = { x: 160, y: 120 };
    const labels = new ContactLabelLayout({ ...camera, widthPx: 320, heightPx: 240 }, 36, 104);
    labels.Reserve(own, 9, false);
    labels.ReserveHeading(own, Math.PI / 4, 19);
    labels.Reserve(owner, 15);
    const box = labels.Place(owner, 15, 66, true)!;
    for (const left of [box.x, box.x + box.w])
        for (const top of [box.y, box.y + box.h])
            expect(Math.hypot(left - own.x, top - own.y)).toBeLessThan(104);
});

test('reprojecting a close selection at changing chart sizes leaves the ship and clock clear', () =>
{
    for (const [widthPx, heightPx] of [[320, 240], [640, 360], [1000, 800], [1500, 1100]])
    {
        for (const width of [4000, 8000, 50000, 8000, 4000])
        {
            const cam = { ...camera, widthPx, heightPx, kmPerPx: width / widthPx };
            const own = worldToScreen(cam, cam.center);
            const owner = worldToScreen(cam, { x: -80, y: -60 });
            const labels = new ContactLabelLayout(cam, 58);
            labels.Reserve(own, 9, false);
            labels.ReserveHeading(own, Math.PI / 4, 21);
            labels.Reserve(owner, 15);
            const box = labels.Place(owner, 15, 66, true)!;
            expect(box.x + box.w < own.x - 9 || box.x > own.x + 9 || box.y + box.h < own.y - 9 || box.y > own.y + 9).toBe(true);
            const clock = labels.PlaceTime({ x: own.x + 35, y: own.y }, 30)!;
            expect(clock.x > box.x + box.w || clock.x + clock.w < box.x || clock.y > box.y + box.h || clock.y + clock.h < box.y).toBe(true);
        }
    }
});
