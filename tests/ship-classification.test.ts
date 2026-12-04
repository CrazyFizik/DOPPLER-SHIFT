import { expect, test } from 'vitest';
import { FLEET_CLASSES, identityLabel, iffReply, pennantOf } from '../src/sim/ship/registry';
import { eRank, eService, eSide, eFleetClass } from '../src/sim/ship/enums';

test('fifteen exact ship types keep merchant registration separate from six naval families', () => {
  const codesInFamily = (family: string) => Object.values(FLEET_CLASSES)
    .filter(entry => entry.group === family).map(entry => entry.prefix).sort();
  expect(codesInFamily('P')).toEqual(['FAC', 'PB', 'PC', 'PG', 'PT']);
  expect(codesInFamily('F')).toEqual(['FF', 'FS']);
  expect(codesInFamily('D')).toEqual(['DD']);
  expect(codesInFamily('C')).toEqual(['CC', 'CL']);
  expect(codesInFamily('R')).toEqual(['BB', 'BC', 'CV']);
  expect(codesInFamily('A')).toEqual(['AA']);
  expect(codesInFamily('M')).toEqual(['MS']);
  expect(new Set(Object.values(FLEET_CLASSES).map(entry => entry.prefix)).size).toBe(15);
  expect(FLEET_CLASSES.patrolCraft).toMatchObject({ name: 'Patrol craft', service: eService.Formation });
  expect(FLEET_CLASSES.frigate.service).toBe(eService.Independent);
});

test('a neutral merchant carries a civilian registration through the bridge and IFF', () => {
  expect(FLEET_CLASSES[eFleetClass.Merchant]).toMatchObject({ name: 'Merchant', service: eService.Independent });
  const identity = { name: 'Pelican', fleetClass: eFleetClass.Merchant,
    pennant: pennantOf(eFleetClass.Merchant, 72), rank: eRank.III, side: eSide.Neutral };
  expect(identityLabel(identity)).toBe('Pelican · MS · M72 · III');
  expect(iffReply(identity)).toEqual({ name: 'Pelican', fleetClass: 'merchant',
    prefix: 'MS', pennant: 'M72', rank: 'III', side: 'neutral' });
});

test('the pennant, bridge identity and IFF keep a design’s assigned type distinct from its family', () => {
  const examples: [eFleetClass, string, string][] = [
    [eFleetClass.Boat, 'PB', 'P'], [eFleetClass.PatrolCraft, 'PC', 'P'], [eFleetClass.PatrolShip, 'PG', 'P'], [eFleetClass.TorpedoBoat, 'PT', 'P'],
    [eFleetClass.Corvette, 'FS', 'F'], [eFleetClass.Frigate, 'FF', 'F'], [eFleetClass.Cruiser, 'CC', 'C'],
    [eFleetClass.LightCruiser, 'CL', 'C'], [eFleetClass.Battleship, 'BB', 'R'], [eFleetClass.Battlecruiser, 'BC', 'R'], [eFleetClass.Carrier, 'CV', 'R'],
  ];
  const pennants = examples.map(([fleetClass, prefix, family], index) => {
    const serial = index + 11;
    const pennant = pennantOf(fleetClass, serial);
    const identity = { name: 'Sector ship', fleetClass, pennant, rank: eRank.III, side: eSide.Blue } as const;
    expect(pennant).toBe(`${family}${serial}`);
    expect(identityLabel(identity)).toBe(`Sector ship · ${prefix} · ${pennant} · III`);
    expect(iffReply(identity)).toMatchObject({ fleetClass, prefix, pennant });
    return pennant;
  });
  expect(new Set(pennants).size).toBe(pennants.length);
});
