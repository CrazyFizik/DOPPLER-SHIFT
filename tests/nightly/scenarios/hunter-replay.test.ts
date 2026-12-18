import { onWatchDuel, stepHunterDuel } from '../../fixtures/hunter';
import { expect, test } from 'vitest';
import { SIM_DT } from '../../../src/sim/clock';
import { eSide, eStandardIdentity } from '../../../src/sim/ship/enums';
import { eTrackStatus } from '../../../src/sim/sensors/enums';



test.each([true, false])('the captain distinguishes a confirmed affiliation from a shared equipment clue, XPDR %s', xpdr => {
  const duel = onWatchDuel();
  duel.playerHelm.push({ kind: 'transponder', on: xpdr });
  duel.playerHelm.push({ kind: 'radar', on: true });
  // Hold the same ten-minute opening for both disclosure states.
  for (let i = 0; i < 600 / SIM_DT && duel.encounter.torpedoes.length === 0; ++i) stepHunterDuel(duel);
  const launches = duel.encounter.torpedoes.filter(round => round.ownerId === duel.raider.id);
  const opponent = duel.raider.sensors.contacts.Records.find(track => track.key === duel.player.id);
  expect(opponent).toBeDefined();
  expect(opponent!.status).toBe(eTrackStatus.Confirmed);
  if (!xpdr)
  {
    expect(opponent!.iff ?? null).toBeNull();
    expect(opponent!.lastIff).toBeUndefined();
    expect(opponent!.clues?.some(clue => clue.includes('blue IFF mode'))).toBe(true);
    expect(opponent!.identity).toBe(eStandardIdentity.Unknown);
    expect(opponent!.sideSure).toBe(false);
    expect(launches).toHaveLength(0);
    return;
  }
  expect(opponent!.iff?.side).toBe(eSide.Blue);
  expect(opponent!.identity).toBe(eStandardIdentity.Hostile);
  expect(launches.length).toBeGreaterThan(0);
  expect(launches.every(round => round.trackNumber === opponent!.number)).toBe(true);
});

test('a launch crossing the ship echo cannot tell the other captain the faction of either return', () => {
  const duel = onWatchDuel();
  // Keep the setup independent of the captain's probabilistic early shot and emission choices.
  for (const tube of duel.raider.weapons.tubes) tube.readyAt = Infinity;
  duel.playerHelm.push({ kind: 'transponder', on: false });
  duel.playerHelm.push({ kind: 'radar', on: true });
  for (let i = 0; i < 300 / SIM_DT; i++) stepHunterDuel(duel);
  expect(duel.raider.weapons.totalLaunches).toBe(0);
  const picture = duel.raider.sensors.contacts;
  const independent = picture.RecordByKey(duel.player.id)!;
  expect(independent.status).toBe(eTrackStatus.Confirmed);
  expect(independent.nContacts).toBe(1);
  for (const tube of duel.raider.weapons.tubes) tube.readyAt = 0;
  const assigned = duel.player.sensors.contacts.Records.find(t => t.key === duel.raider.id && t.status === eTrackStatus.Confirmed)!;
  duel.playerHelm.push({ kind: 'launch', track: assigned.number });
  // The round and the ship share a row before separating. An ordinary launch supplies no credentials.
  for (let i = 0; i < 300 / SIM_DT && !picture.BearingOwners.has(independent.reference); i++) stepHunterDuel(duel);
  expect(duel.player.weapons.totalLaunches).toBe(1);
  const group = picture.RecordByKey(duel.player.id)!;
  expect(group.number).toBe(independent.number);
  expect(group.nContacts).toBeGreaterThan(1);
  expect(group.reference).not.toBe(independent.reference);
  expect(picture.BearingOwners.get(independent.reference)).toBe(group.reference);
  expect(group.iff ?? null).toBeNull();
  expect(group.sideSure).not.toBe(true);
  // A response and a split have independent clocks. Follow the borrowed number until the member returns.
  for (let i = 0; i < 300 / SIM_DT && picture.BearingOwners.has(independent.reference); i++) stepHunterDuel(duel);
  const seen = picture.RecordByKey(duel.player.id)!;
  expect(seen.status).toBe(eTrackStatus.Confirmed);
  expect(seen.nContacts).toBe(1);
  expect(seen.number).toBe(independent.number);
  expect(seen.reference).toBe(independent.reference);
  expect(seen.identity).toBe(eStandardIdentity.Unknown);
  expect(seen.iff).toBeNull();
  // No IFF reply ever: a name, if it has one by now, came from her fingerprint, not a reply.
  expect(seen.lastIff).toBeUndefined();
  expect(duel.player.transponder.On).toBe(false);
  expect(duel.raider.weapons.totalLaunches).toBe(0);
});
