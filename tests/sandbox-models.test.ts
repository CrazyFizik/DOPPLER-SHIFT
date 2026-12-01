import { expect, test } from 'vitest';
import { DYNAMICS_FAMILIES, familyOf, massLawOf } from '../src/ui/sandboxModels';

test('the same dynamics family opens either independent mass variant', function () {
  for (const [constant, variable] of [['m1', 'm2'], ['m3', 'm4'], ['m5', 'm6'], ['m7', 'm8']] as const) {
    const family = familyOf(constant);
    expect(familyOf(variable)).toBe(family);
    expect(family.constant).toBe(constant);
    expect(family.variable).toBe(variable);
    expect(massLawOf(constant)).toBe('constant');
    expect(massLawOf(variable)).toBe('variable');
  }
});

test('changing dynamics preserves the active mass law', function () {
  const axial = familyOf('m3');
  expect(axial[massLawOf('m1')]).toBe('m3');
  expect(axial[massLawOf('m2')]).toBe('m4');
  expect(familyOf('m1')[massLawOf('m4')]).toBe('m2');
});

test('the dynamics picker offers four families with eight ships and distinct shortcuts', function () {
  const models = [];
  const shortcuts = [];
  for (const family of DYNAMICS_FAMILIES) {
    models.push(family.constant, family.variable);
    shortcuts.push(family.shortcut);
  }
  expect(models).toEqual(['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8']);
  expect(shortcuts).toEqual(['1', '3', '5', '7']);
});
