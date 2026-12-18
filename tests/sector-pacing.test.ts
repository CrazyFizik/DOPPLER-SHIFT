import { expect, test } from 'vitest';
import { advanceSectorFrame, createSectorRun, openMission, openMissions, openRound, radioTimers, SECTOR_TUNING, sendSos } from '../src/game/sector';
import { eMissionKind, eMissionStatus, eReport } from '../src/game/enums';
import { eSide, eUnitStatus } from '../src/sim/ship/enums';

/** SOS, then Fleet Command's answer at once: the tug puts out. */
function sosAnswered(run: Parameters<typeof sendSos>[0]): void {
  sendSos(run);
  if (!run.sos) return;
  run.sos.reply_s = 0;
  advanceSectorFrame(run, run.simulationRate);
}

const TARGET_REWARDS: Readonly<Record<string, number>> = { swift: 100, pike: 150, ravenIIB: 150, sentinel: 250 };

test.each([1, 7, 19])('seed %s progresses through bounded patrol rounds with role-sized rewards', seed => {
  const run = createSectorRun(undefined, seed);
  expect(run.duel.player.helm.s.vel).toEqual({ x: 0, y: 0 });
  // The opening: pass the first mark, which issues the RECON.
  const mark = openMissions(run)[0];
  expect(mark.kind).toBe(eMissionKind.Navigate);
  run.duel.player.helm.s.pos = { ...mark.point! };
  advanceSectorFrame(run, 1);
  expect(mark.status).toBe(eMissionStatus.Done);
  // Then the RECON point short of the zone, which issues the HUNT.
  const recon = openMissions(run)[0];
  expect(recon.kind).toBe(eMissionKind.Recon);
  run.duel.player.helm.s.pos = { ...recon.point! };
  advanceSectorFrame(run, 1);
  for (let round = 0; round < 4; round++) {
    const main = openMissions(run).filter(m => m.kind === eMissionKind.Hunt || m.kind === eMissionKind.Destroy);
    expect(main.length).toBeGreaterThan(0);
    expect(main.length).toBeLessThanOrEqual(2);
    for (const mission of main) {
      const targets = mission.targetIds!.map(id => run.duel.encounter.ships.find(ship => ship.id === id)!);
      const reward = targets.reduce((sum, ship) => sum + (TARGET_REWARDS[ship.blueprint.id] ?? NaN), 0);
      expect(mission.reward).toBe(reward + (mission.kind === eMissionKind.Hunt ? 100 : 0));
      // A new hunting zone has four Swifts and, from round three, a separate patrol leader.
      if (mission.kind === eMissionKind.Hunt && round > 0)
      {
        expect(targets.filter(ship => ship.blueprint.id === 'swift')).toHaveLength(4);
        expect(targets).toHaveLength(round >= SECTOR_TUNING.zones.patrolShipFrom ? 5 : 4);
      }
      expect(targets.length).toBeLessThanOrEqual(5);
      for (const ship of targets) ship.units.hull.structure.Destroy();
    }
    advanceSectorFrame(run, 1);
    expect(main.every(m => m.status === eMissionStatus.Done)).toBe(true);
    expect(run.nextMission_s - run.survived_s).toBe(900);
    expect(run.over).toBe(false);
    // Advance director scheduling explicitly; this checks progression, not travel/combat outcomes.
    for (const id of run.wreckedAt.keys()) run.wreckedAt.set(id, -SECTOR_TUNING.wreck_s);
    advanceSectorFrame(run, 1);
    run.nextMission_s = 0;
    advanceSectorFrame(run, 1);
    expect(run.duel.encounter.ships.filter(ship => ship.identity.side === eSide.Red && !ship.weapons.destroyed).length).toBeLessThanOrEqual(8);
    expect(run.duel.encounter.ships.length).toBeLessThanOrEqual(SECTOR_TUNING.shipsMax);
  }
});

test('Resolute enters on its actual first patrol leg with a speed it can brake inside the sector', () => {
  const run = createSectorRun(undefined, 7);
  run.kills = 3;
  run.random = () => 0.99;
  openMission(run, [6_000, 9_000], 'searcher');
  const ship = run.duel.encounter.ships.find(s => s.blueprint.id === 'sentinel')!;
  expect(ship).toBeDefined();
  const s = ship.helm.s;
  const range = Math.hypot(s.pos.x, s.pos.y);
  expect(range).toBeGreaterThanOrEqual(1_500);
  expect(range).toBeLessThanOrEqual(2_500);
  expect(Math.hypot(s.vel.x, s.vel.y)).toBeCloseTo(0.1, 12);
  expect(s.pos.x * s.vel.x + s.pos.y * s.vel.y).toBeLessThan(0);
  const group = run.command.groups.find(g => g.leader === ship.id)!;
  expect(group.task).toMatchObject({ kind: 'patrol', speed_kms: 0.1 });
  if (group.task.kind !== 'patrol') throw new Error('Expected patrol');
  expect(group.task.route[0]).toEqual(run.duel.player.helm.s.pos);
  const a = ship.helm.flight.view(s).accel;
  expect(0.1 ** 2 / (2 * a)).toBeLessThan(range);
});

test('population pressure keeps the SOS slot and retries a blocked round or reinforcement', () => {
  const run = createSectorRun();
  run.tier = 9;
  for (let i = 0; i < 12; i++) openMission(run, [3_500, 5_500], 'hunt');
  // Squadrons come whole: search pairs fill what the zones leave.
  for (let i = 0; i < 4; i++) openMission(run, [3_500, 5_500], 'searcher');
  expect(run.duel.encounter.ships.filter(s => s.identity.side === eSide.Red).length).toBeGreaterThanOrEqual(SECTOR_TUNING.royalMax - 1);
  const before = run.duel.encounter.ships.length;
  expect(before).toBeLessThanOrEqual(SECTOR_TUNING.shipsMax - SECTOR_TUNING.rescueSlots);
  expect(run.duel.encounter.ships.filter(s => s.identity.side === eSide.Red).length).toBeLessThanOrEqual(8);
  run.nextMission_s = Infinity;
  const missionsBefore = run.missions.length;
  openRound(run);
  expect(run.missions.length).toBe(missionsBefore);
  expect(run.nextMission_s).toBe(60);
  run.kills = 4;
  advanceSectorFrame(run, 1);
  expect(run.nextReinforcementAt).toBe(4);
  run.duel.player.helm.s.pos = { x: 2_000, y: 0 };
  sosAnswered(run);
  expect(run.tugShipId).not.toBeNull();
  expect(run.duel.encounter.ships.length).toBeLessThanOrEqual(SECTOR_TUNING.shipsMax);
});

test('reinforcement dispatch respects both its open mission and the elapsed cooldown', () => {
  const run = createSectorRun(undefined, 19);
  run.kills = 12;
  advanceSectorFrame(run, 1);
  const strike = openMissions(run).find(m => m.kind === eMissionKind.Strike)!;
  expect(strike).toBeDefined();
  expect(run.nextReinforcement_s - run.survived_s).toBe(1_800);
  advanceSectorFrame(run, 1);
  expect(run.missions.filter(m => m.kind === eMissionKind.Strike)).toHaveLength(1);
  for (const id of strike.targetIds!) run.duel.encounter.ships.find(s => s.id === id)!.units.hull.structure.Destroy();
  advanceSectorFrame(run, 1);
  expect(strike.status).toBe(eMissionStatus.Done);
  expect(run.missions.filter(m => m.kind === eMissionKind.Strike)).toHaveLength(1);
  // Exercise the boundary directly, without claiming a long combat replay.
  run.nextReinforcement_s = run.survived_s;
  advanceSectorFrame(run, 1);
  expect(run.missions.filter(m => m.kind === eMissionKind.Strike)).toHaveLength(2);
  expect(openMissions(run).filter(m => m.kind === eMissionKind.Strike)).toHaveLength(1);
});

test.each([false, true])('SOS does not duplicate a %s damaged-ship rescue after arrival', damaged => {
  const run = createSectorRun();
  run.duel.player.helm.s.pos = { x: 2_000, y: 0 };
  if (damaged) run.duel.player.units.flight.mainEngine.ApplyFault(eUnitStatus.Damaged, () => 3600);
  sosAnswered(run);
  const state = run.tug!.Ship.helm.s;
  state.pos = { ...run.duel.player.helm.s.pos };
  state.vel = { ...run.duel.player.helm.s.vel };
  advanceSectorFrame(run, 1);
  expect(run.tug?.Phase).toBe(damaged ? 'alongside' : 'returning');
  expect(run.duel.player.beacon.On).toBe(false);
  expect(radioTimers(run)).toEqual([{
    label: 'TUG', state: damaged ? 'REPAIRS' : 'RTB', until_s: damaged ? run.tug!.RepairUntil_s : null,
  }]);
  const shipId = run.tugShipId;
  const count = run.duel.encounter.ships.length;
  const tug = run.tug;
  sendSos(run);
  expect(run.sos).toBeNull();
  expect(run.tug).toBe(tug);
  expect(run.tugShipId).toBe(shipId);
  expect(run.duel.encounter.ships).toHaveLength(count);
  expect(run.duel.player.transponder.On).toBe(false);
});

test('lost rescue wrecks cannot exceed the total cap and a later call works after space clears', () => {
  const run = createSectorRun();
  run.duel.player.helm.s.pos = { x: 2_000, y: 0 };
  while (run.duel.encounter.ships.length < SECTOR_TUNING.shipsMax) {
    sosAnswered(run);
    const tug = run.duel.encounter.ships.find(s => s.id === run.tugShipId)!;
    tug.units.hull.structure.Destroy();
    advanceSectorFrame(run, 1);
  }
  const nextId = run.nextShipId;
  const intercepts = run.command.intercepts.length;
  sendSos(run);
  expect(run.duel.encounter.ships).toHaveLength(SECTOR_TUNING.shipsMax);
  expect(run.nextShipId).toBe(nextId);
  expect(run.sos).toBeNull();
  expect(run.tugShipId).toBeNull();
  expect(run.duel.player.transponder.On).toBe(false);
  expect(run.duel.player.beacon.On).toBe(false);
  expect(run.command.intercepts).toHaveLength(intercepts);
  expect(run.bulletins.at(-1)?.report).toBe(eReport.TugUnavailable);
  for (const id of run.wreckedAt.keys()) run.wreckedAt.set(id, -SECTOR_TUNING.wreck_s);
  advanceSectorFrame(run, 1);
  sosAnswered(run);
  expect(run.sos).not.toBeNull();
  expect(run.tugShipId).not.toBeNull();
  expect(run.duel.encounter.ships.length).toBeLessThanOrEqual(SECTOR_TUNING.shipsMax);
});
