import { expect, test } from 'vitest';
import { createRng } from '../../../src/sim/rng';
import { eTrackSource } from '../../../src/sim/sensors/enums';
import { createRadar, radarFrame, searchFalseLaws, stepRadar } from '../../../src/sim/sensors/radar';
import { createEncounter, emptyEnvironment, stepEncounter } from '../../../src/sim/ship/encounter';
import { eSide } from '../../../src/sim/ship/enums';
import { createSpaceShip, PlayerHelm } from '../../../src/sim/ship/spaceShip';
import type { RadarPlot } from '../../../src/sim/sensors/radar';
import { RangedGhostGate } from '../../../src/sim/sensors/GhostSource';
import { fix, frame, OWN, point } from './sample-looks';
import { at } from '../../fixtures/sensors';

function edge(x: number)
{
    const environment = emptyEnvironment();
    environment.fields.push({ center: { x, y: 0 }, radius_km: 1000, vel: { x: 0, y: 0 }, clutterPerFrame: 10 });
    return environment;
}

test.each([5950, 5200, 0])('a partially visible field at %s km samples the visible area and clips the rest', x =>
{
    const own = at(1, 0, 0);
    const environment = edge(x);
    const radar = { ...createRadar(), range_km: 5300, on: true };
    const random = createRng(7);
    const dt = radarFrame(radar);
    stepRadar(radar, own, [], environment, 1, dt, random);
    const laws = searchFalseLaws(radar, own, [], environment, dt, random);
    expect(laws).toHaveLength(2);
    const field = laws[1];
    expect(field.Gate.Density).toBeGreaterThan(0);
    let visible = 0;
    for (let n = 0; n < 500; n++)
    {
        const plot = field.Draw(random)?.Plot;
        if (!plot || !('range' in plot)) continue;
        expect(plot.range).toBeGreaterThan(radar.spec.minRange_km);
        expect(plot.range).toBeLessThanOrEqual(radar.range_km);
        visible++;
    }
    expect(visible).toBeGreaterThan(0);
    if (x > 0) expect(visible).toBeLessThan(500);
});

test('a field grazing the edge of the scope cannot fill the contact list with out-of-range rows', () =>
{
    const observer = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
    const encounter = createEncounter(1979035763, [observer], edge(5950));
    const radar = observer.sensors.radar;
    radar.on = true;
    radar.range_km = 5300;
    const samples = [];
    for (let time = 1; time <= 420; time++)
    {
        stepEncounter(encounter, 1);
        for (const look of observer.units.avionics.cms.Looks)
        {
            if (look.Sensor === eTrackSource.Radar && look.Source !== null && look.Detected)
                samples.push(look.Range_km!);
        }
    }
    expect(samples.filter(range => range > radar.range_km)).toEqual([]);
    expect(observer.sensors.contacts.Records.filter(row => row.number)).toHaveLength(0);
});

test('draws inside the blind centre never scatter back into the display', () =>
{
    const own = at(1, 0, 0);
    const radar = { ...createRadar(), range_km: 5300, on: true };
    const environment = edge(0);
    const random = createRng(7);
    const dt = radarFrame(radar);
    stepRadar(radar, own, [], environment, 1, dt, random);
    const field = searchFalseLaws(radar, own, [], environment, dt, random)[1];
    for (let n = 0; n < 20; n++)
    {
        let draws = 0;
        // A field point at the observer, followed by the usual display scatter.
        expect(field.Draw(() => ++draws <= 2 ? 0 : random())).toBeNull();
    }
});

test('an existing noise point outside a narrower display gets no new observation', () =>
{
    const observer = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
    const encounter = createEncounter(7, [observer]);
    const radar = observer.sensors.radar;
    radar.on = true;
    radar.range_km = 5300;
    const noise = observer.units.avionics.radar.Ghosts;
    const inputs = frame(0);
    fix(inputs, null, point(4500));
    const plot = inputs.Looks[0].Plot as RadarPlot;
    const birth = frame(0);
    noise.Sample(birth, OWN, [{
        Plots: 5, Typical: plot, Gate: RangedGhostGate(1e-15, plot, 1),
        Draw: () => ({ Plot: plot, Vel: OWN.vel }),
    }], () => true, createRng(1));
    expect(noise.Active).toBeGreaterThan(0);
    const keys = new Set(birth.Looks.map(look => look.Source));
    radar.range_km = 2000;
    for (let i = 0; i <= Math.ceil(radarFrame(radar)); i++)
    {
        stepEncounter(encounter, 1);
        expect(observer.units.avionics.cms.Looks.filter(look => keys.has(look.Source))).toEqual([]);
    }
    expect(noise.Active).toBe(0);
});
