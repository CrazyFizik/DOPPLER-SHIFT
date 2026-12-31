import { expect, test } from 'vitest';
import { KESTREL_BLUEPRINT, SHIPS, massBudget } from '../src/sim/blueprints';
import { PDS_SETS } from '../src/sim/weapons/catalog/pdsBlueprints';
import { SubSystem } from '../src/sim/ship/subsystem';
import { allUnits, copyUnits, unitById, unitsFromBlueprint, unitsInSection } from '../src/sim/ship/units';
import { engineModel, hullLayoutId, resolveHullLayout } from '../src/sim/ship/equipment';
import hullLayouts from '../data/hullLayouts.json';

test('a fresh hull has full independent frames for each fitted section before its first tick', () => {
  const first = unitsFromBlueprint(KESTREL_BLUEPRINT).hull.structure;
  const second = unitsFromBlueprint(KESTREL_BLUEPRINT).hull.structure;
  expect(Object.keys(first.sections)).toEqual(['bow', 'mid', 'stern']);
  for (const key of ['bow', 'mid', 'stern'] as const) {
    expect(first.sections[key]).toBe(first.spec.sectionIntegrity[key]);
  }
  first.SetIntegrityFraction(0);
  expect(first.sections.bow).toBe(0);
  expect(second.sections.bow).toBeGreaterThan(0);
});

test('equipment and layout validation names invalid references, wrong roles and occupied slots', () => {
  expect(() => engineModel('missing', 'hull.engine')).toThrow('ships.json: hull.engine');
  expect(() => hullLayoutId('missing', 'hull.layout')).toThrow('ships.json: hull.layout');
  const defaults = hullLayouts.installations;
  expect(() => resolveHullLayout('bad', defaults, { pcl: { model: 'cms' } })).toThrow('bad.pcl');
  expect(() => resolveHullLayout('bad', defaults, { radar: { section: 'bow', slot: 1 } })).toThrow('occupied twice');
  expect(() => resolveHullLayout('bad', defaults, { mainEngine: { model: 'invented' } })).toThrow('bad.mainEngine');
  expect(() => resolveHullLayout('bad', defaults, { tank: { model: 'invented' } })).toThrow('unknown tank model');
  expect(() => resolveHullLayout('bad', defaults, { tank: { section: 'aft' } })).toThrow('bad.tank.section');
});

test('unfitted equipment stays absent from the hull, including after a copy', () => {
  const stripped = { ...SHIPS.bogatyr, pds: PDS_SETS.none, payload: { ...SHIPS.bogatyr.payload, weapons_t: SHIPS.bogatyr.cmee.mass_t } };
  const units = unitsFromBlueprint(stripped);
  for (const fit of [units, copyUnits(units)]) {
    expect(fit.weapons.bay.installed).toBe(true);
    expect(fit.weapons.bay.spec.model).toBe('cargo bay');
    for (const absent of [fit.weapons.pds, fit.avionics.fireControl, fit.avionics.ew]) {
      expect(absent.installed).toBe(false);
      expect(absent.effectiveness()).toBe(0);
      expect(absent.status).toBe('offline');
      expect(allUnits(fit)).not.toContain(absent);
      expect(unitById(fit, absent.spec.installationId)).toBeUndefined();
      expect(unitsInSection(fit, absent.spec.section)).not.toContain(absent);
    }
  }
});

test('every fitted item on the corvette identifies its installation and equipment model', () => {
  const units = unitsFromBlueprint(KESTREL_BLUEPRINT);
  const installed = allUnits(units);
  expect(installed.every(unit => unit instanceof SubSystem && !!unit.spec.modelId)).toBe(true);
  expect(installed.every(unit => !!unit.spec.description && Object.isFrozen(unit.spec))).toBe(true);
  expect(units.flight.mainEngine.spec.description).toBe(KESTREL_BLUEPRINT.thruster.engine.description);
  expect(units.avionics.fireControl.spec.description).toBe(KESTREL_BLUEPRINT.radar.fireControl.description);
  expect(new Set(installed.map(unit => unit.spec.installationId)).size).toBe(installed.length);
  expect(units.flight.mainEngine.spec.modelId).toBe('nswr12000');
  expect(installed.find(unit => unit.spec.installationId === 'rcs')?.spec.modelId).toBe('hotWater');
  expect(installed.find(unit => unit.spec.installationId === 'tank')?.spec.modelId).toBe('brineCells');
  expect(installed.find(unit => unit.spec.installationId === 'powerPlant')?.spec.modelId).toBe('auxiliaryFissionBrayton');
  expect(units.avionics.radar.spec.installationId).toBe('radar');
  expect(units.avionics.fireControl.spec.installationId).toBe('fireControl');
});

test('changing only the hull layout changes installation sections and carries all the dry mass', () => {
  const corvette = unitsFromBlueprint(KESTREL_BLUEPRINT);
  const escort = unitsFromBlueprint({ ...KESTREL_BLUEPRINT, layout: 'cruiser' });
  expect(escort.crew.habitat.spec.section).not.toBe(corvette.crew.habitat.spec.section);
  // The frame belongs to the blueprint, whatever the layout puts on it.
  expect(escort.hull.structure.spec.sectionIntegrity).toEqual(corvette.hull.structure.spec.sectionIntegrity);
  for (const blueprint of Object.values(SHIPS)) {
    const fitted = allUnits(unitsFromBlueprint(blueprint));
    expect(fitted.every(unit => unit.installedMass() >= 0), blueprint.id).toBe(true);
    expect(fitted.reduce((sum, unit) => sum + unit.installedMass(), 0)).toBeCloseTo(massBudget(blueprint).dry, 8);
  }
});

test('the same radar model fitted to two hulls has independent condition and power', () => {
  const first = unitsFromBlueprint(KESTREL_BLUEPRINT);
  const second = unitsFromBlueprint(KESTREL_BLUEPRINT);
  first.avionics.radar.ApplyFault(3600);
  first.avionics.radar.powered = false;
  expect(second.avionics.radar.status).toBe('normal');
  expect(second.avionics.radar.powered).toBe(true);
  expect(first.avionics.fireControl.status).toBe('normal');
  const copy = copyUnits(first);
  expect(copy.avionics.radar.spec).toBe(first.avionics.radar.spec);
  expect(copy.avionics.radar.powered).toBe(false);
  copy.avionics.radar.AdvanceRepair(250);
  expect(copy.avionics.radar.repair_s).toBe(3350);
  expect(first.avionics.radar.repair_s).toBe(3600);
});
