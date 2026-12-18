import { expect, test } from 'vitest';
import type { DebrisField } from '../../../src/sim/environment';
import { createRng } from '../../../src/sim/rng';
import { eObjectKind, eObservationChannel } from '../../../src/sim/sensors/enums';
import { LookLog } from '../../../src/sim/sensors/Look';
import { createRadar, radarFrame, stepRadar } from '../../../src/sim/sensors/radar';
import { FIRE_CONTROL, fitRadar, RADARS } from '../../../src/sim/sensors/radarBlueprints';
import type { Signature } from '../../../src/sim/sensors/signature';
import { emptyEnvironment } from '../../../src/sim/ship/encounter';
import { at } from '../../fixtures/sensors';

const mr25 = fitRadar(RADARS.mr25, FIRE_CONTROL.mk2);
const mr30 = fitRadar(RADARS.mr30, FIRE_CONTROL.mk3);
const mr20 = fitRadar(RADARS.mr20, FIRE_CONTROL.mk1);

function sweep(target: Signature, options: { observer?: Signature; field?: DebrisField; spec?: typeof mr25; mti?: boolean; range?: number } = {})
{
    const radar = createRadar(0, options.spec ?? mr25);
    radar.on = true;
    radar.mti = options.mti ?? true;
    radar.range_km = options.range ?? 20_000;
    const environment = emptyEnvironment();
    if (options.field) environment.fields.push(options.field);
    const log = new LookLog(0);
    stepRadar(radar, options.observer ?? at(1, 0, 0), [target], environment, 1, radarFrame(radar), createRng(17), log);
    return log.Looks.filter(look => look.Channel === eObservationChannel.Search && look.Source !== null);
}

const echo = (x: number, y = 0) => at(2, 3_000, 0, { vel: { x, y }, rcs: 1_000, aspectDependent: false });

test('search MTI compensates observer motion and rejects slow sector drift on either side of zero', () =>
{
    const observer = at(1, 0, 0, { vel: { x: 8, y: -3 } });
    for (const speed of [-0.03, 0, 0.03])
    {
        const target = echo(speed);
        expect(sweep(target, { observer, mti: false })[0].Detected).toBe(true);
        expect(sweep(target, { observer })[0]).toMatchObject({ Detected: false, Snr: 0 });
    }
    expect(sweep(echo(8), { observer })[0].Detected).toBe(true);
    expect(sweep(echo(0, 6), { observer })[0].Detected).toBe(false);
    expect(sweep(echo(-0.4), { observer })[0].Detected).toBe(true);
});

test('the search pulse sets a usable drift band even on a long scan, while receiver coverage still limits fast echoes', () =>
{
    for (const range of [10_000, 60_000])
    {
        for (const spec of [mr25, mr30])
        {
            expect(sweep(echo(0.03), { spec, range })[0].Snr).toBe(0);
            expect(sweep(echo(-0.06), { spec, range })[0].Detected).toBe(true);
            expect(sweep(echo(10), { spec, range })[0].Detected).toBe(true);
            expect(sweep(echo(18), { spec, range })[0].Detected).toBe(false);
        }
    }
    // A longer coherent observation resolves the same slow echo more finely.
    const longer = { ...mr25, emission: { ...mr25.emission, pulse_us: mr25.emission.pulse_us * 2 } };
    expect(sweep(echo(0.03), { spec: longer })[0].Detected).toBe(true);
    expect(sweep(echo(0), { spec: mr20 })).toEqual(sweep(echo(0), { spec: mr20, mti: false }));
    expect(sweep(echo(0), { spec: mr20 })[0].Snr).toBeGreaterThan(0);
});

test('an offset return and its moving field use the same bearing even when the observer crosses the field', () =>
{
    const field = { center: { x: 3_000, y: 800 }, radius_km: 1_000, vel: { x: 0.3, y: -0.1 }, clutterPerFrame: 12 };
    for (const observer of [at(1, 0, 0), at(1, 0, 0, { vel: { x: -4, y: 5 } })])
    {
        for (const kind of [eObjectKind.Ship, eObjectKind.Debris, eObjectKind.Asteroid])
        {
            const target = { ...echo(0.31), kind };
            expect(sweep(target, { observer })[0].Detected).toBe(true);
            expect(sweep(target, { observer, field })[0].Snr).toBe(0);
        }
    }
});

test('a distinct repeater return and the ship echo can pass the moving-target filter independently', () =>
{
    const marker = { key: 1_020_000, range_km: 20, bearing: 0, radial_kms: 0.2 };
    for (const [speed, id] of [[0, marker.key], [-0.2, 2]])
    {
        const looks = sweep({ ...echo(speed), drfm: [marker] });
        expect(looks.filter(look => look.Detected).map(look => look.Source)).toEqual([id]);
    }
});

test('unfiltered clutter across a wide field carries the observer motion along each return bearing', () =>
{
    const environment = emptyEnvironment();
    environment.fields.push({ center: { x: 5_000, y: 0 }, radius_km: 1_000, vel: { x: 0, y: 0 }, clutterPerFrame: 100 });
    const radar = { ...createRadar(0, mr25), on: true, range_km: 20_000 };
    const observer = at(1, 0, 0, { vel: { x: 0, y: 6 } });
    const plots = stepRadar(radar, observer, [], environment, 1, radarFrame(radar), createRng(47))
        .filter(plot => Math.hypot(plot.pos.x - 5_000, plot.pos.y) < 1_000);
    // At both edges the observer is crossing at 6 km/s. The upper edge closes and the lower opens.
    const upper = plots.filter(plot => plot.pos.y > 500);
    const lower = plots.filter(plot => plot.pos.y < -500);
    expect(upper.length).toBeGreaterThan(5);
    expect(lower.length).toBeGreaterThan(5);
    expect(upper.reduce((sum, plot) => sum + plot.radial!, 0) / upper.length).toBeLessThan(-0.4);
    expect(lower.reduce((sum, plot) => sum + plot.radial!, 0) / lower.length).toBeGreaterThan(0.4);
});
