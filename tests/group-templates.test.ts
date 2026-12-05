import { expect, test } from 'vitest';
import { GROUP_TEMPLATES, readGroupTemplates, rollGroup } from '../src/sim/ai/groupTemplates';
import { eGroupTemplate } from '../src/sim/ai/enums';
import { createRng } from '../src/sim/rng';
import { eFleetClass } from '../src/sim/ship/enums';

const count = (ships: eFleetClass[], ...classes: eFleetClass[]) => ships.filter(c => classes.includes(c)).length;

test('a capital ship group: one BB or BC leads, 1–2 cruisers, 2–3 destroyers, 0–2 smaller ships', () => {
  const random = createRng(7);
  for (let i = 0; i < 200; i++) {
    const ships = rollGroup(GROUP_TEMPLATES[eGroupTemplate.Csg], random)!;
    expect([eFleetClass.Battleship, eFleetClass.Battlecruiser]).toContain(ships[0]);
    expect(count(ships, eFleetClass.Battleship, eFleetClass.Battlecruiser)).toBe(1);
    expect(count(ships, eFleetClass.Cruiser)).toBeGreaterThanOrEqual(1);
    expect(count(ships, eFleetClass.Cruiser)).toBeLessThanOrEqual(2);
    expect(count(ships, eFleetClass.Destroyer)).toBeGreaterThanOrEqual(2);
    expect(count(ships, eFleetClass.Destroyer)).toBeLessThanOrEqual(3);
    expect(count(ships, eFleetClass.Corvette, eFleetClass.Frigate, eFleetClass.PatrolShip, eFleetClass.Boat)).toBeLessThanOrEqual(2);
  }
});

test('a squadron: two to four ships of one class, from what the fleet can supply', () => {
  const random = createRng(3);
  const commissioned = [eFleetClass.Boat, eFleetClass.PatrolShip, eFleetClass.Frigate];
  for (let i = 0; i < 100; i++) {
    const ships = rollGroup(GROUP_TEMPLATES[eGroupTemplate.Squadron], random, c => commissioned.includes(c))!;
    expect(ships.length).toBeGreaterThanOrEqual(2);
    expect(ships.length).toBeLessThanOrEqual(4);
    expect(new Set(ships).size).toBe(1);
    expect(commissioned).toContain(ships[0]);
  }
  // Without capital ships no CSG can form.
  expect(rollGroup(GROUP_TEMPLATES[eGroupTemplate.Csg], random, c => commissioned.includes(c))).toBeNull();
});

test('a malformed template is refused with its file and path', () => {
  expect(() => readGroupTemplates({ csg: { name: 'x', slots: [{ classes: ['dreadnought'], count: [1, 1] }] }, squadron: { name: 'y', slots: [{ classes: 'any', count: [2, 4] }] } }))
    .toThrow(/groupTemplates\.json.*csg\.slots\[0\]\.classes\[0\]/);
  expect(() => readGroupTemplates({ csg: { name: 'x', slots: [{ classes: 'any', count: [3, 1] }] }, squadron: { name: 'y', slots: [{ classes: 'any', count: [2, 4] }] } }))
    .toThrow(/count/);
});
