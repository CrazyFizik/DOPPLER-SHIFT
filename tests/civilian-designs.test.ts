import { expect, test } from 'vitest';
import shipData from '../data/ships.json';
import { blueprintSummary, inertialRatingsFromBlueprint, massBudget, readShipBlueprints, SHIPS } from '../src/sim/blueprints';
import { electricalBudget } from '../src/sim/ship/electricalBudget';
import { SHIP_TYPES } from '../src/sim/ship/registry';
import { allUnits, unitsFromBlueprint } from '../src/sim/ship/units';
import { SHIP_NAMES, sizeTag } from '../src/sim/shipNames';

const designs = [
  { id: 'trader', dry: 1472, wet: 3552, cargo: 880, pds: 'civilian', nameColumn: 1 },
  { id: 'bogatyr', dry: 2510, wet: 7820, cargo: 980, pds: 'boat', nameColumn: 0 },
] as const;

test.each(designs)('$id closes its loaded mass through actual installed units', ({ id, dry, wet, cargo }) => {
  const bp = SHIPS[id];
  const mass = massBudget(bp);
  const units = unitsFromBlueprint(bp);
  expect(bp.payload.cargo_t).toBe(cargo);
  expect(mass.dry).toBe(dry);
  expect(mass.wet).toBe(wet);
  expect(units.weapons.bay.spec.modelId).toBe('cargoBay');
  expect(units.weapons.bay.installedMass()).toBe(cargo);
  expect(allUnits(units).reduce((sum, unit) => sum + unit.installedMass(), 0)).toBeCloseTo(dry, 9);
});

test.each(designs)('$id carries only defensive point defence, navigation radar and decoys', ({ id, pds }) => {
  const bp = SHIPS[id];
  const units = unitsFromBlueprint(bp);
  expect(bp.pds.id).toBe(pds);
  expect(bp.payload.weapons_t).toBe(bp.pds.mass_t + bp.cmee.mass_t);
  expect(units.weapons.cmee.installed).toBe(true);
  expect(bp.tubes).toBe(0);
  expect(bp.loadout).toEqual({});
  expect(units.weapons.pds.installed).toBe(true);
  expect(units.avionics.fireControl.installed).toBe(false);
  expect(bp.radar.id).toBe('nsr400L');
  expect(bp.ew.jammer.power_kW).toBe(0);
  expect(bp.ew.drfmGhosts).toBe(0);
  expect(electricalBudget(bp).spare_MW).toBeGreaterThan(0);
});

test.each(designs)('$id keeps its project name in the actual registered-mass pool', ({ id, nameColumn }) => {
  const bp = SHIPS[id];
  const group = sizeTag(massBudget(bp).wet, SHIP_TYPES[bp.shipType].hull);
  expect(SHIP_NAMES[group].map(pair => pair[nameColumn])).toContain(bp.name.split('-class ')[0]);
});

test.each(designs)('$id can supply its rated attitude torque within its hull length', ({ id }) => {
  const bp = SHIPS[id];
  const torque = inertialRatingsFromBlueprint(bp).maxTorque;
  // Torque and thrust both split into the two M8 channels, preserving this effective arm.
  const arm = torque / (1000 * bp.thruster.rcs.translationThrust_kN);
  expect(arm).toBeGreaterThan(0);
  expect(arm).toBeLessThanOrEqual(bp.massGeometry.dryLength_m / 2);
});

test('the merchant carries freight at frigate size on the Swift drive and hotel power', () => {
  const bp = SHIPS.trader;
  expect(bp.shipType).toBe('merchant');
  expect(bp.service).toBe('independent');
  expect(bp.thruster.engine).toBe(SHIPS.swift.thruster.engine);
  expect(bp.powerPlant).toEqual(SHIPS.swift.powerPlant);
  // The same outer hull as the frigate: only the tank inside is longer.
  expect(bp.massGeometry).toEqual({ ...SHIPS.sentinel.massGeometry, tankLength_m: 105 });
  expect(blueprintSummary(bp).deltaV_kms).toBeCloseTo(44.04, 2);
  // A merchant stays above 0.1 g at full load.
  expect(blueprintSummary(bp).accelFull_ms2 / 9.80665).toBeGreaterThan(0.1);
  const volume = Math.PI * bp.massGeometry.tankRadius_m ** 2 * bp.massGeometry.tankLength_m;
  expect(bp.propellant.capacity_t * 1000 / 70.8).toBeLessThan(volume * 0.9);
});

test('the rescue tug budgets service fluid separately from its own propulsion load', () => {
  const bp = SHIPS.bogatyr;
  const units = unitsFromBlueprint(bp);
  expect(bp.shipType).toBe('auxiliary');
  expect(bp.service).toBe('formation');
  expect(bp.thruster.engine).toBe(SHIPS.burevestnik.thruster.engine);
  expect(units.flight.rcs.spec.modelId).toBe('hotWater');
  expect(units.flight.tank.spec.modelId).toBe('brineCells');
  expect(units.energy.powerPlant.spec.modelId).toBe('auxiliaryFissionBrayton');
  const fill = bp.payload.cargo_t - 150 - 30;
  expect(fill).toBe(800);
  expect(fill).toBeGreaterThanOrEqual(SHIPS.burevestnik.propellant.capacity_t);
  const volume = Math.PI * bp.massGeometry.tankRadius_m ** 2 * bp.massGeometry.tankLength_m;
  // At water density, own and service fluids together leave at least 10% for internal clearances.
  expect(bp.propellant.capacity_t + fill).toBeLessThan(volume * 0.9);
  expect(blueprintSummary(bp).deltaV_kms).toBeCloseTo(207, 0);
  // Engineering bound only: retain the 300 t water reserve and all service cargo while
  // carrying a fully loaded Burevestnik; the game does not yet integrate a towing joint.
  const attached = massBudget(SHIPS.burevestnik).wet;
  const mass = massBudget(bp);
  const mainOnlyDeltaV = bp.thruster.engine.exhaustVelocity_kms
    * Math.log((mass.wet + attached) / (mass.dry + 300 + attached));
  expect(0.8 * mainOnlyDeltaV).toBeGreaterThan(110);
  expect(bp.thruster.engine.thrust_kN / (mass.wet + attached)).toBeGreaterThan(0.39);
});

test('cargo is an explicit required non-negative mass on every blueprint', () => {
  expect(Object.keys(SHIPS)).toHaveLength(8);
  for (const bp of Object.values(SHIPS)) expect(bp.payload.cargo_t, bp.id).toBeGreaterThanOrEqual(0);
  const missing = structuredClone(shipData.ships.trader);
  Reflect.deleteProperty(missing.payload, 'cargo_t');
  expect(() => readShipBlueprints({ missing })).toThrow('missing.payload.cargo_t: missing');
  const negative = structuredClone(shipData.ships.trader);
  negative.payload.cargo_t = -1;
  expect(() => readShipBlueprints({ negative })).toThrow('negative.payload.cargo_t');
});

test('replacing an equal ordnance allocation with cargo preserves the mass budget', () => {
  const original = shipData.ships.burevestnik;
  const weapons_t = SHIPS.burevestnik.cmee.mass_t;
  const cargo_t = original.payload.weapons_t - weapons_t;
  const bp = readShipBlueprints({ cargoFit: { ...original, pds: 'none', tubes: 0, tubeSize: 0, loadout: { sarh: 0, arm: 0 },
    payload: { ...original.payload, weapons_t, cargo_t } } }).cargoFit;
  expect(bp.payload.cargo_t).toBe(cargo_t);
  expect(bp.payload.weapons_t).toBe(weapons_t);
  expect(unitsFromBlueprint(bp).weapons.bay.installedMass()).toBe(cargo_t);
  expect(massBudget(bp)).toEqual(massBudget(SHIPS.burevestnik));
});
