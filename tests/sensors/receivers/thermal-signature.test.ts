import { describe, expect, it } from 'vitest';
import { SHIPS } from '../../../src/sim/blueprints';
import { applyUnitConsequences } from '../../../src/sim/ship/damage';
import { createEncounter, stepEncounter } from '../../../src/sim/ship/encounter';
import { eSide } from '../../../src/sim/ship/enums';
import { engineModel } from '../../../src/sim/ship/equipment';
import { InfraredBand } from '../../../src/sim/sensors/InfraredBand';
import { SensorTuning } from '../../../src/sim/sensors/SensorTuning';
import { applyOrder, createSpaceShip, PlayerHelm } from '../../../src/sim/ship/spaceShip';
import { driveIntensity, driveRadiatorIntensity, jetIntensity, plantRadiatorIntensity, propulsionIntensity } from '../../../src/sim/ship/thermalSignature';
import { wear } from '../../fixtures/faults';

describe('propulsion thermal signature', () => {
  it('holds the receiver calibration fixed when a design changes', () => {
    expect(jetIntensity(3500, 35)).toBe(1);
    expect(jetIntensity(3500, 182)).toBeCloseTo(5.2);
    expect(jetIntensity(24, 500)).toBeCloseTo(6000 / 61250);
    expect(jetIntensity(3500, 35, 0.5)).toBe(0.5);
  });

  it('uses the damaged exhaust velocity alongside the applied main thrust', () => {
    const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
    wear(ship.units.flight.mainEngine);
    applyUnitConsequences(ship);
    applyOrder(ship, { kind: 'goTo', point: { x: 0, y: 10_000 } });
    stepEncounter(createEncounter(7, [ship]), 1);
    expect(ship.helm.thrust).toBeGreaterThan(0);
    // 4/5 of the force at 5/4 of the mass flow give 182 * 0.64 = 116.48 km/s.
    const rated = ship.blueprint.thruster.engine.thrust_kN;
    expect(propulsionIntensity(ship.blueprint, ship.helm).main)
      .toBeCloseTo(ship.helm.thrust * (jetIntensity(rated, 116.48) + driveRadiatorIntensity(4.88)), 10);
  });

  it('reads every radiator by its power in the reference band, at one brightness', () => {
    const ir = SensorTuning.ir;
    const share = (temperature_K: number) => InfraredBand.Fraction(temperature_K, ir.referenceBand_um);
    // Intensity 1 is 300 Jy at 43,000 km over 3–5 µm, some 2.8 MW in the band.
    expect(ir.referencePower_MW).toBeCloseTo(2.79, 2);
    // A megawatt of ship load sheds 3 MW at 600 K and 1 MW at 350 K; drive panels run at 1,500 K.
    expect(plantRadiatorIntensity(1)).toBeCloseTo(ir.radiatorBrightness * (3 * share(600) + share(350)) / ir.referencePower_MW, 12);
    expect(driveRadiatorIntensity(1)).toBeCloseTo(ir.radiatorBrightness * 1_000 * share(1_500) / ir.referencePower_MW, 9);
    expect(driveRadiatorIntensity(10)).toBeCloseTo(10 * driveRadiatorIntensity(1), 12);
    expect(driveRadiatorIntensity(0)).toBe(0);
  });

  it('gives a gas core that outruns its coolant hot panels, and a cooler core none', () => {
    const engine = (id: string) => engineModel(id, 'test');
    // Swift's 50 km/s core and Raven's 35 km/s one share a jet power; the hotter exhaust leaves more heat aboard.
    expect(jetIntensity(3_500, 50)).toBeCloseTo(jetIntensity(5_000, 35), 12);
    expect(driveIntensity(engine('openGas3500'))).toBeGreaterThan(1.5 * driveIntensity(engine('openGas5000')));
    for (const id of ['solidCore3000', 'liquidCore4000', 'vaporCore4000', 'closedGas37000'])
      expect(engine(id).radiatorHeat_GW).toBe(0);
  });

  it('hears a turn with the main off, for either torque direction', () => {
    const bp = SHIPS.burevestnik;
    const turn = propulsionIntensity(bp, { thrust: 0, exhaustFactor: 1, rcsTranslation: 0, rcsTorque: 0.5 });
    const opposite = propulsionIntensity(bp, { thrust: 0, exhaustFactor: 1, rcsTranslation: 0, rcsTorque: -0.5 });
    expect(turn.main).toBe(0);
    expect(turn.rcs).toBeCloseTo(0.5 * 450 * 3 / (2 * 61250));
    expect(opposite).toEqual(turn);
  });

  it('sums both applied banks once and preserves partial-thrust telemetry', () => {
    const bp = SHIPS.burevestnik;
    const applied = propulsionIntensity(bp, { thrust: 0.25, exhaustFactor: 1, rcsTranslation: 0.25, rcsTorque: -0.25 });
    // A quarter of the rated jet and of the radiators' heat, relative to the full-thrust reference plume.
    expect(applied.main).toBeCloseTo(0.25 * driveIntensity(bp.thruster.engine), 10);
    expect(applied.rcs).toBeCloseTo(0.5 * jetIntensity(450, 3));
    expect(propulsionIntensity(bp, { thrust: 0, exhaustFactor: 1, rcsTranslation: 0, rcsTorque: 0 })).toEqual({ main: 0, rcs: 0 });
  });
});
