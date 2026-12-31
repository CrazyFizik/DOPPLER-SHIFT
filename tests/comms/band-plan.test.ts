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
import { eSide } from '../../src/sim/ship/enums';
import { RadarEquation } from '../../src/sim/sensors/radar/RadarEquation';
import { DAMAGE_TUNING } from '../../src/sim/ship/damageTuning';
import { wear } from '../fixtures/faults';

const terminal = BandPlan.Terminal('commsTerminal');
const reach = (band_GHz: number): number => LinkBudget.Reach_km(terminal, band_GHz, terminal.gain_dBi, terminal.noiseTemperature_K);

test('each side reports on its own block; the distress channel is shared', () => {
  expect(BandPlan.NetOf(eSide.Blue)).toBe(eCommsNet.MartianRepublic);
  expect(BandPlan.NetOf(eSide.Red)).toBe(eCommsNet.SolarEmpire);
  expect(BandPlan.NetOf(eSide.Neutral)).toBe(eCommsNet.Civil);
  expect(BandPlan.Channels(eCommsNet.MartianRepublic)).toHaveLength(6);
  expect(BandPlan.Channels(eCommsNet.SolarEmpire)).toHaveLength(6);
  expect(BandPlan.Channels(eCommsNet.Civil)).toHaveLength(4);
  expect(BandPlan.NetBand_GHz(eCommsNet.MartianRepublic)).toBe(2.875);
  expect(BandPlan.NetBand_GHz(eCommsNet.SolarEmpire)).toBe(3.625);
  expect(BandPlan.Distress_GHz).toBe(3.35);
  for (const net of Object.values(eCommsNet)) expect(BandPlan.Channels(net)).not.toContain(BandPlan.Distress_GHz);
});

test('two terminals reach about 30,000 km at 3 GHz, and the reach falls as 1/f', () => {
  expect(reach(3)).toBeGreaterThan(28_500);
  expect(reach(3)).toBeLessThan(31_500);
  expect(reach(2.875) / reach(3.625)).toBeCloseTo(3.625 / 2.875, 9);
  // The Earth net reaches about a fifth less than the Martian one.
  expect(reach(BandPlan.NetBand_GHz(eCommsNet.SolarEmpire)) / reach(BandPlan.NetBand_GHz(eCommsNet.MartianRepublic))).toBeCloseTo(0.79, 2);
  expect(LinkBudget.Delivers(terminal, 3, 29_000, 0, 500)).toBe(true);
  expect(LinkBudget.Delivers(terminal, 3, 31_000, 0, 500)).toBe(false);
  // A base's larger antenna hears ten times farther.
  expect(LinkBudget.Reach_km(terminal, 3, BandPlan.Station.gain_dBi, BandPlan.Station.noiseTemperature_K) / reach(3)).toBeCloseTo(10, 6);
});

test('the terminal leaks its tone on its net channel while it works', () => {
  const blue = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11, blueprint: KESTREL_BLUEPRINT }, new PlayerHelm());
  const red = createSpaceShip(2, { side: eSide.Red, hullNumber: 12, blueprint: KESTREL_BLUEPRINT }, new PlayerHelm());
  const leak = (band_GHz: number) => RadarEquation.EsmPowerOfEirp(terminal.leak_W, band_GHz);
  const leaks = (ship: typeof blue) => equipmentTransmissions(ship).filter((transmission) => transmission.params.carrier_GHz >= 2.85 && transmission.params.carrier_GHz <= 3.9);
  expect(blue.units.avionics.comms.Net).toBe(eCommsNet.MartianRepublic);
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

test('a struck terminal is silent until repaired, then sends at reduced power until a yard restores it', () => {
  const radio = (id: number) => createSpaceShip(id, { side: eSide.Blue, hullNumber: id }, new PlayerHelm()).units.avionics.comms;
  const a = radio(1);
  const b = radio(2);
  const distance = reach(a.Band_GHz) * 0.9;
  expect(a.Reaches(b, distance)).toBe(true);
  a.ApplyFault(30);
  expect(a.CanLink).toBe(false);
  expect(b.Reaches(a, 1)).toBe(false);
  a.AdvanceRepair(30);
  expect(a.Transmitter.burstPower_kW).toBe(terminal.burstPower_kW * DAMAGE_TUNING.damagedOutput);
  expect(a.Reaches(b, distance)).toBe(false);
  expect(b.Reaches(a, distance)).toBe(true);
  expect(b.Model.burstPower_kW).toBe(terminal.burstPower_kW);
  a.AdvanceRepair(3600);
  expect(a.Reaches(b, distance)).toBe(false);
  a.Restore();
  expect(a.Reaches(b, distance)).toBe(true);
});

test('fleet command loses a distant report at reduced transmitter power and hears it after a refit', () =>
{
  const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
  const radio = ship.units.avionics.comms;
  const full = LinkBudget.Reach_km(terminal, radio.Band_GHz, BandPlan.Station.gain_dBi, BandPlan.Station.noiseTemperature_K);
  const command = new FleetCommand(eSide.Blue, { x: 0.9 * full, y: 0 }, () => 0.5);
  expect(command.hears(ship)).toBe(true);
  wear(radio);
  expect(command.hears(ship)).toBe(false);
  ship.helm.s.pos = { x: 50_000, y: 0 };
  expect(command.hears(ship)).toBe(true);
  ship.helm.s.pos = { x: 0, y: 0 };
  radio.Restore();
  expect(command.hears(ship)).toBe(true);
});

test('the band plan rejects channels outside the block, overlaps and an empty net', () => {
  const valid = JSON.parse(JSON.stringify(comms)) as typeof comms;
  expect(() => BandPlan.Check(valid)).not.toThrow();
  const outside = JSON.parse(JSON.stringify(comms)) as typeof comms;
  outside.nets.solarEmpire = [3.95];
  expect(() => BandPlan.Check(outside)).toThrow(/outside the block/);
  const overlap = JSON.parse(JSON.stringify(comms)) as typeof comms;
  overlap.nets.civil = [3.225, 3.36];
  expect(() => BandPlan.Check(overlap)).toThrow(/overlap/);
  const empty = JSON.parse(JSON.stringify(comms)) as typeof comms;
  empty.nets.martianRepublic = [];
  expect(() => BandPlan.Check(empty)).toThrow(/at least one channel/);
});
