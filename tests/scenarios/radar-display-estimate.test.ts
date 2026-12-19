import { ContactQueries } from '../../src/sim/sensors/picture/ContactQueries';
import { cmsPicture } from '../fixtures/sensors';
import { duel } from '../fixtures/weapons';
import { expect, test } from 'vitest';
import { createRng } from '../../src/sim/rng';
import { rawReturns } from '../../src/sim/sensors/radar';
import { stepEncounter } from '../../src/sim/ship/encounter';
import { SENSOR_TUNING } from '../../src/sim/sensors/tuning';
import { eObservationChannel, eTrackStatus } from '../../src/sim/sensors/enums';

test('search paint scatters around the first confirmed estimate, including its error', () =>
{
    const { player, raider, encounter, order } = duel();
    raider.transponder.Switch(false);
    order({ kind: 'radar', on: true });
    const picture = cmsPicture(player);
    const confirmed = () => picture.Records.find(t => t.key === raider.id && t.status === eTrackStatus.Confirmed && t.pos);
    let time = 0;
    while (time < 4 * SENSOR_TUNING.radar.scan_s && !confirmed())
    {
        stepEncounter(encounter, 1);
        time++;
    }
    const estimate = ContactQueries.Position(confirmed()!, time)!;
    const truth = raider.helm.s.pos;
    const error = Math.hypot(estimate.x - truth.x, estimate.y - truth.y);
    expect(error).toBeGreaterThan(10);
    const looks = player.units.avionics.cms.Looks.filter(look =>
        look.Detected && look.Channel === eObservationChannel.Search && look.Source === raider.id);
    expect(looks).toHaveLength(1);
    expect(player.sensors.radar.afterglow.some(dot => dot.time === time)).toBe(true);

    // A single painted dot can land closer to truth by chance. Sample only the display noise.
    const random = createRng(5);
    const count = 256;
    let x = 0;
    let y = 0;
    for (let i = 0; i < count; i++)
    {
        const [dot] = rawReturns(player.sensors.radar.spec, looks, look => picture.EstimateOf(look.Source!, time), [], random);
        x += dot.x;
        y += dot.y;
    }
    expect(Math.hypot(x / count - estimate.x, y / count - estimate.y)).toBeLessThan(error / 2);
});
