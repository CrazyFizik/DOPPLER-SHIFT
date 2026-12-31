import { expect, test } from 'vitest';
import { createRng } from '../../../src/sim/rng';
import { ContactPicture } from '../../../src/sim/sensors/contact/ContactPicture';
import { eObservationChannel } from '../../../src/sim/sensors/enums';
import { SensorTuning } from '../../../src/sim/sensors/SensorTuning';
import { shipView } from '../../../src/sim/ship/view';
import { ContactReadout } from '../../../src/ui/ContactReadout';
import { RadialDisplay } from '../../../src/ui/RadialDisplay';
import { OWN, fix, frame, point } from '../contacts/sample-looks';
import { Scene } from './scene';

function display(scene: Scene)
{
    const instrument = new RadialDisplay();
    return () =>
    {
        const view = shipView(scene.Own);
        instrument.Update(view.tracks);
        const track = view.tracks.find(t => t.reference === scene.Record()?.reference)!;
        return new ContactReadout(track, view.own.pos).Radial;
    };
}

test.each([0, -0.8])('a constant direct carrier keeps its sign and measured precision at %s km/s', speed =>
{
    const scene = new Scene([{ Pos: { x: 6000, y: 0 }, Vel: { x: speed, y: 0 }, Radar: true }], 29);
    scene.Listen({ esm: true });
    const read = display(scene);
    const shown = new Set<string>();
    scene.Run(60, () =>
    {
        const record = scene.Record();
        if (!record?.number) return;
        expect(record.pos).toBeNull();
        expect(record.radialReading?.value).toBeCloseTo(speed, 12);
        expect(record.radialReading?.sigma).toBe(SensorTuning.esm.radialSigma_kms);
        shown.add(read());
    });
    expect([...shown]).toEqual([speed ? '−1.0' : '—']);
});

test('search updates the common solution without alternating radial digits between beam visits', () =>
{
    const scene = new Scene([{ Pos: { x: 6000, y: 0 }, Vel: { x: 0.23, y: 0 }, Ship: 'pike' }], 29);
    scene.Listen({});
    scene.Order({ kind: 'radar', on: true });
    scene.Run(100);
    const { number, reference } = scene.Record()!;
    scene.Order({ kind: 'fireControl', on: true });
    scene.Order({ kind: 'lock', track: number, reference });
    const read = display(scene);
    const shown: string[] = [];
    let beam = -Infinity;
    let overlap = 0;
    scene.Run(120, time =>
    {
        const row = scene.Record()!;
        const rate = row.radialReading!;
        expect(rate.value).toBeCloseTo(0.23, 12);
        if (scene.Own.Cms.Looks.some(l => l.Detected && l.Channel === eObservationChannel.FireControl))
        {
            beam = time;
            expect(rate.time).toBe(time);
            expect(rate.sigma).toBeCloseTo(Math.sqrt(row.radialVariance!), 12);
        }
        if (!Number.isFinite(beam)) return;
        if (row.lastRange === time && time > beam) overlap++;
        const text = read();
        if (shown.at(-1) !== text) shown.push(text);
    });
    expect(overlap).toBeGreaterThan(1);
    // The digits settle once, as the beam sharpens, and never go back and forth.
    // Under single-knob revisit uncertainty, the fast FCR cadence sharpens graduation to 0.02 km/s.
    expect(shown.at(-1)).toBe('+0.22');
    expect(shown.length).toBeLessThanOrEqual(2);
});

test('a contrary sweep replaces even a recent beam and a raw recording keeps its measured rate', () =>
{
    const picture = new ContactPicture(createRng(25), 16);
    const sample = (time: number, velocity: number, lock: boolean, measured?: number) =>
    {
        const log = frame(time, 10);
        const motion = point(6000, 0, velocity);
        fix(log, 2, motion, { lock: lock || undefined, radial: measured ?? velocity, errRadial: lock ? 0.0001 : 0.1 });
        if (measured === undefined) log.Looks[0].Centre = { Bearing: 0, Motion: motion, Radial: velocity };
        const number = picture.RecordByKey(2)?.number ?? null;
        picture.Integrate(log.Looks, time, OWN, () => undefined, [], number);
        return picture.RecordByKey(2)?.radialReading;
    };
    for (const t of [1, 10, 20]) sample(t, -0.25, false);
    expect(sample(21, -0.25, true)).toMatchObject({ time: 21, value: -0.25 });
    expect(sample(22, 0.25, false)).toMatchObject({ time: 22, value: 0.25 });
    expect(sample(31, 0.25, true)?.time).toBe(31);
    expect(sample(41, 0.25, false)?.time).toBe(41);
    expect(sample(51, 0.25, false, 0.29)).toMatchObject({ time: 51, value: 0.29, sigma: 0.1 });
});
