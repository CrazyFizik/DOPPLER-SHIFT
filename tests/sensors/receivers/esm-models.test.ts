import { expect, test } from 'vitest';
import { SHIPS, type ShipBlueprint } from '../../../src/sim/blueprints';
import { eStreamPurpose } from '../../../src/sim/enums';
import { SIM_DT } from '../../../src/sim/clock';
import { createRng } from '../../../src/sim/rng';
import { eSensorUnitKey, eTrackSource } from '../../../src/sim/sensors/enums';
import { esmCell, stepEsm } from '../../../src/sim/sensors/passive';
import { esmPowerOf, esmReceiverGain } from '../../../src/sim/sensors/radarEquation';
import { LinkMargin } from '../../../src/sim/sensors/LinkMargin';
import { directionFinderOf, REFERENCE_ESM, SENSOR_UNITS } from '../../../src/sim/sensors/sensorSuite';
import { SENSOR_TUNING } from '../../../src/sim/sensors/tuning';
import { createEncounter, emptyEnvironment, stepEncounter } from '../../../src/sim/ship/encounter';
import { equipmentTransmissions } from '../../../src/sim/ship/electromagneticSignature';
import { electricalBudget } from '../../../src/sim/ship/electricalBudget';
import { eSide, eUnitStatus } from '../../../src/sim/ship/enums';
import { createSpaceShip, esmReceiveScale, PlayerHelm } from '../../../src/sim/ship/spaceShip';
import { allUnits } from '../../../src/sim/ship/units';
import { EsmReceiver } from '../../../src/sim/sensors/units/EsmReceiver';
import { at, searching } from '../../fixtures/sensors';

const fittings = [
  ['swift', 'esm80', 'ESM-80', -80],
  ['trader', 'esm80', 'ESM-80', -80],
  ['bogatyr', 'esm80', 'ESM-80', -80],
  ['pike', 'esm80', 'ESM-80', -80],
  ['burevestnik', 'esm90', 'ESM-90', -90],
  ['sentinel', 'esm100', 'ESM-100', -100],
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
    ship.transponder.Switch(false);
    ship.sensors.radar.on = false;
    ship.sensors.radar.fireControlOn = false;
    ship.units.avionics.irst.powered = false;
    ship.units.avionics.pcl.powered = false;
    // A silent radio: its event reports would be bursts.
    ship.units.avionics.comms.powered = false;
  }
  const encounter = createEncounter(19, [observer, target], emptyEnvironment());
  const step = () => { for (let second = 0; second < 3; second++) stepEncounter(encounter, 1); };
  const heard = () => observer.sensors.contacts.Records.some(track => track.sources.includes(eTrackSource.Esm));
  return { observer, target, encounter, step, heard };
}

test.each([
  ['swift', 500, false], ['trader', 500, false], ['bogatyr', 500, false],
  ['pike', 500, false], ['burevestnik', 500, true],
  ['pike', 1500, false], ['burevestnik', 1500, false], ['sentinel', 1500, true],
] as const)('%s hears the same quiet source at %s km according to its own receiver', (hull, distance, expected) => {
  const scene = quietScene(hull, distance);
  const transmitted = equipmentTransmissions(scene.target);
  scene.step();
  expect(scene.heard()).toBe(expected);
  expect(equipmentTransmissions(scene.target)).toEqual(transmitted);
});

test('ESM shutdown clears existing false bearings between samples and prevents new ones', () =>
{
  const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
  const { esm, irst, cms } = ship.units.avionics;
  irst.SetSwitchedOff(true);
  const encounter = createEncounter(19, [ship]);
  // Force one noise excursion on the next receiver visit in an otherwise empty sky.
  const forceNoise = () =>
  {
    let draws = 0;
    encounter.streams.set(`${ship.id}:${eStreamPurpose.Ghost}`, () => draws++ === 0 ? 0.9999999999 : 0.5);
    stepEncounter(encounter, 1);
  };
  forceNoise();
  expect(esm.Ghosts.Active).toBe(1);
  esm.SetSwitchedOff(true);
  stepEncounter(encounter, SIM_DT);
  expect(esm.Ghosts.Active).toBe(0);
  forceNoise();
  expect(cms.Looks.filter(look => look.Sensor === eTrackSource.Esm)).toEqual([]);
  expect(esm.Ghosts.Active).toBe(0);
  esm.SetSwitchedOff(false);
  forceNoise();
  expect(esm.Ghosts.Active).toBe(1);
});

test('receiver damage reduces the intercept rate and power loss stops reception', () => {
  const normal = quietScene('sentinel', 2500);
  normal.step();
  expect(normal.heard()).toBe(true);
  const weak = quietScene('sentinel', 2500);
  weak.observer.units.avionics.esm.ApplyFault(eUnitStatus.Damaged, () => 3600);
  weak.step();
  // A marginal line can still be heard. Count individual intercepts, before CMS memory.
  const intercepts = (scene: typeof normal) => {
    let count = 0;
    for (let second = 0; second < 240; second++) {
      stepEncounter(scene.encounter, 1);
      count += scene.observer.units.avionics.cms.Looks.filter(look =>
        look.Detected && look.Sensor === eTrackSource.Esm && look.Source === scene.target.id).length;
    }
    return count;
  };
  const healthy = intercepts(normal);
  expect(healthy).toBeGreaterThan(120);
  expect(intercepts(weak)).toBeLessThan(healthy / 2);
  const off = quietScene('sentinel', 500);
  off.observer.units.avionics.esm.powered = false;
  off.step();
  expect(off.heard()).toBe(false);
});

test.each(['swift', 'pike', 'burevestnik', 'sentinel'] as const)('%s applies its threshold once, before bearing and parameter precision', hull => {
  const { observer } = quietScene(hull, 1000);
  const scale = esmReceiveScale(observer);
  expect(scale).toBeCloseTo(esmReceiverGain(observer.units.avionics.esm.spec.set.sensitivity_dBm!), 14);
  const distance = 1000;
  const power = (distance / SENSOR_TUNING.esm.rangeRef_km) ** 2 / scale;
  const df = directionFinderOf(observer.units.avionics.esm.spec.set);
  const hear = (strength: number, receiver = scale, range = distance) => stepEsm(at(1, 0, 0),
    [at(2, range, 0, searching(strength))], receiver, createRng(19), undefined, [], df);
  // Independent stationary looks at the nominal reach. North's approximation gives Pd ≈ 0.528.
  const random = createRng(19);
  const own = at(1, 0, 0), source = at(2, distance, 0, searching(power));
  let hits = 0;
  for (let i = 0; i < 4000; i++) hits += stepEsm(own, [source], scale, random, undefined, [], df).length;
  expect(Math.abs(hits / 4000 - .527981)).toBeLessThan(.035);
  expect(hear(power * .1)).toHaveLength(0);
  const report = hear(power * 1.000001)[0];
  expect(report.snr).toBeCloseTo(1.000001, 12);
  // Amplitude comparison: the antenna's 360°/N beam over 1.6·√(2 SNR), never below the floor.
  expect(report.err).toBeCloseTo(Math.hypot(df.bearingFloor_deg * Math.PI / 180, 2 * Math.PI / df.dfAntennas / (1.6 * Math.sqrt(2 * report.snr!))), 12);
  expect(report.params!.sigma).toBeCloseTo(Math.hypot(.04, .05 / Math.sqrt(report.snr!)), 12);
  expect(hear(power * 1.000001, 0)).toHaveLength(0);
  expect(hear(power * 1e9, scale, SENSOR_TUNING.esm.maxRange_km + 1)).toHaveLength(0);
});

test('reference power and isolated receivers keep the fixed ESM-90 normalization', () => {
  expect(SENSOR_TUNING.esm.referenceSensitivity_dBm).toBe(-90);
  expect([-80, -90, -100].map(esmReceiverGain)).toEqual([.1, 1, 10]);
  const own = at(1, 0, 0), source = at(2, 1000, 0, searching(1));
  const report = stepEsm(own, [source], 1, createRng(19))[0];
  expect(report.snr).toBe(LinkMargin.Esm(1000, 1, 1));
});

test.each([['swift', false], ['pike', false], ['burevestnik', true]] as const)('CMS-off %s still uses its fitted ESM for SIGNAL', (hull, expected) => {
  const power = esmPowerOf(SHIPS.swift.radar, false);
  const range = SENSOR_TUNING.esm.rangeRef_km * Math.sqrt(power / 2);
  expect(range).toBeLessThan(SENSOR_TUNING.esm.maxRange_km);
  const scene = quietScene(hull, range, SHIPS.swift);
  scene.target.sensors.radar.on = true;
  scene.observer.units.avionics.cms.powered = false;
  scene.step();
  expect(scene.observer.rwr.radarSignal).toBe(expected);
  expect(scene.observer.sensors.contacts.Records).toHaveLength(0);
});

test('Swift retains current boat equipment when only its ESM receiver model changes', () => {
  const fit = (blueprint: ShipBlueprint) => createSpaceShip(1, { side: eSide.Red, hullNumber: 72, blueprint }, new PlayerHelm());
  const before = fit(SHIPS.swift), after = fit(SHIPS.swift);
  expect(after.blueprint.layout).toBe('boat');
  expect(after.units.crew.habitat.spec).toMatchObject({ modelId: 'lss3', mass_t: 9 });
  expect(after.units.avionics.comms.spec).toMatchObject({ modelId: 'commsTerminal', mass_t: 1 });
  expect(after.units.flight.computer.spec).toMatchObject({ modelId: 'triplexGuidance', mass_t: 5 });
  // A receiver-only reference refit keeps the current boat's LSS/comms terminal and mass allocation.
  // The patrol layout is not a control: it carries a different life-support module.
  const reference = SENSOR_UNITS.esm90;
  before.units.avionics.esm = new EsmReceiver({ ...before.units.avionics.esm.spec,
    modelId: reference.id, model: reference.model, description: reference.description, set: reference });
  const otherSpecs = (ship: typeof before) => allUnits(ship.units).filter(unit => unit.spec.installationId !== eSensorUnitKey.Esm).map(unit => unit.spec);
  expect(otherSpecs(after)).toEqual(otherSpecs(before));
  expect(after.units.avionics.esm.installedMass()).toBe(before.units.avionics.esm.installedMass());
  expect(electricalBudget(after.blueprint)).toEqual(electricalBudget(before.blueprint));
  expect(equipmentTransmissions(after)).toEqual(equipmentTransmissions(before));
  expect(after.units.avionics.esm.copy().spec.set).toBe(SENSOR_UNITS.esm80);
});

test('each ESM model has its own direction finder, from coarse to fine, and Burevestnik fits the reference', () => {
  const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 1, blueprint: SHIPS.burevestnik }, new PlayerHelm());
  expect(ship.units.avionics.esm.spec.set).toBe(REFERENCE_ESM);
  expect(directionFinderOf(REFERENCE_ESM)).toEqual({ dfAntennas: 8, bearingFloor_deg: 1 });
  // At the threshold the cell is the antenna's 360°/N beam over 1.6·√2: about 20° for eight.
  expect(esmCell().Bearing_rad / (Math.PI / 180)).toBeCloseTo(45 / (1.6 * Math.SQRT2), 12);
  const ladder = ['esm80', 'esm90', 'esm100'].map(id => directionFinderOf(SENSOR_UNITS[id]));
  for (let i = 1; i < ladder.length; i++) {
    expect(esmCell(ladder[i]).Bearing_rad).toBeLessThan(esmCell(ladder[i - 1]).Bearing_rad);
    expect(ladder[i].bearingFloor_deg).toBeLessThan(ladder[i - 1].bearingFloor_deg);
  }
  // Even the finest ESM stays coarser than PCL's calibration floor.
  expect(ladder[ladder.length - 1].bearingFloor_deg).toBeGreaterThan(SENSOR_TUNING.passive.bearingAccuracy_deg);
});
