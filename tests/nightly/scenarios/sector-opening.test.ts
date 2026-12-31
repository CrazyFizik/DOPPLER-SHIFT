import '../../fixtures/coldShips';
import { ContactQueries } from '../../../src/sim/sensors/picture/ContactQueries';
// A player who sits quiet at New Khiva is
// not found by the first patrol within the first game hour, and hears that patrol first.
import { expect, test } from 'vitest';
import { advanceSectorFrame, createSectorRun } from '../../../src/game/sector';
import { eTrackStatus } from '../../../src/sim/sensors/enums';
import { eSide } from '../../../src/sim/ship/enums';
import type { SpaceShip } from '../../../src/sim/ship/spaceShip';

const HOUR_S = 3_600;

// A truth key records plot provenance, not a verified hull association. An incorrectly located
// PCL echo can retain the player's key: the referee also requires the actual hull to fit the
// contact's existing position/bearing gate, with the same uncertainty the simulation uses for IFF.
function confirmedContact(observer: SpaceShip, target: SpaceShip, time: number): boolean {
  return observer.sensors.contacts.Records.some(track => track.key === target.id
    && track.status === eTrackStatus.Confirmed
    && ContactQueries.InGate(track, observer.helm.s.pos, target.helm.s.pos, time));
}

test.each([1, 7, 19])('seed %s: a quiet start stays unconfirmed for an hour and hears the patrol first', seed => {
  const run = createSectorRun(undefined, seed);
  const { player, encounter } = run.duel;
  let firstBearing_s: number | null = null;
  for (let s = 0; s < HOUR_S; s++) {
    advanceSectorFrame(run, 1);
    for (const ship of encounter.ships) {
      if (ship.identity.side !== eSide.Red) continue;
      const found = confirmedContact(ship, player, run.survived_s);
      expect(found, `${ship.identity.name} confirmed the player at ${run.survived_s} s`).toBe(false);
    }
    if (firstBearing_s === null && encounter.ships.some(ship => ship.identity.side === eSide.Red
      && confirmedContact(player, ship, run.survived_s))) firstBearing_s = run.survived_s;
  }
  expect(run.over).toBe(false);
  expect(firstBearing_s, 'the player never confirmed the patrol').not.toBeNull();
  console.log(`seed ${seed}: first confirmed bearing on the patrol at ${firstBearing_s} s`);
}, 120_000);
