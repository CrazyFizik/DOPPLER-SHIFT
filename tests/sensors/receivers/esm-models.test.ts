import { radarHeard } from '../../../src/game/bridgeWarnings';
import { shipView } from '../../../src/sim/ship/view';
import { expect, test } from 'vitest';
import { SHIPS, type ShipBlueprint } from '../../../src/sim/blueprints';
import { createRng } from '../../../src/sim/rng';
import { eSensorUnitKey, eTrackSource } from '../../../src/sim/sensors/enums';
import { EsmReceiver } from '../../../src/sim/sensors/units/EsmReceiver';
import { RadarEquation } from '../../../src/sim/sensors/radar/RadarEquation';
import { LinkMargin } from '../../../src/sim/sensors/LinkMargin';
import { SensorSuite } from '../../../src/sim/sensors/catalog/SensorSuite';
import { SensorTuning } from '../../../src/sim/sensors/SensorTuning';
import { createEncounter, emptyEnvironment, stepEncounter } from '../../../src/sim/ship/encounter';
import { equipmentTransmissions } from '../../../src/sim/ship/electromagneticSignature';
import { electricalBudget } from '../../../src/sim/ship/electricalBudget';
import { eSide } from '../../../src/sim/ship/enums';
import { createSpaceShip, esmReceiveScale, PlayerHelm } from '../../../src/sim/ship/spaceShip';
import { allUnits } from '../../../src/sim/ship/units';
import { at, searching } from '../../fixtures/sensors';
import { wear } from '../../fixtures/faults';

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
  expect(SensorSuite.Models[id]).toMatchObject({ role: eSensorUnitKey.Esm, model: name, share: .25, sensitivity_dBm: sensitivity });
});

function quietScene(hull: keyof typeof SHIPS, distance: number, targetBlueprint: ShipBlueprint = SHIPS.burevestnik, seed = 19) {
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
  const encounter = createEncounter(seed, [observer, target], emptyEnvironment());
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

test('receiver damage reduces the intercept rate and power loss stops reception', () => {
  const normal = quietScene('sentinel', 2500);
  // At 2500 km, one ESM-100 look is 6.50° vs the 6.495° sector ceiling, so admission completes on look 4.
  normal.step();
  stepEncounter(normal.encounter, 1);
  expect(normal.heard()).toBe(true);
  const weak = quietScene('sentinel', 2500);
  wear(weak.observer.units.avionics.esm);
  weak.step();
  // A marginal line can still be heard now and then. Compare the best chance on the air, before CMS memory.
  const chance = (scene: typeof normal) => {
    stepEncounter(scene.encounter, 1);
    return Math.max(0, ...scene.observer.units.avionics.cms.Looks.filter(look =>
      look.Sensor === eTrackSource.Esm && look.Source === scene.target.id).map(look => look.Chance));
  };
  const healthy = chance(normal);
  expect(healthy).toBeGreaterThan(0.5);
  expect(chance(weak)).toBeLessThan(healthy);
  const off = quietScene('sentinel', 500);
  off.observer.units.avionics.esm.powered = false;
  off.step();
  expect(off.heard()).toBe(false);
});

test.each(['swift', 'pike', 'burevestnik', 'sentinel'] as const)('%s applies its threshold once, before bearing and parameter precision', hull => {
  const { observer } = quietScene(hull, 1000);
  const scale = esmReceiveScale(observer);
  expect(scale).toBeCloseTo(RadarEquation.EsmReceiverGain(observer.units.avionics.esm.spec.set.sensitivity_dBm!), 14);
  const distance = 1000;
  const power = (distance / SensorTuning.esm.rangeRef_km) ** 2 / scale;
  const df = SensorSuite.DirectionFinder(observer.units.avionics.esm.spec.set);
  const hear = (strength: number, receiver = scale, range = distance) => EsmReceiver.Receive(at(1, 0, 0),
    [at(2, range, 0, searching(strength))], receiver, createRng(19), undefined, [], df);
  // At the nominal reach North's approximation gives Pd ≈ 0.528.
  expect(hear(power)[0].chance).toBeCloseTo(.527981, 5);
  expect(hear(power * .1)).toHaveLength(0);
  const report = hear(power * 1.000001)[0];
  expect(report.snr).toBeCloseTo(1.000001, 12);
  // Amplitude comparison: the antenna's 360°/N beam over 1.6·√(2 SNR), never below the floor.
  expect(report.err).toBeCloseTo(Math.hypot(df.bearingFloor_deg * Math.PI / 180, 2 * Math.PI / df.dfAntennas / (1.6 * Math.sqrt(2 * report.snr!))), 12);
  expect(report.params!.sigma).toBeCloseTo(Math.hypot(.04, .05 / Math.sqrt(report.snr!)), 12);
  expect(hear(power * 1.000001, 0)).toHaveLength(0);
  expect(hear(power * 1e9, scale, SensorTuning.esm.maxRange_km + 1)).toHaveLength(0);
});

test('reference power and isolated receivers keep the fixed ESM-90 normalization', () => {
  expect(SensorTuning.esm.referenceSensitivity_dBm).toBe(-90);
  expect([-80, -90, -100].map(RadarEquation.EsmReceiverGain)).toEqual([.1, 1, 10]);
  const own = at(1, 0, 0), source = at(2, 1000, 0, searching(1));
  const report = EsmReceiver.Receive(own, [source], 1, createRng(19))[0];
  expect(report.snr).toBe(LinkMargin.Esm(1000, 1, 1));
});

test.each([['swift', false], ['pike', false], ['burevestnik', true]] as const)('CMS-off %s suppresses SIGNAL and restores the fitted receiver on recovery', (hull, expected) => {
  // Just inside the instrument's limit NSR-400L lies under ESM-80's threshold and well over ESM-90's.
  const range = 0.999 * SensorTuning.esm.maxRange_km;
  const margin = (sensitivity_dBm: number) => RadarEquation.RfReceiverMargin(range, RadarEquation.SearchEsmPower(SHIPS.pike.radar),
    { sensitivity_dBm, maxRange_km: SensorTuning.esm.maxRange_km, gain_dBi: SensorTuning.esm.receiverGain_dBi });
  expect(margin(-80)).toBeLessThan(0.7);
  expect(margin(-90)).toBeGreaterThan(5);
  const scene = quietScene(hull, range, SHIPS.pike, 1);
  scene.target.sensors.radar.on = true;
  const control = quietScene(hull, range, SHIPS.pike, 1);
  control.target.sensors.radar.on = true;
  // The fitted model determines the intercept on each visit. SIGNAL holds earlier hits too.
  const sample = (trial: typeof scene) => {
    const hits: boolean[] = [];
    for (let second = 0; second < 3; second++) {
      stepEncounter(trial.encounter, 1);
      hits.push(trial.observer.Cms.Looks.some(look =>
        look.Detected && look.Sensor === eTrackSource.Esm && look.Source === trial.target.id));
      // Too faint to hold a contact by, the radar is still heard once or more while SIGNAL holds.
      expect(trial.observer.rwr.radarSignal).toBe(true);
      expect(radarHeard(shipView(trial.observer))).toBe(true);
    }
    return hits;
  };
  const visits = sample(control);
  expect(visits[2]).toBe(expected);
  scene.observer.units.avionics.cms.powered = false;
  scene.step();
  expect(scene.observer.rwr.radarSignal).toBe(false);
  expect(scene.observer.sensors.contacts.Records).toHaveLength(0);
  scene.observer.units.avionics.cms.powered = true;
  expect(sample(scene)).toEqual(visits);
});

test('Swift retains current boat equipment when only its ESM receiver model changes', () => {
  const before = createSpaceShip(1, { side: eSide.Red, hullNumber: 72, blueprint: SHIPS.swift,
    receivers: { esm: SensorSuite.Models.esm90 } }, new PlayerHelm());
  const after = createSpaceShip(1, { side: eSide.Red, hullNumber: 72, blueprint: SHIPS.swift }, new PlayerHelm());
  expect(after.blueprint.layout).toBe('boat');
  expect(after.units.crew.habitat.spec).toMatchObject({ modelId: 'lss3', mass_t: 9 });
  expect(after.units.avionics.comms.spec).toMatchObject({ modelId: 'commsTerminal', mass_t: 1 });
  expect(after.units.flight.computer.spec).toMatchObject({ modelId: 'triplexGuidance', mass_t: 5 });
  // A receiver-only reference refit keeps the current boat's LSS/comms terminal and mass allocation.
  // The patrol layout is not a control: it carries a different life-support module.
  const otherSpecs = (ship: typeof before) => allUnits(ship.units).filter(unit => unit.spec.installationId !== eSensorUnitKey.Esm).map(unit => unit.spec);
  expect(otherSpecs(after)).toEqual(otherSpecs(before));
  expect(after.units.avionics.esm.installedMass()).toBe(before.units.avionics.esm.installedMass());
  expect(electricalBudget(after.blueprint)).toEqual(electricalBudget(before.blueprint));
  expect(equipmentTransmissions(after)).toEqual(equipmentTransmissions(before));
  expect(after.units.avionics.esm.copy().spec.set).toBe(SensorSuite.Models.esm80);
});

test('each ESM model has its own direction finder, from coarse to fine, and Burevestnik fits the reference', () => {
  const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 1, blueprint: SHIPS.burevestnik }, new PlayerHelm());
  expect(ship.units.avionics.esm.spec.set).toBe(SensorSuite.ReferenceEsm);
  expect(SensorSuite.DirectionFinder(SensorSuite.ReferenceEsm)).toEqual({ dfAntennas: 8, bearingFloor_deg: 1 });
  // At the threshold the cell is the antenna's 360°/N beam over 1.6·√2: about 20° for eight.
  expect(EsmReceiver.Cell().Bearing_rad / (Math.PI / 180)).toBeCloseTo(45 / (1.6 * Math.SQRT2), 12);
  const ladder = ['esm80', 'esm90', 'esm100'].map(id => SensorSuite.DirectionFinder(SensorSuite.Models[id]));
  for (let i = 1; i < ladder.length; i++) {
    expect(EsmReceiver.Cell(ladder[i]).Bearing_rad).toBeLessThan(EsmReceiver.Cell(ladder[i - 1]).Bearing_rad);
    expect(ladder[i].bearingFloor_deg).toBeLessThan(ladder[i - 1].bearingFloor_deg);
  }
  // Even the finest ESM stays coarser than PCL's calibration floor.
  expect(ladder[ladder.length - 1].bearingFloor_deg).toBeGreaterThan(SensorTuning.passive.bearingAccuracy_deg);
});
