/** Words on the NAV chart: nothing under the keys, nothing over another word, and the fleet's reports among them. */
import { expect, test } from 'vitest';
import type { Observation } from '../src/game/ceres/CeresCommand';
import { eReport } from '../src/game/enums';
import { reportLine } from '../src/game/reports';
import { ContactLabelLayout } from '../src/render/ContactLabelLayout';
import { FleetReports } from '../src/render/FleetReports';
import { drawGuideLines } from '../src/render/missionMarks';
import { drawPlot } from '../src/render/plot';
import { shipView } from '../src/sim/ship/view';
import { BridgeLog } from '../src/ui/BridgeLog';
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

const report: Observation = { Cause: 5, Source: 13, Point: { x: 2_000, y: 1_000 }, Strength: 60, Time: 600, Lost: false, Call: 'F13', Track: 6 };

test('a fleet report is a mark on the chart with the caller, its number and the age, and the same line in the LOG', () =>
{
    expect(FleetReports.Label(report, 1_335)).toBe('F13/6 −12M');
    expect(FleetReports.Label({ ...report, Lost: true }, 1_335)).toBe('F13/6 LOST −12M');
    expect(FleetReports.Label({ ...report, Call: '' }, 1_335)).toBe('FIX −12M');
    const { ctx, words } = paper();
    drawPlot(ctx, cam, { ...shipView(duel().player, null, 0), tracks: [] }, [], null, null, null, null, undefined, captions => FleetReports.Draw(ctx, cam, [report], 1_335, captions), Keys);
    expect(words.map(word => word.text)).toContain('F13/6 −12M');
    const line = reportLine(eReport.CeresDispatch, { desk: 'F13', call: 'CONTACT 6 / 2000, 1000' });
    expect(BridgeLog.Rows([], [{ time: 600, ...line }]).map(row => row.text)).toEqual(['F13  CONTACT 6 / 2000, 1000']);
});

test('a name takes the first corner with room and leaves when there is none', () =>
{
    const layout = new ContactLabelLayout({ ...cam, widthPx: 200, heightPx: 60 }, 20);
    expect(layout.PlaceFirst([{ x: 10, y: 5 }, { x: 10, y: 30 }], 60)).toMatchObject({ x: 10, y: 30 });
    expect(layout.PlaceFirst([{ x: 40, y: 30 }], 60)).toBeNull();
    expect(layout.PlaceFirst([{ x: 170, y: 30 }], 60)).toBeNull();
});
