import { expect, test } from 'vitest';
import {
  CLASS_TEMPLATES, SHIP_TEMPLATES, TEMPLATE_FIELDS,
  TemplateClass, TemplateField,
} from '../tools/shipDesignTemplates';

// Columns contain the corvette, frigate and cruiser design ranges.
const designRanges = [
  [TemplateField.Displacement, [500, 2000], [2000, 8000], [8000, 32000]],
  [TemplateField.Size, [60, 100], [75, 150], [150, 300]],
  [TemplateField.Quarters, [30, 90], [100, 300], [480, 900]],
  [TemplateField.Twr, [1, 3], [2, 4], [2, 4]],
  [TemplateField.Spin, [2, 3], [1, 2], [0.5, 1.5]],
  [TemplateField.Power, [1000, 12000], [2000, 24000], [30000, 180000]],
  [TemplateField.Missiles, [4, 8], [8, 16], [16, 32]],
  [TemplateField.MainGun, [57, 100], [76, 130], [130, 130]],
  [TemplateField.Pd, [1, 2], [2, 6], [6, 6]],
] as const satisfies ReadonlyArray<readonly [TemplateField, readonly number[], readonly number[], readonly number[]]>;

test.each(designRanges)('%s gives the minimum and maximum for each class', (field, corvette, frigate, cruiser) => {
  expect(SHIP_TEMPLATES.FS[field]).toEqual(corvette);
  expect(SHIP_TEMPLATES.FF[field]).toEqual(frigate);
  expect(SHIP_TEMPLATES.CC[field]).toEqual(cruiser);
});

test('exposes the nine design parameters in declaration order', () => {
  expect(TEMPLATE_FIELDS).toEqual(['displacement', 'size', 'quarters', 'twr', 'spin', 'power', 'missiles', 'mainGun', 'pd']);
});

test('defines titles, optional roles and the three hulls with numerical design ranges', () => {
  const keys = Object.values(TemplateClass);
  expect(keys).toEqual(['BB', 'CC', 'DD', 'FF', 'FS', 'PP', 'PG', 'PB', 'PC', 'PT']);
  expect(keys.map(key => CLASS_TEMPLATES[key].title)).toEqual([
    'Battleship', 'Cruiser', 'Destroyer', 'Frigate', 'Corvette/Escort',
    'Patrol Vessel', 'Patrol Ship', 'Patrol Boat', 'Patrol Craft', 'Torpedo Patrol Craft',
  ]);
  expect(keys.map(key => CLASS_TEMPLATES[key].role)).toEqual([
    'Capital', 'Strike', 'Combat', 'Escort', 'Patrol', null, null, null, null, null,
  ]);
  expect(keys.map(key => CLASS_TEMPLATES[key].ranges)).toEqual([
    null, SHIP_TEMPLATES.CC, null, SHIP_TEMPLATES.FF, SHIP_TEMPLATES.FS, null, null, null, null, null,
  ]);
  expect(CLASS_TEMPLATES.PB.dimensions).toBe('Under 45 m');
});
