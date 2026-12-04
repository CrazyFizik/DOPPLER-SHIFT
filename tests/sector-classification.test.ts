import { afterEach, expect, test, vi } from 'vitest';
import { eSide } from '../src/sim/ship/enums';
import { eMissionKind } from '../src/game/enums';

// Commission different exact types in the existing Royal patrol and capital slots.
function commissionRoyal(lancerClass: 'patrolCraft' | 'torpedoBoat') {
  vi.doMock('../data/ships.json', async (importOriginal) => {
    const { default: data } = await importOriginal<{ default: typeof import('../data/ships.json') }>();
    const { ships, fleetProjects } = data;
    return { default: {
      ...data,
      ships: { ...ships,
        lancer: { ...ships.lancer, fleetClass: lancerClass },
        swift: { ...ships.swift, fleetClass: 'fastAttackCraft' },
        sovereign: { ...ships.sovereign, fleetClass: 'battleship' },
        regent: { ...ships.regent, fleetClass: 'battleship' },
      },
      fleetProjects: { ...fleetProjects, royal: { ...fleetProjects.royal,
        boat: [], [lancerClass]: ['lancer'], fastAttackCraft: ['swift'],
        battlecruiser: [], battleship: ['sovereign', 'regent'],
      } },
    } };
  });
}

afterEach(() => {
  vi.doUnmock('../data/ships.json');
  vi.resetModules();
});

test.each([
  ['patrolCraft', 'PC'], ['torpedoBoat', 'PT'],
] as const)('the opening patrol reports the commissioned %s and fast attack craft', async (lancerClass, code) => {
  commissionRoyal(lancerClass);
  const { createSectorRun } = await import('../src/game/sector');
  const { interrogate } = await import('../src/sim/ship/spaceShip');
  const patrolTypes = new Set<string>();
  for (let seed = 1; seed <= 12; seed++) {
    const run = createSectorRun(undefined, seed);
    const zone = run.missions.find(mission => mission.kind === eMissionKind.Hunt)!;
    const patrol = run.duel.encounter.ships.find(ship => ship.id === zone.targetIds![0])!;
    const reply = interrogate(patrol, eSide.Red)!;
    expect(interrogate(patrol, eSide.Blue)).toBeNull();
    expect(reply.pennant).toMatch(/^P\d+$/);
    expect(reply.prefix).toBe(patrol.blueprint.id === 'lancer' ? code : 'FAC');
    expect(zone.detail).toContain(`${reply.name} (${reply.prefix} ${reply.pennant})`);
    patrolTypes.add(reply.prefix);
  }
  expect(patrolTypes).toEqual(new Set([code, 'FAC']));
});

test('the sector reports the commissioned battleship leading its capital reinforcement', async () => {
  commissionRoyal('patrolCraft');
  const { createSectorRun, advanceSectorFrame, SECTOR_TUNING } = await import('../src/game/sector');
  const { interrogate } = await import('../src/sim/ship/spaceShip');
  const run = createSectorRun();
  run.kills = SECTOR_TUNING.escalation.strikeFrom;
  advanceSectorFrame(run, 1);
  const strike = run.missions.find(mission => mission.title === 'Battle group')!;
  const group = run.command.groups.find(group => group.leader === strike.targetIds![0])!;
  const leader = run.duel.encounter.ships.find(ship => ship.id === group.leader)!;
  const reply = interrogate(leader, eSide.Red)!;
  expect(reply).toMatchObject({ fleetClass: 'battleship', prefix: 'BB', pennant: expect.stringMatching(/^R\d+$/) });
  expect(strike.detail).toContain(`${reply.name} (BB ${reply.pennant})`);
});
