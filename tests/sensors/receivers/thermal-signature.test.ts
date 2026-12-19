import { describe, expect, it } from 'vitest';
import { SHIPS } from '../../../src/sim/blueprints';
import { applyUnitConsequences } from '../../../src/sim/ship/damage';
import { createEncounter, stepEncounter } from '../../../src/sim/ship/encounter';
import { eSide, eUnitStatus } from '../../../src/sim/ship/enums';
import { applyOrder, createSpaceShip, PlayerHelm } from '../../../src/sim/ship/spaceShip';
import { jetIntensity, propulsionIntensity } from '../../../src/sim/ship/thermalSignature';

describe('propulsion thermal signature', () => {
  it('holds the receiver calibration fixed when a design changes', () => {
    expect(jetIntensity(3500, 35)).toBe(1);
    expect(jetIntensity(3500, 182)).toBeCloseTo(5.2);
    expect(jetIntensity(24, 500)).toBeCloseTo(6000 / 61250);
    expect(jetIntensity(3500, 35, 0.5)).toBe(0.5);
  });

  it('uses the damaged exhaust velocity alongside the applied main thrust', () => {
    const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
    ship.units.flight.mainEngine.ApplyFault(eUnitStatus.Damaged, () => 3600);
    applyUnitConsequences(ship);
    applyOrder(ship, { kind: 'goTo', point: { x: 0, y: 10_000 } });
    stepEncounter(createEncounter(7, [ship]), 1);
    expect(ship.helm.thrust).toBeGreaterThan(0);
    // Half force and 1.25 times the mass flow give 182 * 0.5 / 1.25 = 72.8 km/s.
    expect(propulsionIntensity(ship.blueprint, ship.helm).main)
      .toBeCloseTo(ship.helm.thrust * jetIntensity(3500, 72.8), 10);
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
    expect(applied.main).toBeCloseTo(1.3);
    expect(applied.rcs).toBeCloseTo(0.5 * jetIntensity(450, 3));
    expect(propulsionIntensity(bp, { thrust: 0, exhaustFactor: 1, rcsTranslation: 0, rcsTorque: 0 })).toEqual({ main: 0, rcs: 0 });
  });
});
