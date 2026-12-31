import { expect, test } from 'vitest';
import { massBudget } from '../src/sim/blueprints';
import { fleetProject } from '../src/sim/fleetBlueprints';
import { ShipRating } from '../src/sim/ai/ShipRating';
import { eFaction, eService, eShipRank, eShipType } from '../src/sim/ship/enums';
import { rankOf } from '../src/sim/ship/registry';
import { electricalBudget } from '../src/sim/ship/electricalBudget';
import { allUnits, unitsFromBlueprint } from '../src/sim/ship/units';
import { Passage } from '../src/game/ceres/Passage';

test('Herald commissions as an independent Earth survey cruiser with a long-wave observatory', () => {
  const bp = fleetProject(eFaction.SolarEmpire, eShipType.LightCruiser, 1);
  expect(bp.id).toBe('herald');
  expect(bp.service).toBe(eService.Independent);
  const mass = massBudget(bp);
  expect(mass).toMatchObject({ dry: 5292, propellant: 7224, wet: 12516 });
  expect(rankOf(mass.wet)).toBe(eShipRank.I);
  const installed = unitsFromBlueprint(bp);
  expect(installed.crew.habitat.spec.crew).toBe(18);
  expect(installed.avionics.irst.spec.modelId).toBe('irstLw');
  expect(allUnits(installed).reduce((sum, unit) => sum + unit.installedMass(), 0)).toBeCloseTo(mass.dry, 8);
  const { tankLength_m, tankRadius_m, dryLength_m } = bp.massGeometry;
  expect(tankLength_m).toBeLessThan(dryLength_m);
  const envelope = Math.PI * tankRadius_m ** 2 * tankLength_m;
  expect(mass.propellant / (0.0708 * envelope)).toBeLessThan(0.9);
  // A cruising warship: 1 g at full load and 344 km/s of Δv.
  expect(bp.thruster.engine.thrust_kN / mass.wet / 9.80665).toBeCloseTo(1, 2);
  expect(Passage.Budget(bp, 1)).toBeCloseTo(400 * Math.log(mass.wet / mass.dry));
  expect(Passage.Budget(bp, 1)).toBeCloseTo(344.3, 1);
  expect(electricalBudget(bp).maximum_MW).toBeLessThanOrEqual(bp.powerPlant.electric_MW * 0.75);
  expect(ShipRating.Design(bp)).toBeGreaterThan(ShipRating.Design(fleetProject(eFaction.SolarEmpire, eShipType.Frigate, 1)));
});
