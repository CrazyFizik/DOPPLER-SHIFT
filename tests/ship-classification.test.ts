import { expect, test } from 'vitest';
import { FLEET_CLASSES, identityLabel, iffReply, pennantOf, Rank, Service, type FleetClass } from '../src/sim/ship/registry';

test('fourteen exact ship types share six pennant families', () => {
  const codesInFamily = (family: string) => Object.values(FLEET_CLASSES)
    .filter(entry => entry.group === family).map(entry => entry.prefix).sort();
  expect(codesInFamily('P')).toEqual(['FAC', 'PB', 'PC', 'PG', 'PT']);
  expect(codesInFamily('F')).toEqual(['FF', 'FS']);
  expect(codesInFamily('D')).toEqual(['DD']);
  expect(codesInFamily('C')).toEqual(['CC', 'CL']);
  expect(codesInFamily('R')).toEqual(['BB', 'BC', 'CV']);
  expect(codesInFamily('A')).toEqual(['AA']);
  expect(new Set(Object.values(FLEET_CLASSES).map(entry => entry.prefix)).size).toBe(14);
  expect(FLEET_CLASSES.patrolCraft).toMatchObject({ name: 'Patrol craft', service: Service.Formation });
  expect(FLEET_CLASSES.frigate.service).toBe(Service.Independent);
});

test('the pennant, bridge identity and IFF keep a design’s assigned type distinct from its family', () => {
  const examples: [FleetClass, string, string][] = [
    ['boat', 'PB', 'P'], ['patrolCraft', 'PC', 'P'], ['patrolShip', 'PG', 'P'], ['torpedoBoat', 'PT', 'P'],
    ['corvette', 'FS', 'F'], ['frigate', 'FF', 'F'], ['cruiser', 'CC', 'C'],
    ['lightCruiser', 'CL', 'C'], ['battleship', 'BB', 'R'], ['battlecruiser', 'BC', 'R'], ['carrier', 'CV', 'R'],
  ];
  const pennants = examples.map(([fleetClass, prefix, family], index) => {
    const serial = index + 11;
    const pennant = pennantOf(fleetClass, serial);
    const identity = { name: 'Sector ship', fleetClass, pennant, rank: Rank.III, side: 'blue' } as const;
    expect(pennant).toBe(`${family}${serial}`);
    expect(identityLabel(identity)).toBe(`Sector ship · ${prefix} · ${pennant} · III`);
    expect(iffReply(identity)).toMatchObject({ fleetClass, prefix, pennant });
    return pennant;
  });
  expect(new Set(pennants).size).toBe(pennants.length);
});
