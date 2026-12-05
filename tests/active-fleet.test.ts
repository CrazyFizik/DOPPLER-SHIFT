import { expect, test } from 'vitest';
import data from '../data/ships.json';
import { SHIPS, readShipBlueprints } from '../src/sim/blueprints';
import { readFleetProjects } from '../src/sim/fleetBlueprints';
import { advanceSectorFrame, createSectorRun, openRound, requestService, sendSos, SECTOR_TUNING } from '../src/game/sector';
import { eMissionKind, eServiceKind } from '../src/game/enums';
import { eSide } from '../src/sim/ship/enums';

/** SOS, then Fleet Command's answer at once: the tug puts out. */
function sosAnswered(run: Parameters<typeof sendSos>[0]): void {
  sendSos(run);
  if (!run.sos) return;
  run.sos.reply_s = 0;
  advanceSectorFrame(run, run.simulationRate);
}

const ACTIVE = ['bogatyr', 'burevestnik', 'pike', 'sentinel', 'swift', 'trader'];

test('the playable catalogue contains only the six engineered projects', () => {
  expect(Object.keys(SHIPS).sort()).toEqual(ACTIVE);
});

test('sparse navy rosters accept the actual commissioned classes without inventing heavy ships', () => {
  const designs = readShipBlueprints(Object.fromEntries(Object.entries(data.ships).filter(([id]) => ACTIVE.includes(id))));
  const fleet = readFleetProjects({
    imperial: { corvette: ['burevestnik'], auxiliary: ['bogatyr'] },
    royal: { boat: ['swift'], patrolShip: ['pike'], frigate: ['sentinel'] },
  }, designs);
  expect(fleet.combatProjects.royal.smallCraft.map(bp => bp.id)).toEqual(['swift']);
  expect(fleet.combatProjects.royal.frigate.map(bp => bp.id)).toEqual(['sentinel']);
  expect(fleet.combatProjects.royal.corvette).toEqual([]);
  expect(fleet.combatProjects.royal.destroyer).toEqual([]);
  expect(fleet.combatProjects.imperial.smallCraft).toEqual([]);
});

test.each([4, 8, 14, 40])('later rounds and %s kills keep commissioning supported Royal projects', kills => {
  const run = createSectorRun(undefined, kills);
  run.kills = kills;
  run.tier = 9;
  openRound(run);
  advanceSectorFrame(run, 1);
  const royal = run.duel.encounter.ships.filter(ship => ship.identity.side === eSide.Red);
  expect(royal.length).toBeGreaterThan(1);
  expect(royal.every(ship => ['swift', 'pike', 'sentinel'].includes(ship.blueprint.id))).toBe(true);
  expect(run.missions.some(mission => mission.kind === eMissionKind.Convoy)).toBe(false);
  if (!run.missions.some(mission => mission.kind === eMissionKind.Strike)) {
    expect(royal.length + 1 + SECTOR_TUNING.escalation.escortBoats).toBeGreaterThan(SECTOR_TUNING.royalMax);
    expect(run.nextReinforcementAt).toBe(SECTOR_TUNING.escalation.reinforcementFrom);
  }
  expect(run.over).toBe(false);
});

test('the reduced catalogue preserves supply, repair and the commissioned SOS tug', () => {
  const run = createSectorRun();
  run.duel.player.helm.s.pos = { x: 2_000, y: 0 };
  expect(requestService(run, eServiceKind.Supply)).toBe(true);
  expect(requestService(run, eServiceKind.Repair)).toBe(true);
  expect(run.services.supply).toBeDefined();
  expect(run.services.repair).toBeDefined();
  sosAnswered(run);
  const tug = run.duel.encounter.ships.find(ship => ship.id === run.tugShipId)!;
  expect(tug.blueprint).toBe(SHIPS.bogatyr);
  expect(tug.identity.side).toBe(eSide.Blue);
});
