import { expect, test } from 'vitest';
import { SHIP_TYPES, identityLabel, iffReply, pennantOf, rankOf } from '../src/sim/ship/registry';
import { eShipRank, eService, eSide, eShipType } from '../src/sim/ship/enums';

test('fifteen exact ship types keep merchant registration separate from six naval families', () => {
  const codesInFamily = (family: string) => Object.values(SHIP_TYPES)
    .filter(entry => entry.group === family).map(entry => entry.prefix).sort();
  expect(codesInFamily('P')).toEqual(['FAC', 'PB', 'PC', 'PG', 'PT']);
  expect(codesInFamily('F')).toEqual(['FF', 'FS']);
  expect(codesInFamily('D')).toEqual(['DD']);
  expect(codesInFamily('C')).toEqual(['CA', 'CL']);
  expect(codesInFamily('R')).toEqual(['BB', 'BC', 'CV']);
  expect(codesInFamily('A')).toEqual(['AA']);
  expect(codesInFamily('M')).toEqual(['MS']);
  expect(new Set(Object.values(SHIP_TYPES).map(entry => entry.prefix)).size).toBe(15);
  expect(SHIP_TYPES.patrolCraft).toMatchObject({ name: 'Patrol craft', service: eService.Formation });
  expect(SHIP_TYPES.frigate.service).toBe(eService.Independent);
});

test('a neutral merchant carries a civilian registration through the bridge and IFF', () => {
  expect(SHIP_TYPES[eShipType.Merchant]).toMatchObject({ name: 'Merchant', service: eService.Independent });
  const identity = { name: 'Pelican', shipType: eShipType.Merchant,
    pennant: pennantOf(eShipType.Merchant, 72), rank: eShipRank.III, side: eSide.Neutral };
  expect(identityLabel(identity)).toBe('Pelican MS M72 III');
  expect(iffReply(identity)).toEqual({ name: 'Pelican', shipType: 'merchant',
    prefix: 'MS', pennant: 'M72', rank: 'III', side: 'neutral' });
});

test('full-load design guides allow overlaps while each fleet role keeps its own type', () => {
  const dd = SHIP_TYPES[eShipType.Destroyer];
  const cl = SHIP_TYPES[eShipType.LightCruiser];
  const ca = SHIP_TYPES[eShipType.HeavyCruiser];
  expect(dd.mass_t).toEqual([3_000, 9_000]);
  expect(cl.mass_t).toEqual([7_000, 15_000]);
  expect(ca.mass_t).toEqual([15_000, 25_000]);
  // A battlecruiser stays lighter than a battleship.
  expect(SHIP_TYPES[eShipType.Battlecruiser].mass_t).toEqual([25_000, 50_000]);
  expect(SHIP_TYPES[eShipType.Battleship].mass_t).toEqual([50_000, Infinity]);
  expect(SHIP_TYPES[eShipType.Carrier].mass_t).toBeNull();

  // An 8,000 t destroyer and light cruiser can have the same rank and different duties.
  expect(rankOf(8_000)).toBe(eShipRank.I);
  expect(dd.service).toBe(eService.Formation);
  expect(cl.service).toBe(eService.Independent);
  expect(ca.prefix).toBe('CA');
  expect(Object.values(SHIP_TYPES).map(entry => entry.prefix)).not.toContain('CC');
});

test('the pennant, bridge identity and IFF keep a design’s assigned type distinct from its family', () => {
  const examples: [eShipType, string, string][] = [
    [eShipType.PatrolBoat, 'PB', 'P'], [eShipType.PatrolCraft, 'PC', 'P'], [eShipType.PatrolShip, 'PG', 'P'], [eShipType.TorpedoBoat, 'PT', 'P'],
    [eShipType.Corvette, 'FS', 'F'], [eShipType.Frigate, 'FF', 'F'], [eShipType.HeavyCruiser, 'CA', 'C'],
    [eShipType.LightCruiser, 'CL', 'C'], [eShipType.Battleship, 'BB', 'R'], [eShipType.Battlecruiser, 'BC', 'R'], [eShipType.Carrier, 'CV', 'R'],
  ];
  const pennants = examples.map(([shipType, prefix, family], index) => {
    const serial = index + 11;
    const pennant = pennantOf(shipType, serial);
    const identity = { name: 'Sector ship', shipType, pennant, rank: eShipRank.III, side: eSide.Blue } as const;
    expect(pennant).toBe(`${family}${serial}`);
    expect(identityLabel(identity)).toBe(`Sector ship ${prefix} ${pennant} III`);
    expect(iffReply(identity)).toMatchObject({ shipType, prefix, pennant });
    return pennant;
  });
  expect(new Set(pennants).size).toBe(pennants.length);
});
