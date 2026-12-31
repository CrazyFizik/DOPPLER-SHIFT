import { describe, expect, test } from 'vitest';
import { eTrackStatus } from '../../../src/sim/sensors/enums';
import { applyOrder } from '../../../src/sim/ship/spaceShip';
import { Scene } from './scene';

const DEG = Math.PI / 180;
const polar = (km: number, deg: number) => ({ x: km * Math.cos(deg * DEG), y: km * Math.sin(deg * DEG) });

describe('a direction without a distance', () =>
{
    test('its cone follows the accumulated error, not the strength of the last intercept', () =>
    {
        const scene = new Scene([{ Pos: { x: 14_000, y: 0 }, Radar: true }], 4);
        scene.Listen({ esm: true });
        let before: number | undefined;
        let steps = 0;
        scene.Run(1_200, () =>
        {
            const width = scene.Record()?.bearingHalfWidth;
            if (width !== undefined && before !== undefined)
            {
                steps++;
                expect(Math.max(width / before, before / width)).toBeLessThan(1.15);
            }
            before = width;
        });
        expect(steps).toBeGreaterThan(900);
        expect(scene.Record()!.bearingHalfWidth).toBeCloseTo(2 * scene.Record()!.errCross, 9);
    });

    test('a remembered one is hidden by the one that is heard along the same line, and comes back with its number', () =>
    {
        // The second one crosses towards the line of the first. Heard, it is another ship.
        const scene = new Scene([{ Pos: polar(12_000, 0), Radar: true }, { Pos: polar(15_000, 18), Vel: { x: 0, y: -4 }, Radar: true }], 6);
        scene.Listen({ esm: true });
        scene.Run(600);
        expect(scene.Picture.Records).toHaveLength(2);
        const { number } = scene.Record(1)!;
        applyOrder(scene.Others[1], { kind: 'radar', on: false });
        scene.Run(550);
        expect(scene.Picture.Records.map(record => record.number)).toEqual([scene.Record(0)!.number]);
        scene.Others[1].helm.s = { ...scene.Others[1].helm.s, pos: polar(15_000, -20) };
        applyOrder(scene.Others[1], { kind: 'radar', on: true });
        scene.Run(60);
        expect(scene.Record(1)!.number).toBe(number);
    });

    test('two that are heard are one line while their cones overlap, and two once they do not', () =>
    {
        const scene = new Scene([{ Pos: polar(20_000, 0), Radar: true }, { Pos: polar(20_000, 14), Vel: { x: 0, y: -4 }, Radar: true }], 7);
        scene.Listen({ esm: true });
        let changes = 0;
        let count = 0;
        scene.Run(1_500, time =>
        {
            const rows = scene.Picture.Records;
            for (const [i, a] of rows.entries()) for (const b of rows.slice(i + 1))
                expect(Math.abs(a.bearing - b.bearing)).toBeGreaterThan(0.95 * (a.bearingHalfWidth! + b.bearingHalfWidth!));
            if (time > 300 && rows.length !== count) changes++;
            count = rows.length;
        });
        // They close from 14° and cross: two lines become one and stay one.
        expect(count).toBe(1);
        expect(changes).toBeLessThanOrEqual(2);
    });

    test('after shutdown the bearing widens until its direction is lost', () =>
    {
        const scene = new Scene([{ Pos: { x: 30_000, y: 0 }, Radar: true }], 8);
        scene.Listen({ esm: true });
        scene.Run(400);
        expect(scene.Record()?.status).toBe(eTrackStatus.Confirmed);
        applyOrder(scene.Others[0], { kind: 'radar', on: false });
        let last = scene.Record()!.quality!;
        let coasting = false;
        // Even the widest direction-finding cell is narrower than a half-turn RMS.
        const rateSigma = Math.sqrt(scene.Contact()!.Estimate.AngularRateVariance);
        expect(rateSigma).toBeGreaterThan(0);
        for (let t = 0; t <= Math.PI / rateSigma && scene.Record()!.status !== eTrackStatus.Lost; ++t)
        {
            scene.Run(1);
            const row = scene.Record()!;
            if (row.status === eTrackStatus.Coasting)
            {
                coasting = true;
                expect(row.quality).toBeGreaterThan(0);
                expect(row.quality).toBeLessThan(last);
            }
            last = row.quality!;
        }
        expect(coasting).toBe(true);
        expect(scene.Record()).toMatchObject({ status: eTrackStatus.Lost, quality: 0 });
    });
});
