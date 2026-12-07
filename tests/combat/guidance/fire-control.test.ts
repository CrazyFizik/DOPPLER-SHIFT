import { duel, raiderTrack } from '../../fixtures/weapons';
import { expect, test } from 'vitest';
import { SIM_DT } from '../../../src/sim/clock';
import { applyOrder, fireControlEffectiveness } from '../../../src/sim/ship/spaceShip';
import { shipView } from '../../../src/sim/ship/view';
import { SENSOR_TUNING } from '../../../src/sim/sensors/tuning';
import { lockInterval } from '../../../src/sim/sensors/radar';
import { eUnitStatus } from '../../../src/sim/ship/enums';
import { eTrackStatus } from '../../../src/sim/sensors/enums';



test('FAST leaves only under the LOCK, and the target hears LAUNCH on the illuminator from the tube', () => {
  const { player, raider, encounter, step, order } = duel();
  order({ kind: 'radar', on: true });
  step(4 * SENSOR_TUNING.radar.scan_s);
  const track = raiderTrack(player, raider);
  // No LOCK: no channel for a semi-active round, the tube stays loaded.
  order({ kind: 'launch', track, tube: 0 });
  step(SIM_DT);
  expect(encounter.torpedoes).toHaveLength(0);
  order({ kind: 'fireControl', on: true });
  order({ kind: 'lock', track });
  step(SIM_DT);
  expect(raider.rwr.lock).toBe(true);
  expect(raider.rwr.launch).toBe(false);
  order({ kind: 'launch', track, tube: 0 });
  step(SIM_DT);
  expect(encounter.torpedoes).toHaveLength(1);
  expect(encounter.torpedoes[0].seekerOn).toBe(false);
  expect(raider.rwr.launch).toBe(true);
  const toPlayer = Math.atan2(player.helm.s.pos.y - raider.helm.s.pos.y, player.helm.s.pos.x - raider.helm.s.pos.x);
  expect(Math.abs(Math.atan2(Math.sin(raider.rwr.launchBearings[0] - toPlayer), Math.cos(raider.rwr.launchBearings[0] - toPlayer)))).toBeLessThan(1e-6);
  // The LOCK dropped: the illumination is gone with it.
  order({ kind: 'lock', track: null });
  order({ kind: 'fireControl', on: false });
  step(SIM_DT);
  expect(raider.rwr.launch).toBe(false);
});

test('fire control holds a track with search off, releases it when disarmed, and never restores a lost track', () => {
  const { player, raider, encounter, step, order } = duel();
  expect(shipView(player).radar).toMatchObject({ on: false, fireControlOn: false });
  order({ kind: 'radar', on: true });
  step(4 * SENSOR_TUNING.radar.scan_s);
  const number = raiderTrack(player, raider);
  order({ kind: 'lock', track: number });
  step(SIM_DT);
  expect(shipView(player).lock).toBeNull();
  expect(raider.rwr.lock).toBe(false);
  order({ kind: 'radar', on: false });
  order({ kind: 'fireControl', on: true });
  step(SENSOR_TUNING.esm.update_s);
  expect(shipView(player).radar).toMatchObject({ on: false, fireControlOn: true });
  expect(raider.rwr).toMatchObject({ radarSignal: false, lock: false });
  order({ kind: 'lock', track: number });
  const track = player.sensors.tracker.tracks.find((item) => item.number === number)!;
  const previousUpdate = track.lastUpdate;
  step(lockInterval(player.sensors.radar) + 1);
  expect(shipView(player).lock).toBe(number);
  expect(track.lastUpdate).toBeGreaterThan(previousUpdate);
  expect(track.iff).toBeUndefined();
  expect(track.lastIff?.pennant).toBe('F72');
  expect(encounter.snapshot.find(signature => signature.id === player.id)?.radar).toBeNull();
  expect(raider.rwr).toMatchObject({ radarSignal: true, lock: true });
  order({ kind: 'radar', on: true });
  step(SIM_DT);
  order({ kind: 'radar', on: false });
  step(SIM_DT);
  expect(shipView(player).lock).toBe(number);
  order({ kind: 'radar', on: true });
  order({ kind: 'fireControl', on: false });
  step(SIM_DT);
  expect(shipView(player).radar).toMatchObject({ on: true, fireControlOn: false });
  expect(shipView(player).lock).toBeNull();
  expect(raider.rwr.lock).toBe(false);
  order({ kind: 'fireControl', on: true });
  step(SIM_DT);
  expect(shipView(player).lock).toBeNull();
  order({ kind: 'lock', track: number });
  step(SIM_DT);
  track.status = eTrackStatus.Lost;
  track.lostAt = 4 * SENSOR_TUNING.radar.scan_s;
  step(SIM_DT);
  expect(player.sensors.radar.lock).toBeNull();
  expect(raider.rwr.lock).toBe(false);
});

test('the fire-control radar is a unit of its own: it locks nothing beyond its range, and fails without the search radar', () => {
  const { player, raider, step, order } = duel();
  order({ kind: 'radar', on: true });
  order({ kind: 'fireControl', on: true });
  step(4 * SENSOR_TUNING.radar.scan_s);
  const number = raiderTrack(player, raider);
  const track = player.sensors.tracker.tracks.find((t) => t.number === number)!;
  const range = player.units.avionics.fireControl.spec.range_km;
  expect(range).toBeGreaterThan(0);
  expect(range).toBeLessThan(player.sensors.radar.spec.maxRange_km);
  // Within range it locks; the same track moved past the fire-control range does not.
  applyOrder(player, { kind: 'lock', track: number });
  expect(player.sensors.radar.lock).toBe(number);
  const own = player.helm.s.pos;
  track.pos = { x: own.x + range * 1.1, y: own.y };
  applyOrder(player, { kind: 'lock', track: number });
  expect(player.sensors.radar.lock).toBeNull();
  // Each radar fails alone.
  player.units.avionics.radar.condition = { status: eUnitStatus.Offline, health: 0 };
  expect(fireControlEffectiveness(player)).toBeGreaterThan(0);
});
