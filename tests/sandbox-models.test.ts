import { expect, test } from 'vitest';
import { DYNAMICS_FAMILIES, familyOf, massLawOf } from '../src/ui/sandboxModels';
import { eFlightModelId } from '../src/sim/flight/enums';

test('the same dynamics family opens either independent mass variant', function () {
  for (const [constant, variable] of [[eFlightModelId.M1, eFlightModelId.M2], [eFlightModelId.M3, eFlightModelId.M4], [eFlightModelId.M5, eFlightModelId.M6], [eFlightModelId.M7, eFlightModelId.M8]] as const) {
    const family = familyOf(constant);
    expect(familyOf(variable)).toBe(family);
    expect(family.constant).toBe(constant);
    expect(family.variable).toBe(variable);
    expect(massLawOf(constant)).toBe('constant');
    expect(massLawOf(variable)).toBe('variable');
  }
});

test('changing dynamics preserves the active mass law', function () {
  const axial = familyOf(eFlightModelId.M3);
  expect(axial[massLawOf(eFlightModelId.M1)]).toBe(eFlightModelId.M3);
  expect(axial[massLawOf(eFlightModelId.M2)]).toBe(eFlightModelId.M4);
  expect(familyOf(eFlightModelId.M1)[massLawOf(eFlightModelId.M4)]).toBe(eFlightModelId.M2);
});

test('the dynamics picker offers four families with eight ships and distinct shortcuts', function () {
  const models = [];
  const shortcuts = [];
  for (const family of DYNAMICS_FAMILIES) {
    models.push(family.constant, family.variable);
    shortcuts.push(family.shortcut);
  }
  expect(models).toEqual([eFlightModelId.M1, eFlightModelId.M2, eFlightModelId.M3, eFlightModelId.M4, eFlightModelId.M5, eFlightModelId.M6, eFlightModelId.M7, eFlightModelId.M8]);
  expect(shortcuts).toEqual(['1', '3', '5', '7']);
});
