import { onWatchDuel, stepHunterDuel, contact, DECIDE_TICKS } from '../../fixtures/hunter';
import { expect, test } from 'vitest';
import { SIM_DT } from '../../../src/sim/clock';
import { createEncounter, stepEncounter, TORPEDO_IDS } from '../../../src/sim/ship/encounter';
import { createDefaultFlight } from '../../../src/sim/ship/flightState';
import { applyOrder, createSpaceShip, PlayerHelm } from '../../../src/sim/ship/spaceShip';
import { shipView } from '../../../src/sim/ship/view';
import { eSide } from '../../../src/sim/ship/enums';



test('a launch declaration cannot create an observation, position or pennant for a silent ship', () => {
  const shooter = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, createDefaultFlight(), new PlayerHelm());
  const observer = createSpaceShip(2, { side: eSide.Red, hullNumber: 72 }, createDefaultFlight(), new PlayerHelm());
  // Far enough that the shooter's radiators do not show on its IRST: the shooter is silent and cold.
  observer.helm.s.pos = { x: 40_000, y: 0 };
  shooter.transponder.on = false;
  shooter.sensors.tracker.tracks = [contact(14, { key: 2, pos: { x: 4000, y: 0 } })];
  const encounter = createEncounter(1, [shooter, observer]);
  applyOrder(shooter, { kind: 'launch', track: 14 });
  for (let i = 0; i < 125 / SIM_DT; i++) stepEncounter(encounter, SIM_DT);
  expect(shooter.weapons.totalLaunches).toBe(1);
  const tracks = observer.sensors.tracker.tracks;
  expect(tracks.some(t => t.key === shooter.id)).toBe(false);
  // The call's bearing can name only a track the observer already holds: here the round's motor,
  // seen by IRST on the same bearing (a faint plume looks as much a ship as a round).
  expect(tracks.filter(t => t.declaredSide).every(t => t.key >= TORPEDO_IDS && t.declaredSide === eSide.Blue)).toBe(true);
});

test('switching off a transponder leaves its earlier reply on the same continuous track', () => {
  const duel = onWatchDuel({ reaction_s: 0 });
  duel.playerHelm.push({ kind: 'radar', on: true });
  // The raider's weapons take the LOCK onto the player once they work up a shot (a probe may hold it first).
  const lockedOnPlayer = () => {
    const view = shipView(duel.raider, null, duel.encounter.tick * SIM_DT);
    return view.tracks.find(track => track.number === view.lock)?.iff?.pennant === 'F11';
  };
  for (let i = 0; i < 3_600 / SIM_DT && (i % DECIDE_TICKS !== 0 || !lockedOnPlayer()); ++i) stepHunterDuel(duel);
  const before = shipView(duel.raider, null, duel.encounter.tick * SIM_DT);
  const identified = before.tracks.find(track => track.number === before.lock);
  expect(identified?.iff?.pennant).toBe('F11');
  duel.playerHelm.push({ kind: 'transponder', on: false });
  for (let i = 0; i < 5 / SIM_DT; ++i) stepHunterDuel(duel);
  const after = shipView(duel.raider, null, duel.encounter.tick * SIM_DT);
  const contact = after.tracks.find(track => track.number === before.lock);
  expect(contact?.iff).toBeNull();
  expect(contact?.lastIff?.pennant).toBe('F11');
  expect(after.lock).toBe(before.lock);
});
