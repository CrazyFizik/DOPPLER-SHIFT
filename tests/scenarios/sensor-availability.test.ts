import { duel } from '../fixtures/weapons';
import { expect, test } from 'vitest';
import { SENSOR_TUNING } from '../../src/sim/sensors/tuning';
import { eUnitStatus } from '../../src/sim/ship/enums';
import { eTrackStatus } from '../../src/sim/sensors/enums';



test('each passive receiver is a unit of its own, and the CMS turns their returns into tracks', () => {
  // IRST offline: no infrared bearings, while ESM still hears the raider's radar.
  {
    const { player, raider, step } = duel();
    raider.sensors.radar.on = true;
    player.units.avionics.irst.condition = { status: eUnitStatus.Offline, health: 0 };
    step(4 * SENSOR_TUNING.radar.scan_s);
    const sources = player.sensors.tracker.tracks.filter((t) => t.key === raider.id).flatMap((t) => t.sources);
    expect(sources).toContain('E');
    expect(sources).not.toContain('I');
  }
  // CMS offline: no track forms, but our radar's own display still shows its echoes and the
  // ESM's radar warning receiver still hears the raider's radar.
  {
    const { player, raider, step, order } = duel();
    raider.sensors.radar.on = true;
    order({ kind: 'radar', on: true });
    player.units.avionics.cms.condition = { status: eUnitStatus.Offline, health: 0 };
    step(4 * SENSOR_TUNING.radar.scan_s);
    expect(player.sensors.tracker.tracks.filter((t) => t.status !== eTrackStatus.Lost)).toHaveLength(0);
    expect(player.sensors.radar.afterglow.length).toBeGreaterThan(0);
    expect(player.rwr.radarSignal).toBe(true);
  }
});
