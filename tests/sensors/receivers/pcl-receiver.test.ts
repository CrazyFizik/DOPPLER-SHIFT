import { expect, test, vi } from 'vitest';
import sensorData from '../../../data/sensors.json';
import { SHIPS } from '../../../src/sim/blueprints';
import { createRng } from '../../../src/sim/rng';
import { eRangeSensor, eSensorUnitKey, eTrackSource } from '../../../src/sim/sensors/enums';
import { stepEsm, stepPassiveRadar } from '../../../src/sim/sensors/passive';
import { esmPowerOfEirp } from '../../../src/sim/sensors/radarEquation';
import { SENSOR_UNITS } from '../../../src/sim/sensors/sensorSuite';
import { createTracker, updateTracker } from '../../../src/sim/sensors/tracker';
import { SENSOR_TUNING } from '../../../src/sim/sensors/tuning';
import { createEncounter, emptyEnvironment, stepEncounter } from '../../../src/sim/ship/encounter';
import { eSide, eUnitStatus } from '../../../src/sim/ship/enums';
import { createSpaceShip, esmReceiveScale, PlayerHelm, sensorEffectiveness } from '../../../src/sim/ship/spaceShip';
import { SensorUnit } from '../../../src/sim/ship/units';
import { at, illumination, searching } from '../../fixtures/sensors';

const directReceiver = { sensitivity_dBm: -77, maxRange_km: 60_000,
  bearingSigma_deg: 2, bearingFloor_deg: 0.2, gain_dBi: 0 };
const zeroNoise = () => 0.25;

function fixture() {
  const own = at(1, 0, 0), source = at(2, 2_000, 0, { radar: { power: 1, channel: 0, ...illumination() } });
  const target = at(3, 1_000, 3_000);
  const tracker = createTracker();
  for (const [id, pos] of [[2, source.pos], [4, { x: 0, y: 2_000 }]] as const) {
    updateTracker(tracker, [{ kind: eRangeSensor.Radar, objectId: id, pos, bearing: Math.atan2(pos.y, pos.x),
      range: 2_000, radial: 0, errAlong: 1, errCross: 1, snr: 1_000, amplitude: 1_010,
      perRcs: 1_000, accuracy_km: 1, refinement: 1 }], [], 0, own.pos);
  }
  for (const track of tracker.tracks) track.bias = undefined;
  return { own, source, target, tracker };
}

test('the PCL catalogue owns its direct receiver calibration', () => {
  expect(SENSOR_UNITS.pcl77.directReceiver).toEqual(directReceiver);
  expect(SENSOR_UNITS.esm90.directReceiver).toBeUndefined();
});

test.each(['maxRange_km', 'bearingSigma_deg', 'bearingFloor_deg'] as const)(
  'PCL ignores the ESM %s setting', field => {
    const { own, source, target, tracker } = fixture();
    const look = () => stepPassiveRadar(own, [source, target], 1, 60, zeroNoise, tracker.tracks, 0);
    const baseline = look();
    expect(baseline).toHaveLength(1);
    const before = SENSOR_TUNING.esm[field];
    try {
      Object.assign(SENSOR_TUNING.esm, { [field]: field === 'maxRange_km' ? 1 : 180 });
      expect(look()).toEqual(baseline);
    } finally { Object.assign(SENSOR_TUNING.esm, { [field]: before }); }
  });

test('PCL applies the installed direct receiver range and gain', () => {
  const { own, source, target, tracker } = fixture();
  const look = (receiver: typeof directReceiver) => stepPassiveRadar(own, [source, target], 1, 60, zeroNoise, tracker.tracks, 0, receiver);
  expect(look(directReceiver)).toHaveLength(1);
  expect(look({ ...directReceiver, maxRange_km: 1_999 })).toEqual([]);
  expect(look({ ...directReceiver, gain_dBi: -100 })).toEqual([]);
});

test('shared RF reference encoding cancels its gain and threshold for PCL', () => {
  const { own, source, target, tracker } = fixture();
  const look = () => stepPassiveRadar(own, [{ ...source, radar: { ...source.radar!, power: esmPowerOfEirp(1e10, 9.4) } }, target],
    1, 60, zeroNoise, tracker.tracks, 0);
  const baseline = look();
  expect(baseline).toHaveLength(1);
  const before = { ...SENSOR_TUNING.esm };
  try {
    Object.assign(SENSOR_TUNING.esm, { receiverGain_dBi: 20, referenceSensitivity_dBm: -110, rangeRef_km: 45_000 });
    expect(look()).toEqual(baseline);
  } finally { Object.assign(SENSOR_TUNING.esm, before); }
});

test('installed PCL works with ESM off or destroyed, while its own shutdown leaves ESM available', () => {
  const observer = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
  const { own, source, target, tracker } = fixture();
  const pcl = () => stepPassiveRadar(own, [source, target], sensorEffectiveness(observer, eSensorUnitKey.Pcl),
    60, zeroNoise, tracker.tracks, 0, observer.units.avionics.pcl.spec.set.directReceiver);
  const baseline = pcl();
  expect(baseline).toHaveLength(1);
  observer.units.avionics.esm.powered = false;
  expect(pcl()).toEqual(baseline);
  observer.units.avionics.esm.powered = true;
  observer.units.avionics.esm.condition = { status: eUnitStatus.Offline, health: -1 };
  expect(pcl()).toEqual(baseline);
  for (const set of [SENSOR_UNITS.esm80, SENSOR_UNITS.esm90, SENSOR_UNITS.esm110]) {
    observer.units.avionics.esm = new SensorUnit({ ...observer.units.avionics.esm.spec, modelId: set.id, set });
    expect(pcl()).toEqual(baseline);
  }
  observer.units.avionics.pcl.powered = false;
  expect(pcl()).toEqual([]);
  expect(stepEsm(own, [at(2, 2_000, 0, searching())], esmReceiveScale(observer), createRng(1))).not.toHaveLength(0);
});

test('the encounter passes its installed PCL direct receiver to the sensor', () => {
  const scene = (cap: number) => {
    const observer = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
    const source = createSpaceShip(2, { side: eSide.Red, hullNumber: 21, blueprint: SHIPS.burevestnik }, new PlayerHelm());
    const target = createSpaceShip(3, { side: eSide.Red, hullNumber: 22 }, new PlayerHelm());
    source.helm.s.pos = { x: 2_000, y: 0 }; target.helm.s.pos = { x: 1_000, y: 3_000 };
    for (const ship of [observer, source, target]) {
      ship.sensors.radar.on = false; ship.sensors.radar.fireControlOn = false; ship.transponder.on = false;
      ship.units.avionics.irst.powered = false;
    }
    source.sensors.radar.on = true;
    observer.units.avionics.esm.powered = false;
    const old = observer.units.avionics.pcl.spec;
    observer.units.avionics.pcl = new SensorUnit({ ...old, set: { ...old.set, directReceiver: { ...directReceiver, maxRange_km: cap } } });
    const { tracker } = fixture();
    observer.sensors.tracker = tracker;
    const encounter = createEncounter(19, [observer, source, target], emptyEnvironment());
    stepEncounter(encounter, 60);
    return observer.sensors.tracker.tracks.some(track => track.sources.includes(eTrackSource.Passive));
  };
  expect(scene(60_000)).toBe(true);
  expect(scene(1_999)).toBe(false);
});

test.each([
  ['sensitivity_dBm', Infinity], ['maxRange_km', 0], ['bearingSigma_deg', -1],
  ['bearingFloor_deg', -1], ['gain_dBi', NaN], ['unexpected', 1],
])('PCL catalogue rejects invalid direct receiver %s', async (field, value) => {
  const invalid = structuredClone(sensorData);
  Object.assign(invalid.pcl77, { directReceiver: { ...directReceiver, [field]: value } });
  vi.resetModules();
  vi.doMock('../../../data/sensors.json', () => ({ default: invalid }));
  try { await expect(import('../../../src/sim/sensors/sensorSuite')).rejects.toThrow('pcl77.directReceiver'); }
  finally { vi.doUnmock('../../../data/sensors.json'); vi.resetModules(); }
});
