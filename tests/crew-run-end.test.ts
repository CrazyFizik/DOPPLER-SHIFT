import { expect, test } from 'vitest';
import { advanceSectorFrame, blastCountdown, createSectorRun, evacuationCountdown, netReport, requestService, sendSos, SECTOR_TUNING } from '../src/game/sector';
import { combatFeedback } from '../src/game/combatFeedback';
import { eRadioCall, eServiceKind } from '../src/game/enums';
import { loseShip } from '../src/sim/ship/damage';
import { encounterTime, shipLost } from '../src/sim/ship/encounter';
import { eCrewStatus, eShipLoss } from '../src/sim/ship/enums';
import { shipView } from '../src/sim/ship/view';

test('a lost bow ends the run immediately because no crew remain to evacuate', () => {
  const run = createSectorRun();
  loseShip(run.duel.player, eShipLoss.Bow);
  advanceSectorFrame(run, 1);
  expect(run.over).toBe(true);
  expect(run.duel.player.crew.status).toBe(eCrewStatus.Dead);
  expect(combatFeedback(run.duel.encounter, run.duel.player.id).filter(row => row.kind === 'crew-dead')).toHaveLength(1);
});

test.each([eShipLoss.Stern, eShipLoss.Split, eShipLoss.Derelict])('%s ends the run on evacuation, independently of reactor aftermath', loss => {
  const run = createSectorRun();
  const { player, encounter } = run.duel;
  for (const other of encounter.ships) if (other !== player) encounter.Depart(other.id);
  encounter.RestoreClock(60 * 7);
  player.helm.timeTicks = encounter.timeTicks;
  loseShip(player, loss, 7);
  shipLost(encounter, player, loss, 7);
  advanceSectorFrame(run, 1);
  expect(run.over).toBe(false);
  expect(player.crew.status).toBe(eCrewStatus.Evacuating);
  const deadline = player.crew.evacuationAt!;
  expect(deadline).toBeGreaterThanOrEqual(7 + 300);
  expect(deadline).toBeLessThanOrEqual(7 + 900);
  expect(evacuationCountdown(run)).toBeCloseTo(deadline - 8, 8);
  expect(shipView(player, null, encounterTime(encounter)).time).toBe(8);
  expect(run.survived_s).toBe(7);

  // Both sides of the scheduled boundary are real sector steps, with no wall-clock dependency.
  encounter.RestoreClock((Math.ceil(deadline) - 2) * 60);
  advanceSectorFrame(run, 1);
  expect(run.over).toBe(false);
  advanceSectorFrame(run, 1);
  expect(run.over).toBe(true);
  expect(player.crew.status).toBe(eCrewStatus.Evacuated);
  expect(player.crew.resolvedAt).toBe(deadline);
  expect(evacuationCountdown(run)).toBeNull();
  expect(run.survived_s).toBe(7);
  const messages = combatFeedback(encounter, player.id);
  expect(messages.filter(row => row.kind === 'crew-evacuation-started')).toHaveLength(1);
  expect(messages.filter(row => row.kind === 'crew-evacuated').map(row => row.text))
    .toEqual([`CREW EVACUATED, ${player.blueprint.payload.crew} SAFE`]);
  expect(run.bulletins.filter(row => row.text.includes('BUREVESTNIK LOST'))).toHaveLength(1);

  if (loss !== eShipLoss.Derelict) {
    expect(blastCountdown(run)).toBeGreaterThan(0);
    encounter.RestoreClock(Math.ceil(encounter.countdowns[0].at) * 60);
    advanceSectorFrame(run, 1);
    expect(encounter.blasts).toHaveLength(1);
    expect(player.crew.status).toBe(eCrewStatus.Evacuated);
    expect(player.crew.resolvedAt).toBe(deadline);
  } else {
    expect(encounter.countdowns).toEqual([]);
    advanceSectorFrame(run, 3);
  }
  expect(combatFeedback(encounter, player.id).filter(row => row.kind === 'crew-evacuated')).toHaveLength(1);
  expect(run.bulletins.filter(row => row.text.includes('BUREVESTNIK LOST'))).toHaveLength(1);
  expect(run.survived_s).toBe(7);
});

test('a prompt reactor loss resolves crew death and ends the run on the first sector step', () => {
  const run = createSectorRun();
  const { player, encounter } = run.duel;
  loseShip(player, eShipLoss.Reactor, 0);
  advanceSectorFrame(run, 1);
  expect(run.over).toBe(true);
  expect(player.crew.status).toBe(eCrewStatus.Dead);
  expect(encounter.blasts).toHaveLength(1);
  expect(evacuationCountdown(run)).toBeNull();
});

test('a lost bridge cannot request service or transmit new calls while its crew evacuate', () => {
  const run = createSectorRun();
  const player = run.duel.player;
  player.helm.s.pos = { x: SECTOR_TUNING.anchorage.x + 10_000, y: SECTOR_TUNING.anchorage.y };
  loseShip(player, eShipLoss.Derelict, 0);
  shipLost(run.duel.encounter, player, eShipLoss.Derelict, 0);
  expect(run.over).toBe(false);
  expect(requestService(run, eServiceKind.Repair)).toBe(false);
  expect(requestService(run, eServiceKind.Supply)).toBe(false);
  expect(netReport(run, eRadioCall.Ready)).toBeNull();
  sendSos(run);
  expect(run.sos).toBeNull();
  expect(player.beacon.On).toBe(false);
  expect(player.transponder.On).toBe(false);
});

test('a distant NPC remains until its pending evacuation and reactor aftermath are resolved', () => {
  const run = createSectorRun();
  const { encounter, player } = run.duel;
  const npc = encounter.ships.find(ship => ship !== player)!;
  npc.helm.s.pos = { x: player.helm.s.pos.x + 2 * SECTOR_TUNING.cull_km, y: player.helm.s.pos.y };
  loseShip(npc, eShipLoss.Split, 0);
  shipLost(encounter, npc, eShipLoss.Split, 0);
  advanceSectorFrame(run, 1);
  expect(encounter.ships).toContain(npc);
  encounter.RestoreClock(Math.ceil(npc.crew.evacuationAt!) * 60);
  advanceSectorFrame(run, 1);
  expect(npc.crew.status).toBe(eCrewStatus.Evacuated);
  expect(encounter.ships).toContain(npc);
  expect(combatFeedback(encounter, player.id).some(row => row.kind.startsWith('crew-'))).toBe(false);
  encounter.RestoreClock(Math.ceil(encounter.countdowns.find(entry => entry.shipId === npc.id)!.at) * 60);
  advanceSectorFrame(run, 1);
  expect(encounter.blasts.some(blast => blast.shipId === npc.id)).toBe(true);
  expect(npc.crew.status).toBe(eCrewStatus.Evacuated);
});
