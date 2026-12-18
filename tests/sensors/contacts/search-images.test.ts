import { expect, test } from 'vitest';
import { SearchImages } from '../../../src/sim/sensors/SearchImages';
import { SNR_REF } from '../../../src/sim/sensors/signature';
import { fix, frame, line, OWN, point } from './sample-looks';
import { eObjectKind, eRangeSensor, eSearchPattern, eTrackSource } from '../../../src/sim/sensors/enums';
import { radarFrame, type RadarPlot } from '../../../src/sim/sensors/radar';
import { fitRadar, RADARS, type SearchRadarModel } from '../../../src/sim/sensors/radarBlueprints';
import { createEncounter, emptyEnvironment, stepEncounter } from '../../../src/sim/ship/encounter';
import { eSide } from '../../../src/sim/ship/enums';
import { createSpaceShip, PlayerHelm } from '../../../src/sim/ship/spaceShip';

const fullSweep = { range_km: 2000, swept: 2 * Math.PI };

function scene(model: SearchRadarModel)
{
    const env = emptyEnvironment();
    const rock = { id: env.nextId++, pos: { x: 2500, y: 0 }, vel: { x: 0, y: 0 }, kind: eObjectKind.Asteroid as const, rcs: 1e8, ir: 0 };
    env.objects.push(rock);
    const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 1 }, new PlayerHelm());
    const radar = ship.sensors.radar;
    radar.spec = fitRadar(RADARS[model], radar.spec.fireControl);
    radar.range_km = 2000;
    radar.on = true;
    radar.display = true;
    const encounter = createEncounter(8, [ship], env);
    const cms = ship.units.avionics.cms;

    function advance()
    {
        stepEncounter(encounter, 1);
        return cms.Looks.filter(look => look.Sensor === eTrackSource.Radar && look.Detected &&
            (look.Source === rock.id || (look.Plot as RadarPlot)?.fold?.source === rock.id));
    }

    function sweep()
    {
        const interval = Math.ceil(radarFrame(radar)) + 1;
        for (let i = 0; i < interval; i++)
        {
            const looks = advance();
            if (looks.length > 0) return looks;
        }
        return [];
    }
    return { rock, ship, radar, advance, sweep };
}

test('one repeating image owns its history only while the range and wrap stay the same', () =>
{
    const { sweep, radar, rock } = scene('mr20');
    const numbered = () =>
    {
        for (let i = 0; i < 3; i++)
        {
            const next = sweep()[0];
            if (next.Source !== null) return next;
        }
        throw Error('Expected a stable image after the first sweep');
    };
    const first = sweep()[0];
    expect(first.Source).toBeLessThan(0);
    expect(first.Range_km).toBeCloseTo(500, -1);
    radar.range_km = 2000;
    expect(sweep()[0].Source).toBe(first.Source);
    radar.range_km = 1800;
    const changed = numbered();
    expect(changed.Source).not.toBe(first.Source);
    expect(changed.Range_km).toBeCloseTo(700, -1);
    radar.range_km = 2000;
    const returned = numbered();
    expect(returned.Source).not.toBe(first.Source);
    rock.pos.x += 2000;
    const wrapped = sweep()[0];
    expect(wrapped.Range_km).toBeCloseTo(500, -1);
    expect(wrapped.Source).not.toBe(returned.Source);
    radar.range_km = 5000;
    expect(sweep().map(look => look.Source)).toEqual([rock.id]);
});

test('dragging the scale leaves paint but no stream of numbers, then a steady image can return', () =>
{
    const { sweep, advance, radar, ship, rock } = scene('mr20');
    const initial = sweep()[0];
    const seen = new Set<number>();
    let paints = 0;
    for (let t = 0; t < 120; t++)
    {
        radar.range_km = 1800 + 100 * (t % 5);
        for (const look of advance())
        {
            if (look.Source !== null) seen.add(look.Source);
            else if ((look.Plot as RadarPlot).paintOnly) paints++;
        }
    }
    expect(seen.size).toBe(0);
    expect(paints).toBeGreaterThan(0);
    const settled = Array.from({ length: 4 }, () => sweep()[0].Source).filter(id => id !== null);
    expect(new Set(settled).size).toBe(1);
    expect(settled[0]).not.toBe(initial.Source);
    expect(ship.sensors.contacts.RecordByKey(settled[0]!)?.number).toBeGreaterThan(0);
    radar.range_km = 4000;
    expect(sweep()[0].Source).toBe(rock.id);
});

test('the staggered set alternates the raw paint without issuing contact numbers', () =>
{
    const { sweep, radar, ship } = scene('mr25');
    const ranges: number[] = [];
    for (let i = 0; i < 8; i++)
    {
        const [paint] = sweep();
        expect(paint.Source).toBeNull();
        const range = paint.Range_km!;
        ranges.push(Math.round(range / 100) * 100);
        expect(radar.afterglow.some(dot => Math.abs(Math.hypot(dot.pos.x, dot.pos.y) - range) < 10)).toBe(true);
    }
    expect(ranges).toEqual([500, 1500, 500, 1500, 500, 1500, 500, 1500]);
    expect(ship.sensors.contacts.Records.filter(record => record.number)).toHaveLength(0);
});

test('the majority set resolves a clear reading beyond the scale, then shows it on a wide view', () =>
{
    const { sweep, radar, rock } = scene('mr30');
    expect(sweep().filter(look => look.Source !== null)).toHaveLength(0);
    radar.range_km = 4000;
    expect(sweep().map(look => look.Source)).toEqual([rock.id]);
});

test('faint majority readings settle on a second visit, including one skipped visit', () =>
{
    const images = new SearchImages();
    const cast = (time: number, snr = SNR_REF / 2) =>
    {
        const log = frame(time, 10);
        fix(log, 2, point(500), { snr });
        images.Resolve(log, 0, 1, OWN.pos, fullSweep, eSearchPattern.Majority);
        return log.Looks[0];
    };
    const first = cast(0);
    expect(first.Range_km).toBe(1500);
    expect(first.Source).toBeNull();
    expect(first.Plot?.objectId).toBeNull();
    expect(first.Plot?.ghost).toBeDefined();
    expect(cast(20)).toMatchObject({ Range_km: 500, Source: 2 });
    expect(cast(50)).toMatchObject({ Range_km: 1500, Source: null });
    expect(cast(60, SNR_REF)).toMatchObject({ Range_km: 500, Source: 2 });
    expect(cast(70)).toMatchObject({ Range_km: 500, Source: 2 });
    expect(cast(100)).toMatchObject({ Range_km: 1500, Source: null });
});

test('another range settles the same source only for the observer that measured it', () =>
{
    const first = new SearchImages();
    const other = new SearchImages();
    const cast = (images: SearchImages, time: number, ranged: boolean) =>
    {
        const log = frame(time, 10);
        fix(log, null, point(500), { ghost: 'fold:2', fold: { source: 2, trip: 1 } });
        if (ranged) fix(log, 2, point(2500), { kind: eRangeSensor.Passive });
        else line(log, 2, 0, 0.1);
        images.Resolve(log, 0, 1, OWN.pos, fullSweep, eSearchPattern.Single);
        return log.Looks[0].Plot!.ghost;
    };
    const before = cast(first, 0, false);
    expect(before).toBeDefined();
    expect(cast(first, 10, true)).toBeUndefined();
    expect(cast(first, 11, false)).toBeUndefined();
    expect(cast(other, 11, false)).toBeDefined();
    const after = cast(first, 20, false);
    expect(after).toBeDefined();
    expect(after).not.toBe(before);
});

test('a shared patch remains one measurement and leaves no isolated false point', () =>
{
    const images = new SearchImages();
    const log = frame(0);
    fix(log, 2, point(500), { snr: SNR_REF / 2 });
    log.Absorbed(log.Looks[0].Plot!, 3, 1);
    images.Resolve(log, 0, 2, OWN.pos, fullSweep, eSearchPattern.Majority);
    expect(log.Looks.map(look => look.Source)).toEqual([2, 3]);
    expect(log.Looks[0].Plot).toBe(log.Looks[1].Plot);
    expect(log.Looks.every(look => look.Range_km === 500)).toBe(true);
});
