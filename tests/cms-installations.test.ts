import { expect, test } from 'vitest';
import { SHIPS, massBudget } from '../src/sim/blueprints';
import { eSensorUnitKey } from '../src/sim/sensors/enums';
import { eSide } from '../src/sim/ship/enums';
import { allUnits, copyUnits, unitById, unitsFromBlueprint, unitsInSection } from '../src/sim/ship/units';
import { createSpaceShip, PlayerHelm } from '../src/sim/ship/spaceShip';

const order = ['mainEngine', 'rcs', 'tank', 'computer', 'powerPlant', 'cms', 'esm', 'irst', 'pcl',
  'radar', 'fireControl', 'ew', 'comms', 'bay', 'pds', 'cmee', 'habitat', 'structure'];

test('commissioning registers each live fitting once, in damage and repair order', () => {
  for (const bp of Object.values(SHIPS)) {
    const u = unitsFromBlueprint(bp);
    const cms = u.avionics.cms;
    expect(u.avionics.esm).toBe(cms.Esm);
    expect(u.avionics.irst).toBe(cms.Irst);
    expect(u.avionics.pcl).toBe(cms.Pcl);
    expect(u.avionics.radar).toBe(cms.Search);
    expect(u.avionics.fireControl).toBe(cms.FireControl);
    const live = allUnits(u);
    expect(live.map(unit => unit.spec.installationId)).toEqual(order.filter(id =>
      (id !== 'ew' || bp.ew.id !== 'none') && (id !== 'pds' || bp.pds.id !== 'none') && (id !== 'fireControl' || bp.radar.fireControl.id !== 'none')));
    expect(live.reduce((total, item) => total + item.spec.mass_t, 0)).toBeCloseTo(massBudget(bp).dry, 6);
    cms.Esm.ApplyFault(90);
    cms.Irst.powered = false;
    const copy = copyUnits(u);
    for (const unit of live) {
      const other = unitById(copy, unit.spec.installationId)!;
      expect(other).not.toBe(unit);
      expect(other.spec).toEqual(unit.spec);
      expect([other.effectiveness(), other.repair_s, other.worn]).toEqual(
        [unit.effectiveness(), unit.repair_s, unit.worn]);
      expect(unitsInSection(copy, unit.spec.section)).toContain(other);
    }
    expect(copy.avionics.cms.Esm).toBe(unitById(copy, eSensorUnitKey.Esm));
    for (const [section, capacity] of Object.entries(u.hull.structure.spec.sectionCapacity_t)) {
      const mass = live.filter(f => f !== u.hull.structure && f.spec.section === section).reduce((sum, f) => sum + f.spec.mass_t, 0);
      expect(capacity).toBeCloseTo(1.2 * mass, 6);
    }
  }
});

test('a bridge order and an installed radar use the same CMS control path', () => {
  const ship = createSpaceShip(1, { hullNumber: 11, side: eSide.Blue }, new PlayerHelm());
  ship.sensors.radar.on = true;
  expect(ship.units.avionics.cms.Search.On).toBe(true);
  ship.units.avionics.cms.Search.SetOn(false);
  expect(ship.sensors.radar.on).toBe(false);
});
