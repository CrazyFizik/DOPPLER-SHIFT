import { KESTREL } from '../src/sim/blueprints';
// Editable data files (data/*.json) and the name registry.
import { expect, test } from 'vitest';
import { checkShape } from '../src/sim/data';
import { NameRegistry, SHIP_NAMES, sizeTag } from '../src/sim/shipNames';
import { createRng } from '../src/sim/rng';
import { SHIPS, massBudget } from '../src/sim/blueprints';
import { ROYAL_FLEET } from '../src/sim/fleetBlueprints';
import { FLEET_CLASSES, rankOf } from '../src/sim/ship/registry';

test('every data file loads into typed blueprints: ships name their components by key, masses within their type band', () => {
  for (const ship of Object.values(SHIPS)) {
    const band = FLEET_CLASSES[ship.fleetClass].mass_t;
    if (band) expect(massBudget(ship).wet).toBeGreaterThanOrEqual(band[0]);
  }
  expect(rankOf(massBudget(ROYAL_FLEET.patrolShip).wet)).toBe('III');
  expect(Object.keys(SHIPS)).toEqual(expect.arrayContaining(['burevestnik', 'lancer', 'sovereign', 'collier']));
  expect(SHIPS.burevestnik.radar.id).toBe('corvette');
  expect(SHIPS.raider.radar.id).toBe('patrol');
  expect(ROYAL_FLEET.battlecruiser).toBe(SHIPS.sovereign);
  expect(massBudget(SHIPS.burevestnik).wet).toBe((KESTREL.dryMass + KESTREL.propellantCapacity));
});

test('a data error names the file and the path', () => {
  const reference = { mass_t: 1, engine: { thrust_kN: 1 } };
  expect(() => checkShape('ships.json', { bad: { mass_t: '1', engine: { thrust_kN: 1 } } }, reference)).toThrow('data/ships.json: bad.mass_t: expected number, found string');
  expect(() => checkShape('ships.json', { bad: { mass_t: 1, engine: {} } }, reference)).toThrow('bad.engine.thrust_kN: missing');
  expect(() => checkShape('ships.json', { bad: { mass_t: 1, engine: { thrust_kN: 1 }, thrust: 2 } }, reference)).toThrow('bad.thrust: unknown field');
});

test('size tags follow P22 CalculateSizeType: mass on the star ship or star cruiser scale, independent of rank', () => {
  expect(sizeTag(30_000, 'starcruiser')).toBe('HeavyStarCruiser');
  expect(sizeTag(10_230, 'starcruiser')).toBe('LightStarCruiser');
  expect(sizeTag(6_000, 'starcruiser')).toBe('SmallStarShip');
  expect(sizeTag(4_000, 'starship')).toBe('LargeStarShip');
  expect(sizeTag(30_000, 'starship')).toBe('LargeStarShip');
  expect(sizeTag(1_545, 'starship')).toBe('MediumStarShip');
  expect(sizeTag(1_215, 'starship')).toBe('SmallStarShip');
  expect(sizeTag(206, 'starship')).toBe('SmallStarShip');
});

test('names are drawn at random from the size tag pool, never twice; a used-up pool restarts with numerals', () => {
  const names = new NameRegistry(createRng(3));
  const size = SHIP_NAMES.HeavyStarCruiser.length;
  const drawn = Array.from({ length: size + 3 }, (_, i) => names.draw('english', 'HeavyStarCruiser', i));
  expect(new Set(drawn).size).toBe(drawn.length);
  expect(drawn.slice(size).every(name => / II$/.test(name))).toBe(true);
  expect(names.owner(drawn[5])).toBe(5);
  // The Imperial rendering is the transliterated one.
  const imperial = new NameRegistry(createRng(1)).draw('transliterated', 'HeavyStarCruiser', 1);
  expect(SHIP_NAMES.HeavyStarCruiser.some(([own]) => own === imperial)).toBe(true);
});
