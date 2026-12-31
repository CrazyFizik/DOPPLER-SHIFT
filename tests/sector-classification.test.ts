import { afterEach, expect, test, vi } from 'vitest';
import { eMissionKind } from '../src/game/enums';

// Synthetic authored types exercise the public registry without commissioning deferred designs.
function commissionEmpire(smallClass: 'patrolCraft' | 'torpedoBoat' | 'fastAttackCraft') {
  vi.doMock('../data/ships.json', async (importOriginal) => {
    const { default: data } = await importOriginal<{ default: typeof import('../data/ships.json') }>();
    const { ships, fleetProjects } = data;
    return { default: {
      ...data,
      ships: { ...ships,
        swift: { ...ships.swift, shipType: smallClass },
      },
      fleetProjects: { ...fleetProjects, solarEmpire: { ...fleetProjects.solarEmpire,
        patrolBoat: [], [smallClass]: ['swift'],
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
  commissionEmpire(smallClass);
  const { createSectorRun, openMission } = await import('../src/game/sector');
  const { interrogate } = await import('../src/sim/ship/spaceShip');
  const { iffReply } = await import('../src/sim/ship/registry');
  const patrolTypes = new Set<string>();
  for (let seed = 1; seed <= 12; seed++) {
    const run = createSectorRun(undefined, seed);
    // The explicit opening accepts small craft. Later PB squadrons cannot use a different type.
    openMission(run, [3_500, 5_500], 'hunt');
    expect(run.missions.some(order => order.kind === eMissionKind.Hunt)).toBe(false);
    expect(run.map.bases.flatMap(base => base.garrison)).toEqual([['frigate']]);
    const zone = run.orders.find(order => order.kind === eMissionKind.Hunt)!;
    const patrol = run.duel.encounter.ships.find(ship => ship.id === zone.targetIds![0])!;
    const reply = iffReply(patrol.identity);
    expect(interrogate(patrol)).toBeNull();
    expect(reply.pennant).toMatch(/^P\d+$/);
    expect(reply.prefix).toBe(code);
    expect(zone.detail).toContain(`${reply.name} (${reply.prefix} ${reply.pennant})`);
    patrolTypes.add(reply.prefix);
  }
  expect(patrolTypes).toEqual(new Set([code]));
});

test('the sector reports the independent frigate with its actual type and pennant', async () => {
  const { createSectorRun, openMission, SECTOR_TUNING } = await import('../src/game/sector');
  const { iffReply } = await import('../src/sim/ship/registry');
  const run = createSectorRun();
  run.kills = SECTOR_TUNING.escalation.frigatesFrom;
  run.random = () => 0.99;
  openMission(run, SECTOR_TUNING.missions.rings_km[0], 'searcher');
  const strike = run.missions.find(mission => mission.kind === eMissionKind.Destroy)!;
  const group = run.command.groups.find(group => group.leader === strike.targetIds![0])!;
  const leader = run.duel.encounter.ships.find(ship => ship.id === group.leader)!;
  const reply = iffReply(leader.identity);
  expect(reply).toMatchObject({ shipType: 'frigate', prefix: 'FF', pennant: expect.stringMatching(/^F\d+$/) });
  expect(strike.detail).toContain(`${reply.name} (FF ${reply.pennant})`);
});
