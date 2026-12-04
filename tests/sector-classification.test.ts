import { afterEach, expect, test, vi } from 'vitest';
import { eSide } from '../src/sim/ship/enums';
import { eMissionKind } from '../src/game/enums';

// Synthetic authored types exercise the public registry without commissioning deferred designs.
function commissionRoyal(smallClass: 'patrolCraft' | 'torpedoBoat' | 'fastAttackCraft') {
  vi.doMock('../data/ships.json', async (importOriginal) => {
    const { default: data } = await importOriginal<{ default: typeof import('../data/ships.json') }>();
    const { ships, fleetProjects } = data;
    return { default: {
      ...data,
      ships: { ...ships,
        swift: { ...ships.swift, fleetClass: smallClass },
      },
      fleetProjects: { ...fleetProjects, royal: { ...fleetProjects.royal,
        boat: [], [smallClass]: ['swift'],
      } },
    } };
  });
}

afterEach(() => {
  vi.doUnmock('../data/ships.json');
  vi.resetModules();
});

test.each([
  ['patrolCraft', 'PC'], ['torpedoBoat', 'PT'], ['fastAttackCraft', 'FAC'],
] as const)('the opening patrol reports the authored exact type %s', async (smallClass, code) => {
  commissionRoyal(smallClass);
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
    expect(reply.prefix).toBe(code);
    expect(zone.detail).toContain(`${reply.name} (${reply.prefix} ${reply.pennant})`);
    patrolTypes.add(reply.prefix);
  }
  expect(patrolTypes).toEqual(new Set([code]));
});

test('the sector reports the independent frigate with its actual type and pennant', async () => {
  const { createSectorRun, openMission, SECTOR_TUNING } = await import('../src/game/sector');
  const { interrogate } = await import('../src/sim/ship/spaceShip');
  const run = createSectorRun();
  run.kills = SECTOR_TUNING.escalation.frigatesFrom;
  run.random = () => 0.99;
  openMission(run, SECTOR_TUNING.missions.rings_km[0], 'searcher');
  const strike = run.missions.find(mission => mission.kind === eMissionKind.Destroy)!;
  const group = run.command.groups.find(group => group.leader === strike.targetIds![0])!;
  const leader = run.duel.encounter.ships.find(ship => ship.id === group.leader)!;
  const reply = interrogate(leader, eSide.Red)!;
  expect(reply).toMatchObject({ fleetClass: 'frigate', prefix: 'FF', pennant: expect.stringMatching(/^F\d+$/) });
  expect(strike.detail).toContain(`${reply.name} (FF ${reply.pennant})`);
});
