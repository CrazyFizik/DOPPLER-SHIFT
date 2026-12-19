/**
 * Band plan, link budget and the terminal's leak.
 */
import { expect, test } from 'vitest';
import comms from '../../data/comms.json';
import { FleetCommand } from '../../src/sim/ai/fleetCommand';
import { BandPlan } from '../../src/sim/comms/BandPlan';
import { LinkBudget } from '../../src/sim/comms/LinkBudget';
import { eCommsNet } from '../../src/sim/comms/enums';
import { KESTREL_BLUEPRINT } from '../../src/sim/blueprints';
import { createSpaceShip, PlayerHelm } from '../../src/sim/ship/spaceShip';
import { equipmentTransmissions } from '../../src/sim/ship/electromagneticSignature';
import { eSide, eUnitStatus } from '../../src/sim/ship/enums';
import { esmPowerOfEirp } from '../../src/sim/sensors/radarEquation';

const terminal = BandPlan.Terminal('commsTerminal');
const reach = (band_GHz: number): number => LinkBudget.Reach_km(terminal, band_GHz, terminal.gain_dBi, terminal.noiseTemperature_K);

test('each side reports on its own block; the distress channel is shared', () => {
  expect(BandPlan.NetOf(eSide.Blue)).toBe(eCommsNet.Imperial);
  expect(BandPlan.NetOf(eSide.Red)).toBe(eCommsNet.Royal);
  expect(BandPlan.NetOf(eSide.Neutral)).toBe(eCommsNet.Civil);
  expect(BandPlan.Channels(eCommsNet.Imperial)).toHaveLength(6);
  expect(BandPlan.Channels(eCommsNet.Royal)).toHaveLength(6);
  expect(BandPlan.Channels(eCommsNet.Civil)).toHaveLength(4);
  expect(BandPlan.NetBand_GHz(eCommsNet.Imperial)).toBe(2.875);
  expect(BandPlan.NetBand_GHz(eCommsNet.Royal)).toBe(3.625);
  expect(BandPlan.Distress_GHz).toBe(3.35);
  for (const net of Object.values(eCommsNet)) expect(BandPlan.Channels(net)).not.toContain(BandPlan.Distress_GHz);
});

test('two terminals reach about 30,000 km at 3 GHz, and the reach falls as 1/f', () => {
  expect(reach(3)).toBeGreaterThan(28_500);
  expect(reach(3)).toBeLessThan(31_500);
  expect(reach(2.875) / reach(3.625)).toBeCloseTo(3.625 / 2.875, 9);
  // The Royal net reaches about a fifth less than the Imperial one.
  expect(reach(BandPlan.NetBand_GHz(eCommsNet.Royal)) / reach(BandPlan.NetBand_GHz(eCommsNet.Imperial))).toBeCloseTo(0.79, 2);
  expect(LinkBudget.Delivers(terminal, 3, 29_000, 0, 500)).toBe(true);
  expect(LinkBudget.Delivers(terminal, 3, 31_000, 0, 500)).toBe(false);
  // A base's larger antenna hears ten times farther.
  expect(LinkBudget.Reach_km(terminal, 3, BandPlan.Station.gain_dBi, BandPlan.Station.noiseTemperature_K) / reach(3)).toBeCloseTo(10, 6);
});

test('the terminal leaks its tone on its net channel while it works', () => {
  const blue = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11, blueprint: KESTREL_BLUEPRINT }, new PlayerHelm());
  const red = createSpaceShip(2, { side: eSide.Red, hullNumber: 12, blueprint: KESTREL_BLUEPRINT }, new PlayerHelm());
  const leak = (band_GHz: number) => esmPowerOfEirp(terminal.leak_W, band_GHz);
  const leaks = (ship: typeof blue) => equipmentTransmissions(ship).filter((transmission) => transmission.params.carrier_GHz >= 2.85 && transmission.params.carrier_GHz <= 3.9);
  expect(blue.units.avionics.comms.Net).toBe(eCommsNet.Imperial);
  // Each unit's carrier carries its own small fingerprint offset.
  const carriers = (ship: typeof blue) => leaks(ship).map((transmission) => transmission.params.carrier_GHz);
  expect(carriers(blue)).toHaveLength(1);
  expect(Math.abs(carriers(blue)[0] / 2.875 - 1)).toBeLessThan(0.01);
  expect(carriers(red)).toHaveLength(1);
  expect(Math.abs(carriers(red)[0] / 3.625 - 1)).toBeLessThan(0.01);
  expect(leaks(blue)[0].power).toBeCloseTo(leak(2.875), 12);
  blue.units.avionics.comms.Destroy();
  expect(leaks(blue)).toEqual([]);
});

test('a terminal fault only reduces the outgoing report, then recovers in two stages', () => {
  const radio = (id: number) => createSpaceShip(id, { side: eSide.Blue, hullNumber: id }, new PlayerHelm()).units.avionics.comms;
  const a = radio(1);
  const b = radio(2);
  const distance = reach(a.Band_GHz) * 0.9;
  expect(a.Reaches(b, distance)).toBe(true);
  a.ApplyFault(eUnitStatus.Failure, () => 30);
  expect(a.CanLink).toBe(false);
  expect(b.Reaches(a, 1)).toBe(false);
  a.AdvanceRepair(30);
  expect(a.Transmitter.burstPower_kW).toBe(terminal.burstPower_kW / 2);
  expect(a.Reaches(b, distance)).toBe(false);
  expect(b.Reaches(a, distance)).toBe(true);
  expect(b.Model.burstPower_kW).toBe(terminal.burstPower_kW);
  a.AdvanceRepair(30);
  expect(a.Reaches(b, distance)).toBe(true);
});

test('fleet command loses a distant report at half transmitter power and hears it after repair', () =>
{
  const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
  const radio = ship.units.avionics.comms;
  const command = new FleetCommand(eSide.Blue, { x: 250_000, y: 0 }, () => 0.5);
  expect(command.hears(ship)).toBe(true);
  radio.ApplyFault(eUnitStatus.Damaged, () => 30);
  expect(command.hears(ship)).toBe(false);
  ship.helm.s.pos = { x: 50_000, y: 0 };
  expect(command.hears(ship)).toBe(true);
  ship.helm.s.pos = { x: 0, y: 0 };
  radio.AdvanceRepair(30);
  expect(command.hears(ship)).toBe(true);
});

test('the band plan rejects channels outside the block, overlaps and an empty net', () => {
  const valid = JSON.parse(JSON.stringify(comms)) as typeof comms;
  expect(() => BandPlan.Check(valid)).not.toThrow();
  const outside = JSON.parse(JSON.stringify(comms)) as typeof comms;
  outside.nets.royal = [3.95];
  expect(() => BandPlan.Check(outside)).toThrow(/outside the block/);
  const overlap = JSON.parse(JSON.stringify(comms)) as typeof comms;
  overlap.nets.civil = [3.225, 3.36];
  expect(() => BandPlan.Check(overlap)).toThrow(/overlap/);
  const empty = JSON.parse(JSON.stringify(comms)) as typeof comms;
  empty.nets.imperial = [];
  expect(() => BandPlan.Check(empty)).toThrow(/at least one channel/);
});
