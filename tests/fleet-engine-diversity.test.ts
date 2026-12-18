import { describe, expect, it } from 'vitest';
import { massBudget, SHIPS } from '../src/sim/blueprints';
import { electricalBudget } from '../src/sim/ship/electricalBudget';
import { allUnits, unitsFromBlueprint } from '../src/sim/ship/units';
import { ePropulsionCycle } from '../src/sim/ship/enums';

const comparisonIds = ['swift', 'pike', 'ravenIIB', 'burevestnik', 'sentinel'] as const;

describe('five propulsion comparison designs', () => {
  it('fits three propulsion families with a common patrol drive', () => {
    expect(new Set(comparisonIds.map((id) => SHIPS[id].thruster.engine.id)).size).toBe(4);
    expect(new Set(comparisonIds.map((id) => SHIPS[id].thruster.engine.cycle)).size).toBe(3);
  });

  it('Raven shares the Pelican platform and trades freight for endurance', () =>
  {
    const raven = SHIPS.pike, pelican = SHIPS.trader;
    const units = unitsFromBlueprint(raven);
    expect(raven.thruster.engine).toBe(SHIPS.swift.thruster.engine);
    expect(raven.thruster.engine).toBe(pelican.thruster.engine);
    expect(raven.powerPlant).toEqual(pelican.powerPlant);
    expect(raven.radar.id).toBe(pelican.radar.id);
    expect(units.avionics.esm.spec.modelId).toBe(unitsFromBlueprint(pelican).avionics.esm.spec.modelId);
    expect(raven.massGeometry.tankRadius_m).toBe(pelican.massGeometry.tankRadius_m);
    expect(raven.massGeometry.dryLength_m - pelican.massGeometry.dryLength_m).toBe(15);
    expect(raven.massGeometry.tankLength_m - pelican.massGeometry.tankLength_m).toBe(15);
    expect(raven.payload.cargo_t).toBe(0);
    expect(raven.propellant.capacity_t).toBeGreaterThan(pelican.propellant.capacity_t);
    expect(massBudget(raven)).toMatchObject({ dry: 312, wet: 992 });
    expect(allUnits(units).reduce((sum, unit) => sum + unit.installedMass(), 0)).toBeCloseTo(312, 9);
  });

  it.each(comparisonIds)('%s gives its propellant allocation room within the tank envelope', (id) => {
    const bp = SHIPS[id];
    const volume = Math.PI * bp.massGeometry.tankRadius_m ** 2 * bp.massGeometry.tankLength_m;
    // Water density is a lower bound for the brine; mixed fusion supplies use the LH2 bound.
    const density_kgm3 = bp.thruster.engine.cycle === ePropulsionCycle.NuclearSaltWater ? 1000 : 70.8;
    expect(bp.propellant.capacity_t * 1000 / volume).toBeLessThanOrEqual(density_kgm3 * 0.9);
  });

  it.each(comparisonIds)('%s budgets its generator and two radiator temperature loops', (id) => {
    const bp = SHIPS[id];
    const load_W = electricalBudget(bp).maximum_MW * 1e6;
    // Use the design budget of 25% conversion,
    // 600 K rejection + 350 K equipment, emissivity 0.9, unobstructed two-sided panels.
    const radiance = (temperature_K: number) => 0.9 * 5.670374419e-8 * temperature_K ** 4;
    const emittingArea_m2 = 3 * load_W / radiance(600) + load_W / radiance(350);
    // 3 kg/m² of panel planform = 1.5 kg/m² of total emitting area; 20% installation reserve.
    const cooling_t = emittingArea_m2 * 1.5 / 1000 * 1.2;
    const generatorAndDistribution_t = bp.powerPlant.electric_MW; // explicit 1 t/MWe allowance
    expect(bp.powerPlant.mass_t).toBeGreaterThanOrEqual(cooling_t + generatorAndDistribution_t);
  });

  it('gives the fusion frigate a drive of the corvette class: no less thrust, jet power or Δv', () => {
    const fusion = SHIPS.sentinel;
    const corvette = SHIPS.burevestnik;
    const courier = SHIPS.swift;
    const jetPower = (bp: typeof fusion) => bp.thruster.engine.thrust_kN * bp.thruster.engine.exhaustVelocity_kms / 2;
    const deltaV = (bp: typeof fusion) => bp.thruster.engine.exhaustVelocity_kms * Math.log(massBudget(bp).wet / massBudget(bp).dry);
    expect(fusion.thruster.engine.cycle).toBe(ePropulsionCycle.Fusion);
    expect(fusion.thruster.engine.thrust_kN).toBeGreaterThanOrEqual(corvette.thruster.engine.thrust_kN);
    expect(jetPower(fusion)).toBeGreaterThanOrEqual(jetPower(corvette));
    expect(deltaV(fusion)).toBeGreaterThanOrEqual(deltaV(corvette));
    expect(courier.thruster.engine.exhaustVelocity_kms).toBeLessThan(100);
    expect(fusion.thruster.rcs.translationThrust_kN).toBeLessThan(fusion.thruster.engine.thrust_kN);
  });
});
