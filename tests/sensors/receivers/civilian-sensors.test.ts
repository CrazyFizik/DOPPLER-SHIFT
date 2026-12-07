import { expect, test } from 'vitest';
import { SHIPS, TRADER_BLUEPRINT } from '../../../src/sim/blueprints';
import { createSpaceShip, PlayerHelm } from '../../../src/sim/ship/spaceShip';
import { eSide } from '../../../src/sim/ship/enums';
import { radiatorIntensity } from '../../../src/sim/ship/electricalBudget';
import { propulsionIntensity } from '../../../src/sim/ship/thermalSignature';
import { equipmentTransmissions } from '../../../src/sim/ship/electromagneticSignature';
import { esmSnr } from '../../../src/sim/sensors/signature';

const pair = () => [
  createSpaceShip(1, { side: eSide.Red, hullNumber: 72, blueprint: SHIPS.swift }, new PlayerHelm()),
  createSpaceShip(2, { side: eSide.Neutral, hullNumber: 72, blueprint: TRADER_BLUEPRINT }, new PlayerHelm()),
];

test('shared installed drive and hotel loads give the loaded merchant the same passive IR as Swift', () => {
  const [swift, merchant] = pair();
  expect(radiatorIntensity(merchant.blueprint)).toBe(radiatorIntensity(swift.blueprint));
  for (const thrust of [0, 0.2, 1]) {
    const applied = { thrust, rcsTranslation: 0, rcsTorque: 0 };
    expect(propulsionIntensity(merchant.blueprint, applied).main)
      .toBe(propulsionIntensity(swift.blueprint, applied).main);
  }
  // Turning on their different active radars is a legitimate thermal distinction: the merchant's
  // MR-25 draws more than Swift's MR-20.
  expect(radiatorIntensity(merchant.blueprint, { radar: true }))
    .toBeGreaterThan(radiatorIntensity(swift.blueprint, { radar: true }));
});

test('at 500 km the common plant and burning engine supply the same detectable equipment lines', () => {
  const ships = pair();
  for (const [thrust, frequencies] of [[0, [0.075]], [0.2, [0.075, 0.36]]] as const) {
    for (const ship of ships) {
      ship.helm.thrust = thrust;
      const detectable = equipmentTransmissions(ship).filter(line => esmSnr(500, line.power) >= 1)
        .sort((a, b) => a.params.carrier_GHz - b.params.carrier_GHz);
      expect(detectable).toHaveLength(frequencies.length);
      for (let i = 0; i < frequencies.length; i++) {
        // Installed units keep their own manufacturing tolerance; they do not share a hull fingerprint.
        expect(detectable[i].params.carrier_GHz).toBeCloseTo(frequencies[i], 3);
      }
    }
  }
});

test('closer passive interception can distinguish Swift military electronics without inventing merchant weapons', () => {
  const [swift, merchant] = pair();
  const bands = (ship: typeof swift) => equipmentTransmissions(ship).filter(line => esmSnr(25, line.power) >= 1)
    .map(line => line.params.carrier_GHz);
  // Swift's Mk I fire-control radar leaks a line at 1.9 GHz; the merchant carries none.
  expect(bands(swift).some(carrier => Math.abs(carrier - 1.9) < 0.01)).toBe(true);
  expect(bands(merchant).some(carrier => Math.abs(carrier - 1.9) < 0.01)).toBe(false);
});
