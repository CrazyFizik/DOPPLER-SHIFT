import { expect, test } from 'vitest';
import { createRng } from '../../../src/sim/rng';
import { eTrackSource } from '../../../src/sim/sensors/enums';
import { RadarControls } from '../../../src/sim/sensors/units/RadarControls';
import { SearchSweep } from '../../../src/sim/sensors/radar/SearchSweep';
import { SearchRadar } from '../../../src/sim/sensors/units/SearchRadar';
import { createEncounter, emptyEnvironment, stepEncounter } from '../../../src/sim/ship/encounter';
import { eSide } from '../../../src/sim/ship/enums';
import { createSpaceShip, PlayerHelm } from '../../../src/sim/ship/spaceShip';
import { at } from '../../fixtures/sensors';

function edge(x: number)
{
    const environment = emptyEnvironment();
    environment.fields.push({ center: { x, y: 0 }, radius_km: 1000, vel: { x: 0, y: 0 }, clutterPerFrame: 10 });
    return environment;
}

test.each([5950, 5200, 0])('the raw video of a field at %s km stays on the scope', x =>
{
    const radar = { ...RadarControls.Create(), range_km: 5300, on: true };
    const own = at(1, 0, 0), dt = RadarControls.Frame_s(radar), random = createRng(7);
    let shown = 0;
    for (let n = 0; n < 200; n++)
    {
        for (const plot of SearchSweep.Raw(radar, SearchRadar.Advance(radar, dt), own, [], edge(x), 1, dt, random))
        {
            // Thermal noise fills the whole scope. Clutter keeps to the part of the field in sight.
            if (Math.hypot(plot.pos.x - x, plot.pos.y) > 1_000) continue;
            expect(plot.range).toBeGreaterThan(radar.spec.minRange_km - 3 * plot.errAlong);
            expect(plot.range).toBeLessThanOrEqual(radar.range_km + 3 * plot.errAlong);
            shown++;
        }
    }
    expect(shown).toBeGreaterThan(0);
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
