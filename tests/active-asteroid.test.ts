import { expect, test } from 'vitest';
import { visibleSelection, type ContactSelection } from '../src/game/contactSelection';
import { shipView } from '../src/sim/ship/view';
import { sandboxEnvironment, sectorEnvironment } from '../src/game/sandboxScene';
import { ActiveAsteroid } from '../src/sim/ActiveAsteroid';
import { stepEnvironment, type Environment, type SpaceObject } from '../src/sim/environment';
import { eObjectKind, eTrackSource } from '../src/sim/sensors/enums';
import { createEncounter, stepEncounter } from '../src/sim/ship/encounter';
import { eSide } from '../src/sim/ship/enums';
import { createSpaceShip, PlayerHelm } from '../src/sim/ship/spaceShip';
import { dustIntensity } from '../src/sim/ship/thermalSignature';
import { InfraredBand } from '../src/sim/sensors/InfraredBand';
import { SensorTuning } from '../src/sim/sensors/SensorTuning';

const episode = { Start_s: 2, Lifetime_s: 120, Bearing_rad: Math.PI, Speed_kms: 0.2, Area_m2: 100, DustArea_m2: 1e7 };

function scene(start = episode.Start_s): Environment
{
    // Close in: 10 km² of dust at a rock's temperature is faint in the fitted 3–5 µm band.
    const body: SpaceObject = { id: 1000, kind: eObjectKind.Asteroid, pos: { x: 150, y: 0 },
        vel: { x: 0.01, y: 0.02 }, rcs: 1e6, ir: 0, radius_km: 4 };
    return { objects: [body], fields: [], nextId: 1001, activity: new ActiveAsteroid(body, { ...episode, Start_s: start }) };
}

test.each([sectorEnvironment, sandboxEnvironment])('a generated field schedules one repeatable episode on a drifting rock', generate =>
{
    const sector = generate(7);
    const control = generate(7);
    const body = sector.objects.find(object => object.id === sector.activity!.BodyId)!;
    expect(body.kind).toBe(eObjectKind.Asteroid);
    expect(sector.activity!.Cloud).toBeNull();
    const count = sector.objects.length;
    const before = sector.nextId;
    const start = sector.activity!.Start_s;
    stepEnvironment(sector, start, start);
    stepEnvironment(control, start, start);
    expect(sector).toEqual(control);
    expect(sector.activity!.Cloud!.id).toBe(before);
    expect(sector.objects).toHaveLength(count);
    expect(sector.objects).toContain(body);
});

test('a wreck fragment cannot host asteroid activity', () =>
{
    const fragment = { id: 1, kind: eObjectKind.Debris, pos: { x: 0, y: 0 }, vel: { x: 0, y: 0 }, rcs: 0, ir: 0 } as const;
    expect(() => new ActiveAsteroid(fragment, episode)).toThrow(TypeError);
});

test('the cloud leaves the moving surface, fades in both views and spends exactly one ID', () =>
{
    const sector = scene();
    const body = sector.objects[0];
    const active = sector.activity!;
    stepEnvironment(sector, 1, 1);
    expect(active.Cloud).toBeNull();
    stepEnvironment(sector, 2, 1);
    expect(active.Cloud!.pos.x).toBeCloseTo(body.pos.x - body.radius_km!);
    expect(active.Cloud!.vel.x).toBeCloseTo(body.vel.x - episode.Speed_kms);
    expect(active.Cloud!.vel.y).toBeCloseTo(body.vel.y);
    expect(active.Cloud!.id).toBe(1001);
    expect(active.Cloud!.rcs).toBe(episode.Area_m2);
    expect(active.Cloud!.ir).toBe(dustIntensity(episode.DustArea_m2));
    stepEnvironment(sector, 62, 60);
    expect(active.Cloud!.id).toBe(1001);
    expect(active.Cloud!.rcs).toBeCloseTo(episode.Area_m2 / 2);
    expect(active.Cloud!.ir / dustIntensity(episode.DustArea_m2)).toBeCloseTo(1 / 2);
    expect(active.Cloud!.pos.x).toBeCloseTo(body.pos.x - body.radius_km! - episode.Speed_kms * 60);
    stepEnvironment(sector, 122, 60);
    expect(active.Cloud).toBeNull();
    expect(sector.objects).toEqual([body]);
    expect(body.id).toBe(active.BodyId);
    expect(sector.nextId).toBe(1002);
});

test('an episode crossed in one step catches up or expires without a late birth', () =>
{
    const coarse = scene();
    const fine = scene();
    stepEnvironment(coarse, 12, 12);
    for (let i = 1; i <= 720; i++) stepEnvironment(fine, i / 60, 1 / 60);
    const a = coarse.activity!.Cloud!;
    const b = fine.activity!.Cloud!;
    expect(a.pos.x).toBeCloseTo(b.pos.x, 8);
    expect(a.pos.y).toBeCloseTo(b.pos.y, 8);
    expect(a.ir).toBe(b.ir);
    expect(a.rcs).toBe(b.rcs);
    expect(coarse.nextId).toBe(fine.nextId);
    const skipped = scene();
    stepEnvironment(skipped, 130, 130);
    expect(skipped.activity!.Cloud).toBeNull();
    expect(skipped.nextId).toBe(1001);
});

test.each([true, false])('a cloud shares one contact history between search (%s) and heat, without radio or a ship label', search =>
{
    // Establish the parent with three sweeps before the plume appears on the same bearing.
    const start = 15;
    const sector = scene(start);
    const observer = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
    observer.sensors.radar.on = search;
    observer.sensors.radar.range_km = 3000;
    const encounter = createEncounter(7, [observer], sector);
    const seen = new Set<eTrackSource>();
    const references = new Set<number>();
    const picture = observer.sensors.contacts;
    let selected: ContactSelection = null;
    let distinctReturns = false;
    let separated = false;
    for (let time = 1; time <= start + episode.Lifetime_s; time++)
    {
        stepEncounter(encounter, 1);
        for (const look of observer.units.avionics.cms.Looks)
        {
            if (look.Source !== 1001 || !look.Detected) continue;
            expect(time).toBeGreaterThanOrEqual(start);
            expect(time).toBeLessThan(start + episode.Lifetime_s);
            seen.add(look.Sensor);
            if (look.Sensor === eTrackSource.Infrared) expect(look.Plot).not.toHaveProperty('spectral', expect.any(String));
        }
        const rock = picture.RecordByKey(1000);
        const cloud = picture.RecordByKey(1001);
        if (rock?.number && !selected) selected = { kind: 'track', number: rock.number, reference: rock.reference };
        if (selected)
        {
            expect(visibleSelection(shipView(observer, null, time, sector), selected)).toEqual(selected);
            expect(rock?.number).toBe(selected.number);
            // The cloud and rock lie on the same bearing. Their range cells are separate
            // even before the cloud's third search return confirms its own distance.
            const returns = observer.units.avionics.cms.Looks.filter(l => l.Detected && l.Sensor === eTrackSource.Radar &&
                (l.Source === 1000 || l.Source === 1001));
            if (returns.length === 2 && returns[0].Plot !== returns[1].Plot) distinctReturns = true;
            if (cloud?.number)
            {
                expect(cloud).not.toBe(rock);
                separated = true;
            }
            if (separated) expect(rock?.reference).toBe(selected.reference);
        }
        if (!cloud?.number) continue;
        references.add(cloud.reference);
        expect(cloud.reference).not.toBe(selected?.reference);
        expect(cloud.hull).toBeUndefined();
        expect(cloud.idSide).toBeUndefined();
    }
    expect(seen).toEqual(new Set(search ? [eTrackSource.Radar, eTrackSource.Infrared] : [eTrackSource.Infrared]));
    expect(references.size).toBe(1);
    expect(distinctReturns).toBe(search);
    expect(separated).toBe(search);
    expect(sector.activity!.Cloud).toBeNull();
});

test('cloud returns require a working CMS even on the raw display', () =>
{
    const sector = scene();
    // Keep the parent on the map and isolate the cloud on the raw display.
    sector.objects[0] = { ...sector.objects[0], rcs: 0 };
    const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
    const radar = ship.sensors.radar;
    radar.on = radar.display = true;
    radar.range_km = 3000;
    ship.Cms.SetSwitchedOff(true);
    const encounter = createEncounter(7, [ship], sector);
    const paints = new Set<number>();
    for (let t = 1; t <= 60; t++)
    {
        stepEncounter(encounter, 1);
        const cloud = sector.activity!.Cloud;
        if (!cloud) continue;
        for (const dot of radar.afterglow)
            if (Math.hypot(dot.pos.x - cloud.pos.x, dot.pos.y - cloud.pos.y) < 10) paints.add(dot.time);
    }
    expect(paints.size).toBe(0);
    expect(ship.sensors.contacts.Records).toHaveLength(0);
    expect(ship.sensors.radar.on).toBe(true);
});

test('the dust glows at the rock\'s temperature: faint in the fitted band, bright to a long-wave set', () =>
{
    const ir = SensorTuning.ir;
    const reach = (intensity: number) => ir.rangeRef_km * Math.sqrt(intensity / ir.detectionSnr);
    const dust = dustIntensity(1e7);
    const longWave = InfraredBand.Response(ir.colorTemperature_K.body, { Low_um: 8, High_um: 12 }, ir.referenceBand_um);
    expect(reach(dust)).toBeGreaterThan(200);
    expect(reach(dust)).toBeLessThan(260);
    expect(reach(dust * longWave)).toBeGreaterThan(8_000);
});
