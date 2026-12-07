import { duel, raiderTrack } from '../../fixtures/weapons';
import { expect, test } from 'vitest';
import { shipView } from '../../../src/sim/ship/view';
import { SENSOR_TUNING } from '../../../src/sim/sensors/tuning';
import { combatFeedback } from '../../../src/game/combatFeedback';
import { warningText } from '../../../src/game/bridgeWarnings';



test('the receiver distinguishes search emissions, a ship lock and a torpedo lock', () => {
  const { player, raider, encounter, step, order } = duel();
  const warning = () => warningText(shipView(raider));
  expect(warning()).toBe('');
  order({ kind: 'radar', on: true });
  step(4 * SENSOR_TUNING.radar.scan_s);
  expect(warning()).toBe('RADAR EMISSION');
  expect(raider.rwr.lock).toBe(false);
  expect(combatFeedback(encounter, raider.id).filter(r => r.kind === 'lock-warning')).toHaveLength(0);
  order({ kind: 'fireControl', on: true });
  order({ kind: 'lock', track: raiderTrack(player, raider) });
  step(1);
  expect(raider.rwr.lock).toBe(true);
  expect(warning()).toBe('RADAR LOCK');
  expect(warningText({ rwr: { ...raider.rwr, seeker: true } })).toBe('TORPEDO LOCK · RADAR LOCK');
  expect(combatFeedback(encounter, raider.id).filter(r => r.kind === 'lock-warning')).toHaveLength(1);
  order({ kind: 'lock', track: null });
  step(1);
  expect(raider.rwr.lock).toBe(false);
  expect(warning()).toBe('RADAR EMISSION');
  order({ kind: 'radar', on: false });
  step(SENSOR_TUNING.esm.update_s);
  expect(warning()).toBe('');
});
