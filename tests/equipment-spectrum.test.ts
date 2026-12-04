import { expect, test } from 'vitest';
import { SHIPS } from '../src/sim/blueprints';
import { FUSION_REFERENCE_BLUEPRINT } from './fixtures/referenceHulls';
import { eEmitterKind, eSpectralClass } from '../src/sim/sensors/enums';
import { createEncounter, stepEncounter } from '../src/sim/ship/encounter';
import { equipmentEmissions, equipmentLines, equipmentTransmissions } from '../src/sim/ship/electromagneticSignature';
import { eSide, eUnitStatus } from '../src/sim/ship/enums';
import { createDefaultFlight } from '../src/sim/ship/flightState';
import { createSpaceShip, PlayerHelm } from '../src/sim/ship/spaceShip';
import { allUnits } from '../src/sim/ship/units';

test.each(Object.values(SHIPS))('$id has an explicit spectrum for every fitted component', (bp) => {
  const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 1 }, createDefaultFlight(bp), new PlayerHelm());
  for (const unit of allUnits(ship.units)) expect(() => equipmentLines(unit.spec.installationId, unit.spec.modelId)).not.toThrow();
  expect(equipmentEmissions(bp).length).toBeGreaterThan(0);
});

test('nominal equipment models are shared immutable catalogue entries', () => {
  const swift = equipmentEmissions(SHIPS.swift);
  const raven = equipmentEmissions(SHIPS.pike);
  const computer = swift.find(model => model.band_GHz === 0.125)!;
  expect(raven.find(model => model.band_GHz === 0.125)).toBe(computer);
  expect(Object.isFrozen(swift)).toBe(true);
  expect(Object.isFrozen(computer)).toBe(true);
  expect(Reflect.set(computer, 'band_GHz', 99)).toBe(false);
  expect(computer.band_GHz).toBe(0.125);
});

test('component lines disappear when equipment is switched off, and return when restored', () => {
  const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 1 }, new PlayerHelm());
  const initial = equipmentTransmissions(ship);
  const computer = ship.units.flight.computer;
  computer.condition.status = eUnitStatus.Offline;
  expect(equipmentTransmissions(ship)).toHaveLength(initial.length - 1);
  computer.condition.status = eUnitStatus.Online;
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
