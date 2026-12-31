import { expect, test } from 'vitest';
import { massBudget, SHIPS } from '../src/sim/blueprints';
import { FLEET_PROJECTS } from '../src/sim/fleetBlueprints';
import { NameRegistry, SHIP_NAMES, sizeTag } from '../src/sim/shipNames';
import { eNameStyle, eFaction } from '../src/sim/ship/enums';
import { SHIP_TYPES } from '../src/sim/ship/registry';

const commissioned = Object.entries(FLEET_PROJECTS).flatMap(([navy, classes]) =>
  Object.values(classes).flat().map(bp => ({ navy, bp, id: bp.id })));

test('the name audit covers all seven naval projects, with Hardy checked as civilian traffic', () => {
  expect(commissioned).toHaveLength(7);
  const included = new Set(commissioned.map(row => row.id));
  expect(Object.keys(SHIPS).filter(id => !included.has(id)).sort()).toEqual(['trader']);
});

test.each(commissioned)('$id names its project from the actual navy and registered-mass pool', ({ navy, bp }) => {
  const group = sizeTag(massBudget(bp).wet, SHIP_TYPES[bp.shipType].hull);
  const style = navy === eFaction.MartianRepublic ? eNameStyle.Transliterated : eNameStyle.English;
  const projectName = bp.name.split('-class ')[0];
  // The registry supplies the numeral on the second pass through the same pool.
  const names = new NameRegistry(() => 0);
  const size = SHIP_NAMES[group].length;
  const issued = Array.from({ length: 2 * size }, (_, i) => names.draw(style, group, i));
  const pass = projectName.endsWith(' II') ? 1 : 0;
  expect(issued.slice(pass * size, (pass + 1) * size)).toContain(projectName);
});
