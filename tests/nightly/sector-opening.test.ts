// The opening's promise (sector-generation 9, stage 1): a player who sits quiet at New Khiva is
// not found by the first patrol within the first game hour, and hears that patrol first.
import { expect, test } from 'vitest';
import { advanceSectorFrame, createSectorRun } from '../../src/game/sector';
import { eTrackStatus } from '../../src/sim/sensors/enums';
import { eSide } from '../../src/sim/ship/enums';

const HOUR_S = 3_600;

test.each([1, 7, 19])('seed %s: a quiet start stays unconfirmed for an hour and hears the patrol first', seed => {
  const run = createSectorRun(undefined, seed);
  const { player, encounter } = run.duel;
  let firstBearing_s: number | null = null;
  for (let s = 0; s < HOUR_S; s++) {
    advanceSectorFrame(run, 1);
    for (const ship of encounter.ships) {
      if (ship.identity.side !== eSide.Red) continue;
      const found = ship.sensors.tracker.tracks.some(track => track.key === player.id && track.status === eTrackStatus.Confirmed);
      expect(found, `${ship.identity.name} confirmed the player at ${run.survived_s} s`).toBe(false);
    }
    if (firstBearing_s === null && player.sensors.tracker.tracks.some(track => track.status === eTrackStatus.Confirmed
      && encounter.ships.some(ship => ship.id === track.key && ship.identity.side === eSide.Red))) firstBearing_s = run.survived_s;
  }
  expect(run.over).toBe(false);
  expect(firstBearing_s, 'the player never confirmed the patrol').not.toBeNull();
  console.log(`seed ${seed}: first confirmed bearing on the patrol at ${firstBearing_s} s`);
}, 120_000);
