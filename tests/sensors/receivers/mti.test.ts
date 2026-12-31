import { expect, test } from 'vitest';
import type { DebrisField } from '../../../src/sim/environment';
import { createRng } from '../../../src/sim/rng';
import { eObjectKind, eObservationChannel } from '../../../src/sim/sensors/enums';
import { ObservationBuffer } from '../../../src/sim/sensors/ObservationBuffer';
import { RadarControls } from '../../../src/sim/sensors/units/RadarControls';
import { FireControlRadar } from '../../../src/sim/sensors/units/FireControlRadar';
import { SearchRadar } from '../../../src/sim/sensors/units/SearchRadar';
import { SearchSweep } from '../../../src/sim/sensors/radar/SearchSweep';
import { RadarBlueprints } from '../../../src/sim/sensors/catalog/RadarBlueprints';
import type { ISignature } from '../../../src/sim/sensors/signals/Signature';
import { emptyEnvironment } from '../../../src/sim/ship/encounter';
import { at } from '../../fixtures/sensors';

const nsr400L = RadarBlueprints.Fit(RadarBlueprints.Search.nsr400L, RadarBlueprints.FireControl.fcr200Ku);
const nsr600X = RadarBlueprints.Fit(RadarBlueprints.Search.nsr600X, RadarBlueprints.FireControl.fcr300Ku);
const nsr300L = RadarBlueprints.Fit(RadarBlueprints.Search.nsr300L, RadarBlueprints.FireControl.fcr150Ku);

function sweep(target: ISignature, options: { observer?: ISignature; field?: DebrisField; spec?: typeof nsr400L; mti?: boolean; range?: number } = {})
{
    const radar = RadarControls.Create(0, options.spec ?? nsr400L);
    radar.on = true;
    radar.mti = options.mti ?? true;
    radar.range_km = options.range ?? 20_000;
    const environment = emptyEnvironment();
    if (options.field) environment.fields.push(options.field);
    const log = new ObservationBuffer(0);
    SearchRadar.Scan(radar, options.observer ?? at(1, 0, 0), [target], environment, 1, RadarControls.Frame_s(radar), createRng(17), log);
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

test('the search beam\'s pulses set a usable drift band even on a long scan, while receiver coverage still limits fast echoes', () =>
{
    for (const range of [10_000, 60_000])
    {
        for (const spec of [nsr400L, nsr600X])
        {
            expect(sweep(echo(0.03), { spec, range })[0].Snr).toBe(0);
            expect(sweep(echo(-0.06), { spec, range })[0].Detected).toBe(true);
            expect(sweep(echo(17), { spec, range })[0].Detected).toBe(true);
            expect(sweep(echo(36), { spec, range })[0].Detected).toBe(false);
        }
    }
    // A longer coherent burst resolves the same slow echo more finely.
    const longer = { ...nsr400L, pulsesPerBeam: nsr400L.pulsesPerBeam * 2 };
    expect(sweep(echo(0.03), { spec: longer })[0].Detected).toBe(true);
    expect(sweep(echo(0), { spec: nsr300L })).toEqual(sweep(echo(0), { spec: nsr300L, mti: false }));
    expect(sweep(echo(0), { spec: nsr300L })[0].Snr).toBeGreaterThan(0);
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

function dwell(target: ISignature, options: { observer?: ISignature; field?: DebrisField; spec?: typeof nsr400L; mti?: boolean; others?: ISignature[] } = {})
{
    const radar = RadarControls.Create(0, options.spec ?? nsr400L);
    radar.fireControlOn = true;
    radar.mti = options.mti ?? true;
    const environment = emptyEnvironment();
    if (options.field) environment.fields.push(options.field);
    return FireControlRadar.Dwell(radar, options.observer ?? at(1, 0, 0), [target, ...options.others ?? []],
        radar.spec.fireControl.lockInterval_s, createRng(17), target.id, { pos: target.pos, uncertainty: 20 }, 1, undefined, environment);
}

test('both radars reject the same background drift and use the narrower fitted band', () =>
{
    for (const [spec, limit] of [[nsr400L, .041], [nsr600X, .036]] as const)
    {
        for (const sign of [-1, 1])
        {
            const slow = echo(sign * (limit - .001), 2);
            const fast = echo(sign * limit, 2);
            expect(sweep(slow, { spec })[0].Detected).toBe(false);
            expect(dwell(slow, { spec })).toHaveLength(0);
            expect(dwell(slow, { spec, mti: false })).toHaveLength(1);
            expect(sweep(fast, { spec })[0].Detected).toBe(true);
            expect(dwell(fast, { spec })).toHaveLength(1);
        }
    }
    const fc = nsr400L.fireControl;
    // A long FCR pulse whose single-pulse resolution is finer than NSR-400L's CPI narrows the shared drift band.
    const narrower = { ...nsr400L, fireControl: { ...fc, emission: { ...fc.emission, pulse_us: 50 }, prfSchedule_kHz: [5, 4.6, 4.2] } };
    const clear = { ...echo(.035), pos: { x: 3_015, y: 0 } };
    expect(sweep(clear, { spec: narrower })[0].Detected).toBe(true);
    expect(dwell(clear, { spec: narrower, mti: false })).toHaveLength(1);
    expect(dwell(clear, { spec: narrower })).toHaveLength(1);
    expect(dwell(echo(0), { spec: nsr300L })).toEqual(dwell(echo(0), { spec: nsr300L, mti: false }));
});

test('the FCR notch uses the echo bearing for the field, even with own transverse motion', () =>
{
    const field = { center: { x: 3_000, y: 800 }, radius_km: 1_000, vel: { x: 0.3, y: -0.1 }, clutterPerFrame: 12 };
    const observer = at(1, 0, 0, { vel: { x: -4, y: 5 } });
    expect(dwell(echo(.31), { observer, field })).toHaveLength(0);
    expect(dwell(echo(.31), { observer })).toHaveLength(1);
});

test('a suppressed hull, chaff or repeater cannot mask the weaker eligible echo in a dwell', () =>
{
    const marker = { key: 1_020_000, range_km: 2, bearing: 0, radial_kms: 0.2 };
    const chaff = { ...echo(0), kind: eObjectKind.Chaff, id: 9, rcs: 10_000 };
    expect(dwell(chaff, { others: [echo(.2)] })[0]?.objectId).toBe(2);
    expect(dwell({ ...echo(0), drfm: [marker] })[0]?.objectId).toBe(marker.key);
    expect(dwell({ ...echo(-.2), drfm: [marker] })[0]?.objectId).toBe(2);
});

test('unfiltered clutter across a wide field carries the observer motion along each return bearing', () =>
{
    const environment = emptyEnvironment();
    environment.fields.push({ center: { x: 5_000, y: 0 }, radius_km: 1_000, vel: { x: 0, y: 0 }, clutterPerFrame: 200 });
    const radar = { ...RadarControls.Create(0, nsr400L), on: true, range_km: 20_000 };
    const observer = at(1, 0, 0, { vel: { x: 0, y: 6 } });
    const plots = SearchSweep.Raw(radar, SearchRadar.Advance(radar, RadarControls.Frame_s(radar)), observer, [], environment, 1,
        RadarControls.Frame_s(radar), createRng(47)).filter(plot => Math.hypot(plot.pos.x - 5_000, plot.pos.y) < 1_000);
    // At both edges the observer is crossing at 6 km/s. The upper edge closes and the lower opens.
    const upper = plots.filter(plot => plot.pos.y > 500);
    const lower = plots.filter(plot => plot.pos.y < -500);
    expect(upper.length).toBeGreaterThan(5);
    expect(lower.length).toBeGreaterThan(5);
    expect(upper.reduce((sum, plot) => sum + plot.radial!, 0) / upper.length).toBeLessThan(-0.4);
    expect(lower.reduce((sum, plot) => sum + plot.radial!, 0) / lower.length).toBeGreaterThan(0.4);
});
