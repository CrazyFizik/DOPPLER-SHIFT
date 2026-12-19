import { expect, test, vi } from 'vitest';
import sensorData from '../../../data/sensors.json';
import { SHIPS } from '../../../src/sim/blueprints';
import { createRng } from '../../../src/sim/rng';
import { eBroadcastRole, eObjectKind, eSensorUnitKey, eTrackSource, eExistenceModel } from '../../../src/sim/sensors/enums';
import { LookLog } from '../../../src/sim/sensors/Look';
import { stepEsm, stepPassiveRadar } from '../../../src/sim/sensors/passive';
import { esmPowerOfEirp } from '../../../src/sim/sensors/radarEquation';
import { SENSOR_UNITS } from '../../../src/sim/sensors/sensorSuite';
import { SightingPicture } from '../../../src/sim/sensors/picture/SightingPicture';
import { fix, frame, point } from '../contacts/sample-looks';
import { SENSOR_TUNING } from '../../../src/sim/sensors/tuning';
import { beaconIllumination, createEncounter, emptyEnvironment, stepEncounter } from '../../../src/sim/ship/encounter';
import { eSide } from '../../../src/sim/ship/enums';
import { createSpaceShip, esmReceiveScale, PlayerHelm, sensorEffectiveness } from '../../../src/sim/ship/spaceShip';
import { EsmReceiver } from '../../../src/sim/sensors/units/EsmReceiver';
import { PclReceiver } from '../../../src/sim/sensors/units/PclReceiver';
import { at, illumination, searching, cmsPicture } from '../../fixtures/sensors';
import type { ICmsPicture } from '../../../src/sim/sensors/picture/ICmsPicture';

const directReceiver = { sensitivity_dBm: -77, maxRange_km: 60_000,
  dfAntennas: 8, bearingFloor_deg: 1, gain_dBi: 0 };
const zeroNoise = () => 0.25;

function fixture(picture: ICmsPicture = new SightingPicture(zeroNoise, eExistenceModel.Sequential)) {
  const own = at(1, 0, 0), source = at(2, 2_000, 0, { radar: { power: 1, channel: 0, ...illumination() } });
  const target = at(3, 1_000, 3_000);
  const other = point(0, 2_000);
  for (const time of [-2, -1, 0]) {
    const log = frame(time);
    fix(log, 2, source, { errRadial: undefined });
    fix(log, 4, other, { errRadial: undefined });
    picture.Integrate(log.Looks, time, own, id => id === 2 ? source : other);
  }
  expect(picture.Records).toHaveLength(2);
  return { own, source, target, picture };
}

test('two charted beacons illuminate a ship for PCL without becoming contacts themselves', () =>
{
  const own = at(1, 0, 0);
  const beacon = (id: number, x: number) => at(id, x, 0, {
    kind: eObjectKind.Beacon, broadcastRole: eBroadcastRole.Nav, rcs: 2.5, aspectDependent: false,
    radar: { ...beaconIllumination(), channel: 1 },
  });
  const ship = at(4, 0, 450);
  const log = new LookLog(60);
  const plots = stepPassiveRadar(own, [beacon(2, -300), beacon(3, 300), ship],
    1, 60, zeroNoise, [], 60, directReceiver, log);
  expect(plots.map(plot => plot.objectId)).toEqual([ship.id, ship.id]);
  expect(log.Looks.map(look => look.Source)).toEqual([ship.id, ship.id]);
});

test('the PCL catalogue owns its direct receiver calibration', () => {
  expect(SENSOR_UNITS.pcl77.directReceiver).toEqual(directReceiver);
  expect(SENSOR_UNITS.esm90.directReceiver).toBeUndefined();
});

test.each(['maxRange_km'] as const)(
  'PCL ignores the ESM %s setting', field => {
    const { own, source, target, picture } = fixture();
    const look = () => stepPassiveRadar(own, [source, target], 1, 60, zeroNoise, picture.Records, 0);
    const baseline = look();
    expect(baseline).toHaveLength(1);
    const before = SENSOR_TUNING.esm[field];
    try {
      Object.assign(SENSOR_TUNING.esm, { [field]: field === 'maxRange_km' ? 1 : 180 });
      expect(look()).toEqual(baseline);
    } finally { Object.assign(SENSOR_TUNING.esm, { [field]: before }); }
  });

test('PCL applies the installed direct receiver range and gain', () => {
  const { own, source, target, picture } = fixture();
  const look = (receiver: typeof directReceiver) => stepPassiveRadar(own, [source, target], 1, 60, zeroNoise, picture.Records, 0, receiver);
  expect(look(directReceiver)).toHaveLength(1);
  expect(look({ ...directReceiver, maxRange_km: 1_999 })).toEqual([]);
  expect(look({ ...directReceiver, gain_dBi: -100 })).toEqual([]);
});

test('shared RF reference encoding cancels its gain and threshold for PCL', () => {
  const { own, source, target, picture } = fixture();
  const look = () => stepPassiveRadar(own, [{ ...source, radar: { ...source.radar!, power: esmPowerOfEirp(1e10, 9.4) } }, target],
    1, 60, zeroNoise, picture.Records, 0);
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
  const { own, source, target, picture } = fixture();
  const pcl = () => stepPassiveRadar(own, [source, target], sensorEffectiveness(observer, eSensorUnitKey.Pcl),
    60, zeroNoise, picture.Records, 0, observer.units.avionics.pcl.spec.set.directReceiver);
  const baseline = pcl();
  expect(baseline).toHaveLength(1);
  observer.units.avionics.esm.powered = false;
  expect(pcl()).toEqual(baseline);
  observer.units.avionics.esm.powered = true;
  observer.units.avionics.esm.SetSwitchedOff(true);
  expect(pcl()).toEqual(baseline);
  for (const set of [SENSOR_UNITS.esm80, SENSOR_UNITS.esm90, SENSOR_UNITS.esm100]) {
    observer.units.avionics.esm = new EsmReceiver({ ...observer.units.avionics.esm.spec, modelId: set.id, set });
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
      ship.sensors.radar.on = false; ship.sensors.radar.fireControlOn = false; ship.transponder.Switch(false);
      ship.units.avionics.irst.powered = false;
    }
    source.sensors.radar.on = true;
    observer.units.avionics.esm.powered = false;
    const old = observer.units.avionics.pcl.spec;
    observer.units.avionics.pcl = new PclReceiver({ ...old, set: { ...old.set, directReceiver: { ...directReceiver, maxRange_km: cap } } });
    stepEncounter(createEncounter(19, [observer], emptyEnvironment()), 1);
    fixture(cmsPicture(observer));
    const encounter = createEncounter(19, [observer, source, target], emptyEnvironment());
    stepEncounter(encounter, 60);
    // A bistatic look reached the picture (its contact may still be tentative).
    return cmsPicture(observer).Tracks.some(contact => contact.Record.sources.includes(eTrackSource.Passive));
  };
  expect(scene(60_000)).toBe(true);
  expect(scene(1_999)).toBe(false);
});

test.each([
  ['sensitivity_dBm', Infinity], ['maxRange_km', 0], ['dfAntennas', 0],
  ['bearingFloor_deg', -1], ['gain_dBi', NaN], ['unexpected', 1],
])('PCL catalogue rejects invalid direct receiver %s', async (field, value) => {
  const invalid = structuredClone(sensorData);
  Object.assign(invalid.pcl77, { directReceiver: { ...directReceiver, [field]: value } });
  vi.resetModules();
  vi.doMock('../../../data/sensors.json', () => ({ default: invalid }));
  try { await expect(import('../../../src/sim/sensors/sensorSuite')).rejects.toThrow('pcl77.directReceiver'); }
  finally { vi.doUnmock('../../../data/sensors.json'); vi.resetModules(); }
});
