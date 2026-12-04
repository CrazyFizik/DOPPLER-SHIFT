import { expect, test } from 'vitest';
import { combatFeedback } from '../src/game/combatFeedback';
import { SIM_DT } from '../src/sim/clock';
import { createEncounter, stepEncounter } from '../src/sim/ship/encounter';
import { createDefaultFlight } from '../src/sim/ship/flightState';
import { applyOrder, createSpaceShip, PlayerHelm, stockTorpedoes } from '../src/sim/ship/spaceShip';
import { updateTracker } from '../src/sim/sensors/tracker';
import { COMBAT_REPORT_LIMIT, reportCombat } from '../src/sim/weapons/combatReport';
import type { Torpedo } from '../src/sim/weapons/torpedo';
import { TORPEDOES } from '../src/sim/weapons/torpedoBlueprints';
import { eSeekerMode } from '../src/sim/weapons/enums';
import { eSide } from '../src/sim/ship/enums';
import { eRangeSensor } from '../src/sim/sensors/enums';

test('successful launches start at W01 even with a partial magazine and retain their sequence after restock', () => {
  const ship = createSpaceShip(1, { side: eSide.Red, hullNumber: 72 }, createDefaultFlight(), new PlayerHelm());
  const encounter = createEncounter(1, [ship]);
  for (const time of [-120, -60, 0]) {
    updateTracker(ship.sensors.tracker, [{
      kind: eRangeSensor.Radar, objectId: 2, pos: { x: 8000, y: 0 }, radial: 0, errRadial: 0.01, amplitude: 20, perRcs: 10, bearing: 0, range: 8000, errAlong: 1, errCross: 1, snr: 10, accuracy_km: 1, refinement: 0.02,
    }], [], time, ship.helm.s.pos);
  }
  const track = ship.sensors.tracker.tracks[0].number;
  for (const stock of [4, 0, 8]) {
    stockTorpedoes(ship, { fast: stock, arm: 0 });
    applyOrder(ship, { kind: 'launch', track });
    stepEncounter(encounter, SIM_DT);
  }
  expect(encounter.torpedoes.map(t => t.launchNumber)).toEqual([1, 2]);
  expect(combatFeedback(encounter, ship.id).map(r => r.weapon)).toEqual([1, 2]);
  expect(ship.weapons.magazine).toBe(7);
});

test('miss and expiry give each owner one distinct terminal report at the exact game tick', () => {
  const owner = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, createDefaultFlight(), new PlayerHelm());
  // A hostile 100 km down the line: the first round's active seeker holds it while opening past.
  const target = createSpaceShip(2, { side: eSide.Red, hullNumber: 72 }, createDefaultFlight(), { orders: () => [] });
  target.helm.s = { ...target.helm.s, pos: { x: 100, y: 10_000 }, vel: { x: 0, y: 0 } };
  const encounter = createEncounter(1, [owner, target]);
  const shot: Torpedo = {
    id: encounter.nextTorpedoId++, launchNumber: 1, ownerId: owner.id, trackNumber: 7, pos: { x: 0, y: 10_000 },
    vel: { x: -1, y: 0 }, deltaVLeft: 0, homing: null, seekerOn: true, type: 'fast', mode: eSeekerMode.Active, closest: null, burning: false, launched: 0,
    aim: { pos: { x: 100, y: 10_000 }, vel: { x: 0, y: 0 }, time: 0 },
  };
  encounter.torpedoes.push(shot, {
    // Far from everything; its only fix was the launch, its type's life ago.
    ...shot, id: encounter.nextTorpedoId++, launchNumber: 2, pos: { x: 1_000_000, y: 0 }, launched: -TORPEDOES.fast.life_s,
    aim: { pos: { x: 1_000_100, y: 0 }, vel: { x: 0, y: 0 }, time: -TORPEDOES.fast.life_s },
  });
  stepEncounter(encounter, SIM_DT);
  stepEncounter(encounter, SIM_DT);
  expect(encounter.torpedoes).toHaveLength(0);
  expect(combatFeedback(encounter, owner.id).map(r => [r.time, r.kind, r.weapon])).toEqual([
    [SIM_DT, 'miss', 1], [SIM_DT, 'expired', 2],
  ]);
  expect(combatFeedback(encounter, 2)).toHaveLength(0);
});

test('each bridge keeps a bounded chronologically ordered log with stable IDs across retention', () => {
  const encounter = createEncounter(1, []);
  for (let i = 1; i <= COMBAT_REPORT_LIMIT; i++) {
    reportCombat(encounter.combatReports, 1, i, { kind: 'lock-warning' });
  }
  const prior = combatFeedback(encounter, 1);
  reportCombat(encounter.combatReports, 2, 100, { kind: 'damage', hull: 0, casualty: null });
  expect(combatFeedback(encounter, 1)).toBe(prior);
  reportCombat(encounter.combatReports, 1, 101, { kind: 'defence' });
  const next = combatFeedback(encounter, 1);
  expect(next).toHaveLength(COMBAT_REPORT_LIMIT);
  expect(next[0].id).toBe(2);
  expect(next.at(-1)).toMatchObject({ id: COMBAT_REPORT_LIMIT + 1, time: 101, kind: 'defence' });
  expect(prior[0].id).toBe(1);
  expect(combatFeedback(createEncounter(1, []), 1)).toHaveLength(0);
});
