// Editable data files (data/*.json) and the name registry.
import { expect, test } from 'vitest';
import shipData from '../data/ships.json';
import { checkShape } from '../src/sim/data';
import { NameRegistry, SHIP_NAMES, sizeTag } from '../src/sim/shipNames';
import { createRng } from '../src/sim/rng';
import { KESTREL, SHIPS, massBudget, readShipBlueprints } from '../src/sim/blueprints';
import { fleetProject } from '../src/sim/fleetBlueprints';
import { rankOf } from '../src/sim/ship/registry';
import { eSizeTag, eNameStyle, eFaction, eHullType, eShipType, eService } from '../src/sim/ship/enums';

test('ship blueprints resolve component keys and determine rank from registered mass', () => {
  expect(rankOf(massBudget(fleetProject(eFaction.SolarEmpire, eShipType.PatrolShip, 1)).wet)).toBe('III');
  expect(Object.keys(SHIPS)).toEqual(expect.arrayContaining(['burevestnik', 'swift', 'sentinel', 'trader', 'bogatyr']));
  expect(SHIPS.burevestnik.radar.id).toBe('nsr400L');
  expect(SHIPS.swift.radar.id).toBe('nsr300L');
  expect(fleetProject(eFaction.SolarEmpire, SHIPS.sentinel.shipType, 1)).toBe(SHIPS.sentinel);
  expect(massBudget(SHIPS.burevestnik).wet).toBe((KESTREL.dryMass + KESTREL.propellantCapacity));
});

test('changing a declared ship type preserves its physical mass and rank', () => {
  const base = shipData.ships.burevestnik;
  const hull = { ...base, propellant: { ...base.propellant, capacity_t: 4000 - massBudget(SHIPS.burevestnik).dry } };
  const ships = readShipBlueprints({ foo: { ...hull, shipType: eShipType.Frigate, service: eService.Independent },
    bar: { ...hull, shipType: eShipType.Destroyer, service: eService.Formation } });
  expect(ships.foo.shipType).toBe('frigate');
  expect(ships.bar.shipType).toBe('destroyer');
  expect(massBudget(ships.foo)).toEqual(massBudget(ships.bar));
  expect(massBudget(ships.foo).wet).toBe(4000);
  expect(rankOf(massBudget(ships.foo).wet)).toBe('II');
  expect(() => readShipBlueprints({ wrong: { ...hull, shipType: 'invented' } })).toThrow(/wrong.shipType.*invented/);
  expect(() => readShipBlueprints({ wrong: { ...hull, radar: 'constructor' } })).toThrow(/wrong.radar.*constructor/);
  expect(() => readShipBlueprints({ wrong: { ...hull, structure: { ...hull.structure, bow_t: -4 } } })).toThrow(/wrong.structure.bow_t/);
});

test('a data error names the file and the path', () => {
  const reference = { mass_t: 1, engine: { thrust_kN: 1 } };
  expect(() => checkShape('ships.json', { bad: { mass_t: '1', engine: { thrust_kN: 1 } } }, reference)).toThrow('data/ships.json: bad.mass_t: expected number, found string');
  expect(() => checkShape('ships.json', { bad: { mass_t: 1, engine: {} } }, reference)).toThrow('bad.engine.thrust_kN: missing');
  expect(() => checkShape('ships.json', { bad: { mass_t: 1, engine: { thrust_kN: 1 }, thrust: 2 } }, reference)).toThrow('bad.thrust: unknown field');
});

test('name pools use the mass thresholds of the registered hull scale', () => {
  expect(sizeTag(1_249, eHullType.Starship)).toBe('SmallStarShip');
  expect(sizeTag(1_250, eHullType.Starship)).toBe('MediumStarShip');
  expect(sizeTag(3_499, eHullType.Starship)).toBe('MediumStarShip');
  expect(sizeTag(3_500, eHullType.Starship)).toBe('LargeStarShip');
  expect(sizeTag(7_499, eHullType.Starcruiser)).toBe('SmallStarShip');
  expect(sizeTag(7_500, eHullType.Starcruiser)).toBe('LightStarCruiser');
  expect(sizeTag(24_999, eHullType.Starcruiser)).toBe('LightStarCruiser');
  expect(sizeTag(25_000, eHullType.Starcruiser)).toBe('HeavyStarCruiser');
  expect(sizeTag(25_000, eHullType.Starship)).toBe('LargeStarShip');
});

test('names are drawn at random from the size tag pool, never twice; a used-up pool restarts with numerals', () => {
  const names = new NameRegistry(createRng(3));
  const size = SHIP_NAMES.HeavyStarCruiser.length;
  const drawn = Array.from({ length: size + 3 }, (_, i) => names.draw(eNameStyle.English, eSizeTag.HeavyStarCruiser, i));
  expect(new Set(drawn).size).toBe(drawn.length);
  expect(drawn.slice(size).every(name => / II$/.test(name))).toBe(true);
  expect(names.owner(drawn[5])).toBe(5);
  // The Martian rendering is the transliterated one.
  const republic = new NameRegistry(createRng(1)).draw(eNameStyle.Transliterated, eSizeTag.HeavyStarCruiser, 1);
  expect(SHIP_NAMES.HeavyStarCruiser.some(([own]) => own === republic)).toBe(true);
});
