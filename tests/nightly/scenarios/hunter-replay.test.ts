import { prepareBay } from '../../fixtures/bay';
import { onWatchDuel, stepHunterDuel } from '../../fixtures/hunter';
import { expect, test } from 'vitest';
import { SIM_DT } from '../../../src/sim/clock';
import { eSide } from '../../../src/sim/ship/enums';
import { eStandardIdentity, eTrackStatus } from '../../../src/sim/sensors/enums';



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
  prepareBay(duel.raider, duel.raider.Bay.Tubes.map(tube => ({ ...tube, readyAt: Infinity })));
  duel.playerHelm.push({ kind: 'transponder', on: false });
  duel.playerHelm.push({ kind: 'radar', on: true });
  for (let i = 0; i < 300 / SIM_DT; i++) stepHunterDuel(duel);
  expect(duel.raider.Wcs.TotalLaunches).toBe(0);
  const picture = duel.raider.sensors.contacts;
  const independent = picture.RecordByKey(duel.player.id)!;
  expect(independent.status).toBe(eTrackStatus.Confirmed);
  expect(independent.nContacts).toBe(1);
  prepareBay(duel.raider, duel.raider.Bay.Tubes.map(tube => ({ ...tube, readyAt: 0 })));
  const assigned = duel.player.sensors.contacts.Records.find(t => t.key === duel.raider.id && t.status === eTrackStatus.Confirmed)!;
  duel.playerHelm.push({ kind: 'launch', track: assigned.number });
  // The round leaves through the echo of its ship. Neither return carries credentials.
  for (let i = 0; i < 300 / SIM_DT; i++) {
    stepHunterDuel(duel);
    for (const row of [picture.RecordByKey(duel.player.id)!, ...picture.Records.filter(r => duel.encounter.torpedoes.some(t => t.id === r.key))]) {
      expect(row.iff ?? null).toBeNull();
      expect(row.identity).not.toBe(eStandardIdentity.Friend);
    }
  }
  expect(duel.player.Wcs.TotalLaunches).toBe(1);
  const seen = picture.RecordByKey(duel.player.id)!;
  expect(seen).toMatchObject({ number: independent.number, reference: independent.reference, status: eTrackStatus.Confirmed });
  // No IFF reply ever: a name, if it has one by now, came from her fingerprint, not a reply.
  expect(seen.lastIff).toBeUndefined();
  expect(duel.player.transponder.On).toBe(false);
  expect(duel.raider.Wcs.TotalLaunches).toBe(0);
});
