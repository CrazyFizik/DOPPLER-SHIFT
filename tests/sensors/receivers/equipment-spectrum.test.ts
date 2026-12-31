import { expect, test } from 'vitest';
import { SHIPS } from '../../../src/sim/blueprints';
import { FUSION_REFERENCE_BLUEPRINT } from '../../fixtures/referenceHulls';
import { eEmitterKind, eSpectralClass } from '../../../src/sim/sensors/enums';
import { createEncounter, stepEncounter } from '../../../src/sim/ship/encounter';
import { equipmentEmissions, equipmentLines, equipmentTransmissions } from '../../../src/sim/ship/electromagneticSignature';
import { eSide } from '../../../src/sim/ship/enums';
import { createDefaultFlight } from '../../../src/sim/ship/flightState';
import { createSpaceShip, PlayerHelm } from '../../../src/sim/ship/spaceShip';
import { allUnits } from '../../../src/sim/ship/units';
import { LinkMargin } from '../../../src/sim/sensors/LinkMargin';
import { EsmReceiver } from '../../../src/sim/sensors/units/EsmReceiver';
import { SensorSuite } from '../../../src/sim/sensors/catalog/SensorSuite';
import { createRng } from '../../../src/sim/rng';
import { at } from '../../fixtures/sensors';

test('a quiet Burevestnik leaks equipment lines at medium range, loses them at distance and goes dark without power', () => {
  const ship = createSpaceShip(2, { side: eSide.Red, hullNumber: 1 }, new PlayerHelm());
  const transmissions = equipmentTransmissions(ship);
  expect(transmissions.length).toBeGreaterThan(0);
  expect(transmissions.every(line => line.kind === eEmitterKind.Equipment)).toBe(true);
  const observer = at(1, 0, 0);
  const hear = (distance: number) => EsmReceiver.Receive(observer, [at(2, distance, 0, { transmissions })], 1, createRng(19));
  expect(hear(500).length).toBeGreaterThan(0);
  // Nominal reach and a stochastic detection are different quantities.
  expect(transmissions.some(line => LinkMargin.Esm(1_000, line.power, 1) >= 1)).toBe(true);
  expect(transmissions.every(line => LinkMargin.Esm(2_000, line.power, 1) < 1)).toBe(true);
  expect(hear(15_000)).toHaveLength(0);
  for (const unit of allUnits(ship.units)) unit.powered = false;
  expect(EsmReceiver.Receive(observer, [at(2, 500, 0, { transmissions: equipmentTransmissions(ship) })], 1, createRng(19))).toHaveLength(0);
});

test.each(Object.values(SHIPS))('$id has an explicit spectrum for every fitted component', (bp) => {
  const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 1 }, createDefaultFlight(bp), new PlayerHelm());
  for (const unit of allUnits(ship.units)) expect(() => equipmentLines(unit.spec.installationId, unit.spec.modelId)).not.toThrow();
  expect(equipmentEmissions(bp).length).toBeGreaterThan(0);
});

test.each(Object.entries(SensorSuite.Models))('%s has an explicit spectrum before any ship carries it', (model, unit) => {
  expect(equipmentLines(unit.role, model).length).toBeGreaterThan(0);
});

test.each(Object.values(SHIPS))('$id leaks little against the load behind each set', (bp) => {
  const idle = (slot: 'radar' | 'fireControl' | 'ew' | 'mainEngine', model: string) => equipmentLines(slot, model).reduce((sum, line) => sum + line.eirp_W, 0);
  const { radar } = bp;
  // Standby electronics: at most a thousandth of the set's own hotel load.
  expect(idle('radar', radar.id)).toBeLessThanOrEqual(radar.hotel_kW);
  expect(idle('fireControl', radar.fireControl.id)).toBeLessThanOrEqual(radar.fireControl.hotel_kW);
  expect(idle('ew', bp.ew.id)).toBeLessThanOrEqual(bp.ew.hotel_kW);
  // An idle drive: at most a ten-thousandth of what its generator can deliver.
  expect(idle('mainEngine', bp.thruster.engine.id)).toBeLessThanOrEqual(bp.powerPlant.electric_MW * 100);
});

test('nominal equipment models are shared immutable catalogue entries', () => {
  const swift = equipmentEmissions(SHIPS.swift);
  const raven = equipmentEmissions(SHIPS.pike);
  const computer = swift.find(model => model.band_GHz === 0.1248)!;
  expect(raven.find(model => model.band_GHz === 0.1248)).toBe(computer);
  expect(Object.isFrozen(swift)).toBe(true);
  expect(Object.isFrozen(computer)).toBe(true);
  expect(Reflect.set(computer, 'band_GHz', 99)).toBe(false);
  expect(computer.band_GHz).toBe(0.1248);
});

test('component lines disappear when equipment is switched off, and return when restored', () => {
  const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 1 }, new PlayerHelm());
  const initial = equipmentTransmissions(ship);
  const computer = ship.units.flight.computer;
  computer.SetSwitchedOff(true);
  expect(equipmentTransmissions(ship)).toHaveLength(initial.length - 1);
  computer.SetSwitchedOff(false);
  expect(equipmentTransmissions(ship)).toEqual(initial);
  for (const unit of allUnits(ship.units)) unit.powered = false;
  expect(equipmentTransmissions(ship)).toEqual([]);
});

test('drive operation increases only its own RF leakage without exposing model IDs', () => {
  const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 1 }, new PlayerHelm());
  const coast = equipmentTransmissions(ship);
  ship.helm.thrust = 1;
  const burn = equipmentTransmissions(ship);
  expect(burn.length).toBe(coast.length);
  expect(burn.filter((line, i) => line.power > coast[i].power)).toHaveLength(2);
  for (const line of burn) {
    expect(line.kind).toBe(eEmitterKind.Equipment);
    expect(Object.keys(line).sort()).toEqual(['kind', 'params', 'power']);
  }
});

test('the physical snapshot uses A-D search carriers above the nominal first channel', () => {
  const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 1 }, new PlayerHelm());
  ship.sensors.radar.on = true;
  const encounter = createEncounter(7, [ship]);
  const carriers: number[] = [];
  for (let channel = 0; channel < 4; channel++) {
    ship.sensors.radar.channel = channel;
    stepEncounter(encounter, 1);
    carriers.push(encounter.snapshot[0].transmissions!.find(t => t.kind === eEmitterKind.Radar)!.params.carrier_GHz);
  }
  expect(carriers[0]).toBeCloseTo(ship.blueprint.radar.emission.band_GHz, 1);
  expect(carriers[3] / carriers[0]).toBeCloseTo((ship.blueprint.radar.emission.band_GHz + 0.6) / ship.blueprint.radar.emission.band_GHz, 10);
});

test('fusion propulsion has a distinct thermal source family in the snapshot', () => {
  const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 1 }, createDefaultFlight(FUSION_REFERENCE_BLUEPRINT), new PlayerHelm());
  const encounter = createEncounter(7, [ship]);
  (ship.controller as PlayerHelm).push({ kind: 'goTo', point: { x: 10_000, y: 0 } });
  for (let second = 0; second < 30; second++) stepEncounter(encounter, 1);
  expect(ship.helm.thrust).toBeGreaterThan(0);
  expect(encounter.snapshot[0].irClass).toBe(eSpectralClass.Fusion);
});
