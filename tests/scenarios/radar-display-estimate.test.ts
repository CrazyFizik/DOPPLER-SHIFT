import { expect, test } from 'vitest';
import { duel } from '../fixtures/weapons';
import { SensorTuning } from '../../src/sim/sensors/SensorTuning';
import { eObservationChannel } from '../../src/sim/sensors/enums';
import { stepEncounter } from '../../src/sim/ship/encounter';

function watch(display: boolean)
{
    const { player, raider, encounter, order } = duel();
    raider.transponder.Switch(false);
    order({ kind: 'radar', on: true });
    player.sensors.radar.display = display;
    const looks = [];
    for (let t = 1; t <= 4 * SensorTuning.radar.scan_s; t++)
    {
        stepEncounter(encounter, 1);
        for (const look of player.Cms.Looks)
            if (look.Channel === eObservationChannel.Search && look.Source === raider.id)
                looks.push([t, look.Detected, look.Bearing, look.Range_km]);
    }
    const row = player.sensors.contacts.Records.find(r => r.key === raider.id);
    expect(looks.length).toBeGreaterThan(2);
    expect(row?.pos).toBeTruthy();
    return { paint: player.sensors.radar.afterglow, looks, point: row!.pos, quality: row!.quality };
}

test('an echo is painted at its first look, before the contact exists', () =>
{
    const live = watch(true);
    expect(live.paint.length).toBeGreaterThan(0);
    expect(live.paint[0].time).toBeLessThan(Number(live.looks[2][0]));
});

test('drawing individual returns cannot alter the observations or the shared estimate', () =>
{
    const visible = watch(true);
    const hidden = watch(false);
    expect(hidden).toEqual({ ...visible, paint: [] });
});
