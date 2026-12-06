import { fixture, onWatchDuel, stepHunterDuel } from '../fixtures/hunter';
import { expect, test } from 'vitest';
import { SIM_DT } from '../../src/sim/clock';
import { createEncounter, stepEncounter } from '../../src/sim/ship/encounter';
import { eStandardIdentity } from '../../src/sim/ship/enums';
import { eTrackStatus } from '../../src/sim/sensors/enums';

test('a silent patrol flies burn, coast, burn to each waypoint, then on to the next', () => {
  const { ship, patrol } = fixture();
  const encounter = createEncounter(1, [ship]);
  const visited: number[] = [];
  let burning = 0;
  let coasting = 0;
  const steps = 7_200 / SIM_DT;
  for (let i = 0; i < steps; ++i) {
    stepEncounter(encounter, SIM_DT);
    const at = patrol.findIndex((p) => Math.hypot(ship.helm.s.pos.x - p.x, ship.helm.s.pos.y - p.y) < 20);
    if (at >= 0 && visited[visited.length - 1] !== at) visited.push(at);
    if (ship.helm.thrust > 0.01) burning++;
    if (ship.helm.orderKind === 'coast') coasting++;
  }
  // It stands on each waypoint in turn.
  expect(visited.slice(0, 3)).toEqual([0, 1, 2]);
  // A coasting ship is dark to infrared: the drive is off most of the time.
  expect(coasting / steps).toBeGreaterThan(0.4);
  expect(burning / steps).toBeLessThan(0.5);
  expect(ship.sensors.radar.on).toBe(false);
});

test.each([true, false])('her own emissions give her away: the captain attacks with or without her reply, XPDR %s', xpdr => {
  const duel = onWatchDuel();
  duel.playerHelm.push({ kind: 'transponder', on: xpdr });
  duel.playerHelm.push({ kind: 'radar', on: true });
  // Identity logic, not pace: time enough to look her over, recognise her and work up a shot.
  for (let i = 0; i < 600 / SIM_DT && duel.encounter.torpedoes.length === 0; ++i) stepHunterDuel(duel);
  const launches = duel.encounter.torpedoes.filter(round => round.ownerId === duel.raider.id);
  expect(launches.length).toBeGreaterThan(0);
  const opponent = duel.raider.sensors.tracker.tracks.find(track => track.key === duel.player.id);
  expect(opponent).toBeDefined();
  expect(launches.every(round => round.trackNumber === opponent!.number)).toBe(true);
  if (!xpdr) {
    // No reply to its interrogation: her radar set and her navy's IFF mode, heard by its ESM, name
    // her navy (§5.6). Lighting her radar turned her from hunter into prey.
    expect(opponent!.iff ?? null).toBeNull();
    expect(opponent!.identity).toBe(eStandardIdentity.Hostile);
    expect(opponent!.clues?.some(clue => clue.includes('blue IFF mode'))).toBe(true);
  }
});

test('a public launch declaration identifies the firing faction only on an independently observed track', () => {
  const duel = onWatchDuel();
  // Keep the setup independent of the captain's probabilistic early shot and emission choices.
  for (const tube of duel.raider.weapons.tubes) tube.readyAt = Infinity;
  duel.playerHelm.push({ kind: 'transponder', on: false });
  duel.playerHelm.push({ kind: 'radar', on: true });
  for (let i = 0; i < 300 / SIM_DT; i++) stepHunterDuel(duel);
  expect(duel.raider.weapons.totalLaunches).toBe(0);
  for (const tube of duel.raider.weapons.tubes) tube.readyAt = 0;
  const assigned = duel.player.sensors.tracker.tracks.find(t => t.key === duel.raider.id && t.status === eTrackStatus.Confirmed)!;
  duel.playerHelm.push({ kind: 'launch', track: assigned.number });
  // The raider answers once its own track is precise enough to shoot (seeker chance times warhead, weighed by roulette).
  for (let i = 0; i < 900 / SIM_DT && duel.raider.weapons.totalLaunches === 0; i++) stepHunterDuel(duel);
  const seen = duel.raider.sensors.tracker.tracks.find(t => t.key === duel.player.id && t.status === eTrackStatus.Confirmed)!;
  expect(seen.declaredSide).toBe('blue');
  expect(seen.iff).toBeNull();
  // No IFF reply ever: a name, if it has one by now, came from her fingerprint, not a reply.
  expect(seen.lastIff).toBeUndefined();
  expect(duel.player.transponder.on).toBe(false);
  expect(duel.encounter.torpedoes.some(t => t.ownerId === duel.raider.id && t.trackNumber === seen.number)).toBe(true);
});
