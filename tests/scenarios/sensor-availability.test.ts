import { duel } from '../fixtures/weapons';
import { expect, test } from 'vitest';
import { SensorTuning } from '../../src/sim/sensors/SensorTuning';
import { eTrackStatus } from '../../src/sim/sensors/enums';



test('each passive receiver is a unit of its own, and the CMS turns their returns into tracks', () => {
  // IRST offline: no infrared bearings, while ESM still hears the raider's radar.
  {
    const { player, raider, step } = duel();
    raider.sensors.radar.on = true;
    player.units.avionics.irst.SetSwitchedOff(true);
    step(4 * SensorTuning.radar.scan_s);
    const sources = player.sensors.contacts.Records.filter((t) => t.key === raider.id).flatMap((t) => t.sources);
    expect(sources).toContain('E');
    expect(sources).not.toContain('I');
  }
  // All shipboard observations, including raw returns and warning bearings, need the CMS.
  {
    const { player, raider, step } = duel();
    raider.sensors.radar.on = true;
    player.ApplyOrder({ kind: 'radar', on: true });
    player.units.avionics.cms.SetSwitchedOff(true);
    step(4 * SensorTuning.radar.scan_s);
    expect(player.sensors.contacts.Records.filter((t) => t.status !== eTrackStatus.Lost)).toHaveLength(0);
    expect(player.sensors.radar.afterglow).toEqual([]);
    expect(player.rwr.radarSignal).toBe(false);
    expect(player.sensors.radar.on).toBe(true);
    expect(raider.rwr.radarSignal).toBe(true);
  }
});
