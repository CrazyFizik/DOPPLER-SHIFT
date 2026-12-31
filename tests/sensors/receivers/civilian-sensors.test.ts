import { expect, test } from 'vitest';
import { SHIPS, TRADER_BLUEPRINT } from '../../../src/sim/blueprints';
import { createSpaceShip, PlayerHelm } from '../../../src/sim/ship/spaceShip';
import { eSide } from '../../../src/sim/ship/enums';
import { radiatorIntensity } from '../../../src/sim/ship/electricalBudget';
import { propulsionIntensity } from '../../../src/sim/ship/thermalSignature';
import { equipmentTransmissions } from '../../../src/sim/ship/electromagneticSignature';
import { ChannelPlan } from '../../../src/sim/sensors/ChannelPlan';
import { LinkMargin } from '../../../src/sim/sensors/LinkMargin';

const pair = () => [
  createSpaceShip(1, { side: eSide.Red, hullNumber: 72, blueprint: SHIPS.swift }, new PlayerHelm()),
  createSpaceShip(2, { side: eSide.Neutral, hullNumber: 72, blueprint: TRADER_BLUEPRINT }, new PlayerHelm()),
];

test('shared installed drive and hotel loads give the loaded merchant the same passive IR as Swift', () => {
  const [swift, merchant] = pair();
  expect(radiatorIntensity(merchant.blueprint)).toBe(radiatorIntensity(swift.blueprint));
  for (const thrust of [0, 0.2, 1]) {
    const applied = { thrust, exhaustFactor: 1, rcsTranslation: 0, rcsTorque: 0 };
    expect(propulsionIntensity(merchant.blueprint, applied).main)
      .toBe(propulsionIntensity(swift.blueprint, applied).main);
  }
  // Turning on their different active radars is a legitimate thermal distinction: the merchant's
  // NSR-400L draws more than Swift's NSR-300L.
  expect(radiatorIntensity(merchant.blueprint, { radar: true }))
    .toBeGreaterThan(radiatorIntensity(swift.blueprint, { radar: true }));
});

test('Swift and Hardy share their engine and plant, but the fitted search sets differ at medium range', () => {
  const [swift, merchant] = pair();
  for (const thrust of [0, 0.2, 1]) {
    swift.helm.thrust = merchant.helm.thrust = thrust;
    const heard = (ship: typeof swift, km: number) => equipmentTransmissions(ship)
      .filter(line => LinkMargin.Esm(km, line.power, 1) >= 1);
    const channel = (ship: typeof swift, km: number, band: number) => heard(ship, km)
      .find(line => ChannelPlan.ChannelOf(line.params.carrier_GHz) === ChannelPlan.ChannelOf(band));
    const engine = (ship: typeof swift) => channel(ship, 1_000, 0.3736);
    expect(engine(swift)).toBeDefined();
    expect(engine(merchant)?.power).toBe(engine(swift)?.power);
    for (const ship of [swift, merchant]) {
      expect(channel(ship, 500, 0.07212)).toBeDefined();
      const own = ship === swift ? 1.248 : 1.118;
      const other = ship === swift ? 1.118 : 1.248;
      expect(channel(ship, 100, own)).toBeDefined();
      expect(channel(ship, 100, other)).toBeUndefined();
    }
  }
});

test('closer passive interception can distinguish Swift military electronics without inventing merchant weapons', () => {
  const [swift, merchant] = pair();
  const bands = (ship: typeof swift) => equipmentTransmissions(ship).filter(line => LinkMargin.Esm(25, line.power, 1) >= 1)
    .map(line => line.params.carrier_GHz);
  // Swift's FCR-150Ku fire-control radar leaks a line at 1.935 GHz; the merchant carries none.
  expect(bands(swift).some(carrier => Math.abs(carrier - 1.935) < 0.01)).toBe(true);
  expect(bands(merchant).some(carrier => Math.abs(carrier - 1.935) < 0.01)).toBe(false);
});
