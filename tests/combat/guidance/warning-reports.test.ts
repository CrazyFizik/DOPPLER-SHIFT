import { duel, raiderTrack } from '../../fixtures/weapons';
import { expect, test } from 'vitest';
import { shipView } from '../../../src/sim/ship/view';
import { SensorTuning } from '../../../src/sim/sensors/SensorTuning';
import { combatFeedback } from '../../../src/game/combatFeedback';
import { radarHeard, warningText } from '../../../src/game/bridgeWarnings';

test('the receiver distinguishes search emissions, a ship lock and a torpedo lock', () => {
  const { player, raider, encounter, step, order } = duel();
  const warning = () => warningText(shipView(raider));
  expect(warning()).toBe('');
  order({ kind: 'radar', on: true });
  step(4 * SensorTuning.radar.scan_s);
  expect(warning()).toBe('RADAR EMISSION');
  expect(raider.rwr.lock).toBe(false);
  expect(combatFeedback(encounter, raider.id).filter(r => r.kind === 'lock-warning')).toHaveLength(0);
  order({ kind: 'fireControl', on: true });
  order({ kind: 'lock', track: raiderTrack(player, raider) });
  step(1);
  expect(raider.rwr.lock).toBe(true);
  expect(warning()).toBe('RADAR LOCK');
  expect(warningText({ time: shipView(raider).time, rwr: { ...raider.rwr, seeker: true } })).toBe('TORPEDO LOCK / RADAR LOCK');
  expect(combatFeedback(encounter, raider.id).filter(r => r.kind === 'lock-warning')).toHaveLength(1);
  order({ kind: 'lock', track: null });
  step(1);
  expect(raider.rwr.lock).toBe(false);
  expect(warning()).toBe('RADAR EMISSION');
  order({ kind: 'radar', on: false });
  step(SensorTuning.esm.update_s);
  expect(raider.rwr.radarSignal).toBe(false);
  expect(warning()).toBe('RADAR EMISSION');
  step(SensorTuning.esm.signalHold_s);
  expect(warning()).toBe('');
});

test('brief gaps at x60 keep the lamp and warning visible but never delay a threat', () => {
  const { player } = duel();
  const receiver = { ...player.rwr, radarSignal: false, lastRadarAt: 100 };
  // A third of a second of real time can span twenty quiet ESM samples.
  for (let time = 100; time <= 120; time++) {
    const view = { time, rwr: { ...receiver, radarSignal: time === 100 } };
    expect(radarHeard(view)).toBe(true);
    expect(warningText(view)).toBe('RADAR EMISSION');
  }
  const at = (time: number, alerts: Partial<typeof receiver>) => warningText({ time, rwr: { ...receiver, ...alerts } });
  expect(at(105, { lock: true })).toBe('RADAR LOCK');
  expect(at(106, { launch: true })).toBe('LAUNCH / ILLUMINATED');
  expect(at(107, { seeker: true })).toBe('TORPEDO LOCK');
  expect(at(108, {})).toBe('RADAR EMISSION');
  expect(at(125, {})).toBe('');
});
