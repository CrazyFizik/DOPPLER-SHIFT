import { expect, test } from 'vitest';
import { massBudget, SHIPS } from '../src/sim/blueprints';
import { FLEET_PROJECTS } from '../src/sim/fleetBlueprints';
import { SHIP_NAMES, sizeTag } from '../src/sim/shipNames';
import { eNavy } from '../src/sim/ship/enums';
import { FLEET_CLASSES } from '../src/sim/ship/registry';

const commissioned = Object.entries(FLEET_PROJECTS).flatMap(([navy, classes]) =>
  Object.values(classes).flat().map(bp => ({ navy, bp, id: bp.id })));

test('the name audit covers all 28 commissioned designs and excludes only the two legacy fixtures', () => {
  expect(commissioned).toHaveLength(28);
  const included = new Set(commissioned.map(row => row.id));
  expect(Object.keys(SHIPS).filter(id => !included.has(id)).sort()).toEqual(['raider', 'trader']);
});

test.each(commissioned)('$id names its project from the actual navy and registered-mass pool', ({ navy, bp }) => {
  const group = sizeTag(massBudget(bp).wet, FLEET_CLASSES[bp.fleetClass].hull);
  const column = navy === eNavy.Imperial ? 0 : 1;
  const projectName = bp.name.split('-class ')[0];
  expect(SHIP_NAMES[group].map(pair => pair[column])).toContain(projectName);
});
