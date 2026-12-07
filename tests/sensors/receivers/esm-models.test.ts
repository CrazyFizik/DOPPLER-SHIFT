import { expect, test } from 'vitest';
import { SHIPS, type ShipBlueprint } from '../../../src/sim/blueprints';
import { createRng } from '../../../src/sim/rng';
import { eSensorUnitKey, eTrackSource } from '../../../src/sim/sensors/enums';
import { stepEsm } from '../../../src/sim/sensors/passive';
import { esmPowerOf, esmReceiverGain } from '../../../src/sim/sensors/radarEquation';
import { esmSnr } from '../../../src/sim/sensors/signature';
import { SENSOR_UNITS } from '../../../src/sim/sensors/sensorSuite';
import { SENSOR_TUNING } from '../../../src/sim/sensors/tuning';
import { createEncounter, emptyEnvironment, stepEncounter } from '../../../src/sim/ship/encounter';
import { equipmentTransmissions } from '../../../src/sim/ship/electromagneticSignature';
import { electricalBudget } from '../../../src/sim/ship/electricalBudget';
import { eSide, eUnitStatus } from '../../../src/sim/ship/enums';
import { createSpaceShip, esmReceiveScale, PlayerHelm } from '../../../src/sim/ship/spaceShip';
import { allUnits, SensorUnit } from '../../../src/sim/ship/units';
import { at, searching } from '../../fixtures/sensors';

const fittings = [
  ['swift', 'esm80', 'ESM-80', -80],
  ['trader', 'esm80', 'ESM-80', -80],
  ['bogatyr', 'esm80', 'ESM-80', -80],
  ['pike', 'esm90', 'ESM-90', -90],
  ['burevestnik', 'esm90', 'ESM-90', -90],
  ['sentinel', 'esm110', 'ESM-110', -100],
] as const;

test.each(fittings)('%s fits the selected %s receiver without changing its mass share', (hull, id, name, sensitivity) => {
  const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 1, blueprint: SHIPS[hull] }, new PlayerHelm());
  expect(ship.units.avionics.esm.spec.modelId).toBe(id);
  expect(SENSOR_UNITS[id]).toMatchObject({ role: eSensorUnitKey.Esm, model: name, share: .25, sensitivity_dBm: sensitivity });
});

function quietScene(hull: keyof typeof SHIPS, distance: number, targetBlueprint: ShipBlueprint = SHIPS.burevestnik) {
  const observer = createSpaceShip(1, { side: eSide.Blue, hullNumber: 1, blueprint: SHIPS[hull] }, new PlayerHelm());
  const target = createSpaceShip(2, { side: eSide.Red, hullNumber: 2, blueprint: targetBlueprint }, new PlayerHelm());
  target.helm.s.pos = { x: distance, y: 0 };
  for (const ship of [observer, target]) {
    ship.transponder.on = false;
    ship.sensors.radar.on = false;
    ship.sensors.radar.fireControlOn = false;
    ship.units.avionics.irst.powered = false;
    ship.units.avionics.pcl.powered = false;
  }
  const encounter = createEncounter(19, [observer, target], emptyEnvironment());
  const step = () => { for (let second = 0; second < 3; second++) stepEncounter(encounter, 1); };
  const heard = () => observer.sensors.tracker.tracks.some(track => track.sources.includes(eTrackSource.Esm));
  return { observer, target, encounter, step, heard };
}

test.each([
  ['swift', 500, false], ['trader', 500, false], ['bogatyr', 500, false],
  ['pike', 500, true], ['burevestnik', 500, true],
  ['pike', 1500, false], ['sentinel', 1500, true],
] as const)('%s hears the same quiet source at %s km according to its own receiver', (hull, distance, expected) => {
  const scene = quietScene(hull, distance);
  const transmitted = equipmentTransmissions(scene.target);
  scene.step();
  expect(scene.heard()).toBe(expected);
  expect(equipmentTransmissions(scene.target)).toEqual(transmitted);
});

test('receiver degradation and power loss still suppress an otherwise detectable source', () => {
  const weak = quietScene('sentinel', 1500);
  weak.observer.units.avionics.esm.condition = { status: eUnitStatus.Damaged, health: .1 };
  weak.step();
  expect(weak.heard()).toBe(false);
  const off = quietScene('sentinel', 500);
  off.observer.units.avionics.esm.powered = false;
  off.step();
  expect(off.heard()).toBe(false);
});

test.each(['swift', 'pike', 'sentinel'] as const)('%s applies its threshold once, before bearing and parameter precision', hull => {
  const { observer } = quietScene(hull, 1000);
  const scale = esmReceiveScale(observer);
  expect(scale).toBeCloseTo(esmReceiverGain(observer.units.avionics.esm.spec.set.sensitivity_dBm!), 14);
  const distance = 1000;
  const power = (distance / SENSOR_TUNING.esm.rangeRef_km) ** 2 / scale;
  const hear = (strength: number, receiver = scale, range = distance) => stepEsm(at(1, 0, 0),
    [at(2, range, 0, searching(strength))], receiver, createRng(19));
  expect(hear(power * .999999)).toHaveLength(0);
  const report = hear(power * 1.000001)[0];
  expect(report.snr).toBeCloseTo(1.000001, 12);
  expect(report.err).toBeCloseTo(Math.hypot(.2, 2 / Math.sqrt(report.snr!)) * Math.PI / 180, 12);
  expect(report.params!.sigma).toBeCloseTo(Math.hypot(.04, .05 / Math.sqrt(report.snr!)), 12);
  expect(hear(power * 1.000001, 0)).toHaveLength(0);
  expect(hear(power * 1e9, scale, SENSOR_TUNING.esm.maxRange_km + 1)).toHaveLength(0);
});

test('reference power and isolated receivers keep the fixed ESM-90 normalization', () => {
  expect(SENSOR_TUNING.esm.referenceSensitivity_dBm).toBe(-90);
  expect([-80, -90, -100].map(esmReceiverGain)).toEqual([.1, 1, 10]);
  const own = at(1, 0, 0), source = at(2, 1000, 0, searching(1));
  const report = stepEsm(own, [source], 1, createRng(19))[0];
  expect(report.snr).toBe(esmSnr(1000, 1));
});

test.each([['swift', false], ['pike', true]] as const)('CMS-off %s still uses its fitted ESM for SIGNAL', (hull, expected) => {
  const power = esmPowerOf(SHIPS.swift.radar, false);
  const range = SENSOR_TUNING.esm.rangeRef_km * Math.sqrt(power / 2);
  expect(range).toBeLessThan(SENSOR_TUNING.esm.maxRange_km);
  const scene = quietScene(hull, range, SHIPS.swift);
  scene.target.sensors.radar.on = true;
  scene.observer.units.avionics.cms.powered = false;
  scene.step();
  expect(scene.observer.rwr.radarSignal).toBe(expected);
  expect(scene.observer.sensors.tracker.tracks).toHaveLength(0);
});

test('Swift retains current boat equipment when only its ESM receiver model changes', () => {
  const fit = (blueprint: ShipBlueprint) => createSpaceShip(1, { side: eSide.Red, hullNumber: 72, blueprint }, new PlayerHelm());
  const before = fit(SHIPS.swift), after = fit(SHIPS.swift);
  expect(after.blueprint.layout).toBe('boat');
  expect(after.units.crew.habitat.spec).toMatchObject({ modelId: 'lss3', mass_t: 9 });
  expect(after.units.avionics.ppli.spec).toMatchObject({ modelId: 'ppliTerminal', mass_t: 1 });
  expect(after.units.flight.computer.spec).toMatchObject({ modelId: 'triplexGuidance', mass_t: 5 });
  // A receiver-only reference refit keeps the current boat's LSS/PPLI and mass allocation.
  // The patrol layout is not a control: it carries a different life-support module.
  const reference = SENSOR_UNITS.esm90;
  before.units.avionics.esm = new SensorUnit({ ...before.units.avionics.esm.spec,
    modelId: reference.id, model: reference.model, description: reference.description, set: reference });
  const otherSpecs = (ship: typeof before) => allUnits(ship.units).filter(unit => unit.spec.installationId !== eSensorUnitKey.Esm).map(unit => unit.spec);
  expect(otherSpecs(after)).toEqual(otherSpecs(before));
  expect(after.units.avionics.esm.installedMass()).toBe(before.units.avionics.esm.installedMass());
  expect(electricalBudget(after.blueprint)).toEqual(electricalBudget(before.blueprint));
  expect(equipmentTransmissions(after)).toEqual(equipmentTransmissions(before));
  expect(after.units.avionics.esm.copy().spec.set).toBe(SENSOR_UNITS.esm80);
});
