/** Words on the NAV chart: nothing under the keys and nothing over another word. */
import { expect, test } from 'vitest';
import { ContactLabelLayout } from '../src/render/ContactLabelLayout';
import { drawGuideLines } from '../src/render/missionMarks';
import { drawPlot } from '../src/render/plot';
import { shipView } from '../src/sim/ship/view';
import { duel } from './fixtures/sensors';

const cam = { center: { x: 0, y: 0 }, widthPx: 830, heightPx: 700, kmPerPx: 24, followOffset: null };
const Keys = 60;

interface IWord { readonly text: string; readonly x: number; readonly y: number; readonly right: number }

function paper()
{
    const words: IWord[] = [];
    const ctx = new Proxy({
        globalAlpha: 1, textAlign: 'left',
        measureText: (text: string) => ({ width: text.length * 6.6 }),
        fillText(text: string, x: number, y: number) { words.push({ text, x, y, right: x + text.length * 6.6 }); },
    }, { get: (obj, key) => Reflect.get(obj, key) ?? (() => {}) }) as unknown as CanvasRenderingContext2D;
    return { ctx, words };
}

function clash(words: readonly IWord[]): string[]
{
    return words.flatMap((a, i) => words.slice(i + 1).filter(b => a.x < b.right && b.x < a.right && Math.abs(a.y - b.y) < 11).map(b => a.text + ' / ' + b.text));
}

test('objectives beyond the chart, a place at its edge and the numbers of the scale never share a place', () =>
{
    const { player } = duel();
    const { ctx, words } = paper();
    const view = shipView(player, null, 0);
    drawPlot(ctx, cam, view, [], null, null, null, null, undefined, (captions, labels) =>
    {
        captions.Add('NEW KHIVA', { x: 20, y: 676 }, 7, 'white', 4);
        drawGuideLines(ctx, cam, view.own.pos, [
            { pos: { x: 100, y: 60_000 }, label: 'SURVEY', color: 'teal' }, { pos: { x: 900, y: 61_000 }, label: 'SUPPLY', color: 'teal' },
            { pos: { x: -60_000, y: -200 }, label: 'MERV', color: 'teal' }, { pos: { x: 2_000, y: -70_000 }, label: 'TERMEZ', color: 'teal' },
        ], Keys, labels);
    }, Keys);
    for (const name of ['SURVEY', 'SUPPLY', 'MERV', 'TERMEZ']) expect(words.some(word => word.text.startsWith(name))).toBe(true);
    expect(words.filter(word => /^−?-?[\d,]+$/.test(word.text)).length).toBeGreaterThan(5);
    for (const word of words) expect(word.y - 9).toBeGreaterThan(Keys);
    expect(clash(words)).toEqual([]);
});

test('a name takes the first corner with room and leaves when there is none', () =>
{
    const layout = new ContactLabelLayout({ ...cam, widthPx: 200, heightPx: 60 }, 20);
    expect(layout.PlaceFirst([{ x: 10, y: 5 }, { x: 10, y: 30 }], 60)).toMatchObject({ x: 10, y: 30 });
    expect(layout.PlaceFirst([{ x: 40, y: 30 }], 60)).toBeNull();
    expect(layout.PlaceFirst([{ x: 170, y: 30 }], 60)).toBeNull();
});
