import { expect, test, vi } from 'vitest';
import type { SpaceObject } from '../../../src/sim/environment';
import sensorData from '../../../data/sensors.json';
import { SHIPS } from '../../../src/sim/blueprints';
import { createRng } from '../../../src/sim/rng';
import { eBroadcastRole, eCategory, eEmitterKind, eTrackMode, eObjectKind, eSensorUnitKey, eTrackSource } from '../../../src/sim/sensors/enums';
import { ObservationBuffer } from '../../../src/sim/sensors/ObservationBuffer';
import { EsmReceiver } from '../../../src/sim/sensors/units/EsmReceiver';
import { PclReceiver } from '../../../src/sim/sensors/units/PclReceiver';
import { RadarControls } from '../../../src/sim/sensors/units/RadarControls';
import { PclIntegration } from '../../../src/sim/sensors/units/PclIntegration';
import { RadarEquation } from '../../../src/sim/sensors/radar/RadarEquation';
import { SensorSuite } from '../../../src/sim/sensors/catalog/SensorSuite';
import { ContactPicture } from '../../../src/sim/sensors/contact/ContactPicture';
import { fix, frame, point } from '../contacts/sample-looks';
import { SensorTuning } from '../../../src/sim/sensors/SensorTuning';
import { beaconIllumination, createEncounter, emptyEnvironment, stepEncounter } from '../../../src/sim/ship/encounter';
import { eSide } from '../../../src/sim/ship/enums';
import { createSpaceShip, esmReceiveScale, PlayerHelm, sensorEffectiveness } from '../../../src/sim/ship/spaceShip';
import { at, illumination, searching, cmsPicture } from '../../fixtures/sensors';
import type { ICmsPicture } from '../../../src/sim/sensors/picture/ICmsPicture';

const directReceiver = { sensitivity_dBm: -77, maxRange_km: 60_000,
  dfAntennas: 8, bearingFloor_deg: 1, gain_dBi: 0 };
const zeroNoise = () => 0.25;

function fixture(picture: ICmsPicture = new ContactPicture(zeroNoise, 32)) {
  const own = at(1, 0, 0), source = at(2, 2_000, 0, { radar: { power: 1, channel: 0, ...illumination() } });
  const target = at(3, 1_000, 2_000);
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
  const log = new ObservationBuffer(60);
  const plots = PclReceiver.Receive(own, [beacon(2, -300), beacon(3, 300), ship],
    1, 60, zeroNoise, [], 60, directReceiver, log);
  expect(plots.map(plot => plot.objectId)).toEqual([ship.id, ship.id]);
  expect(log.Looks.map(look => look.Source)).toEqual([ship.id, ship.id]);
});

test('a charted beacon is no use to a receiver that cannot hear its direct pulse', () =>
{
  // The echo is timed against the direct pulse. Knowing where the beacon stands does not replace it.
  const beacon = at(2, 0, 0, { kind: eObjectKind.Beacon, broadcastRole: eBroadcastRole.Nav, rcs: 2.5, aspectDependent: false,
    radar: { ...beaconIllumination(), channel: 1 } });
  const lit = at(3, -200, 0, { rcs: 20_000, aspectDependent: false });
  const plots = (distance: number, receiver = directReceiver) =>
    PclReceiver.Receive(at(1, distance, 0), [beacon, lit], 1, 60, zeroNoise, [], 60, receiver);
  expect(plots(1_500)).toHaveLength(1);
  expect(plots(1_500, { ...directReceiver, maxRange_km: 1_400 })).toEqual([]);
  // The same echo is strong enough at 6,000 km for a receiver that does hear the pulse.
  expect(plots(6_000, { ...directReceiver, sensitivity_dBm: -120 })).toHaveLength(1);
  expect(plots(6_000)).toEqual([]);
});

test('a running illuminator supplies only the part of its first window actually heard', () =>
{
    const station = new PclIntegration();
    const beacon = at(2, 2_000, 0, { ...searching(), broadcastRole: eBroadcastRole.Nav });
    const target = at(3, 1_000, 2_000, { rcs: 1e6 });
    const sample = (window: PclIntegration, time: number, dt: number) =>
        PclReceiver.Receive(at(1, 0, 0), [beacon, target], 1, dt, zeroNoise, [], time, directReceiver, undefined, [], window);
    const period = RadarEquation.PassiveLook_s(beacon.radar!);
    const due = period * (1 - zeroNoise());
    for (const [time, dt] of [[7, 7], [18, 11], [26, 8]]) expect(sample(station, time, dt)).toEqual([]);
    const copy = station.Copy();
    const [first] = sample(station, due, due - 26);
    expect(sample(copy, due, due - 26)).toEqual([first]);
    const [full] = sample(station, due + period, period);
    expect(first.snr / full.snr).toBeCloseTo(due / period, 12);
    expect(first.errAlong).toBeGreaterThan(full.errAlong);
    expect(sample(copy, due + period / 2, period / 2)).toEqual([]);
});

test('the same fractional cadence conserves energy on one-second and navigation ticks', () =>
{
    const source = at(2, 2_000, 0, { ...searching(), broadcastRole: eBroadcastRole.Nav });
    const target = at(3, 1_000, 2_000, { rcs: 1e6 });
    const period = 61.25;
    source.radar!.frame_s = period;
    const collect = (ticks: number) =>
    {
        const integration = new PclIntegration();
        const results: number[] = [];
        const own = at(1, 0, 0);
        for (let i = 1; i <= 4 * period * ticks; ++i)
            for (const plot of PclReceiver.Receive(own, [source, target], 1, 1 / ticks, zeroNoise, [], 5 + i / ticks,
                directReceiver, undefined, [], integration)) results.push(plot.snr);
        return results;
    };
    const seconds = collect(1);
    const navigation = collect(60);
    expect(seconds).toHaveLength(4);
    expect(navigation).toHaveLength(4);
    for (const snr of [...seconds, ...navigation]) expect(snr / seconds[0]).toBeCloseTo(1, 10);
});

test('new illumination integrates a full cycle and lost direct reception discards unfinished energy', () =>
{
    const beacon = at(2, 2_000, 0, { ...searching(), broadcastRole: eBroadcastRole.Nav });
    const target = at(3, 1_000, 2_000, { rcs: 1e6 });
    const period = 80;
    beacon.radar!.frame_s = period;
    const station = new PclIntegration();
    const screen: SpaceObject = { id: 9, kind: eObjectKind.Asteroid, pos: { x: 1_000, y: 0 }, vel: { x: 0, y: 0 }, ir: 0, rcs: 0, radius_km: 10 };
    let time = 10;
    const run = (seconds: number, on = true, blocked = false, efficiency = 1) =>
    {
        time += seconds;
        const log = new ObservationBuffer(time);
        PclReceiver.Receive(at(1, 0, 0), on ? [beacon, target] : [target], efficiency, seconds, zeroNoise, [], time,
            directReceiver, log, blocked ? [screen] : [], station);
        return log.Looks;
    };
    expect(run(period - 1)).toEqual([]);
    expect(run(1, false)).toEqual([]);
    expect(run(period - 1)).toEqual([]);
    expect(run(1, true, true)).toEqual([]);
    expect(run(period - 1)).toEqual([]);
    expect(run(1, true, false, 0)).toEqual([]);
    expect(run(period - 1)).toEqual([]);
    const [look] = run(1);
    expect(look.Detected).toBe(true);
    expect(look.Cell.Revisit_s).toBe(period);
    expect(run(1)).toEqual([]);
});

test.each([500, 1_500])('an occultation at x=%i removes just the blocked contribution to the echo', x =>
{
    const station = new PclIntegration();
    const beacon = at(2, 2_000, 0, { ...searching(), broadcastRole: eBroadcastRole.Nav });
    const target = at(3, 1_000, 2_000, { rcs: 1e6 });
    const screen: SpaceObject = { id: 9, kind: eObjectKind.Asteroid, pos: { x, y: 1_000 }, vel: { x: 0, y: 0 }, ir: 0, rcs: 0, radius_km: 10 };
    const period = RadarEquation.PassiveLook_s(beacon.radar!);
    const sample = (end: number, blocked: boolean) => PclReceiver.Receive(at(1, 0, 0), [beacon, target], 1, period / 2,
        zeroNoise, [], end * period / 2, directReceiver, undefined, blocked ? [screen] : [], station);
    expect(sample(2, true)).toEqual([]);
    const [half] = sample(3, false);
    expect(sample(4, false)).toEqual([]);
    const [all] = sample(5, false);
    expect(half.snr).toBeCloseTo(all.snr / 2, 8);
    expect(sample(6, false)).toEqual([]);
    expect(sample(7, true)).toEqual([]);
});

test('a unique, independently reported position enables passive ranging without our own radar', () =>
{
    const { own, source, target, picture } = fixture();
    const told = { ...picture.Records[0], sources: [], sourceSeen: {}, navigationAt: 0 };
    const age = SensorTuning.passive.referenceAge_s;
    const take = (time: number, tracks = [told]) => PclReceiver.Receive(own, [source, target], 1, 60, zeroNoise, tracks, time);
    expect(take(age)).toHaveLength(1);
    const different = { ...told, key: target.id };
    expect(take(1, [different])).toEqual(take(1));
    expect(take(1, [told, different])).toHaveLength(0);
    expect(take(age + 1)).toHaveLength(0);
    expect(take(-1)).toHaveLength(0);
    expect(take(1, [told, { ...told }])).toHaveLength(0);
    expect(take(1, [{ ...told, nContacts: 2 }])).toHaveLength(0);
    expect(take(1, [{ ...told, sourceSeen: { [eTrackSource.Passive]: 1 } }])).toHaveLength(0);
});

test('a separate active search bearing vetoes an otherwise unique transmitter fix', () =>
{
    const { own, source, target, picture } = fixture();
    const told = { ...picture.Records[0], sources: [], sourceSeen: {}, navigationAt: 0 };
    const transmitting = { ...told, emitterSeen: { [eEmitterKind.Radar]: 1 } };
    const bearing = { ...transmitting, key: target.id, pos: null, mode: eTrackMode.Bearing, bearing: 0, gateError: Math.PI / 180 };
    const take = (...records: typeof picture.Records[number][]) =>
        PclReceiver.Receive(own, [source, target], 1, 60, zeroNoise, records, 1);
    expect(take(told, bearing)).toHaveLength(0);
    expect(take(transmitting)).toHaveLength(1);
    expect(take(told, { ...bearing, bearing: Math.PI })).toHaveLength(1);
    expect(take(told, { ...bearing, emitterSeen: {} })).toHaveLength(1);
    expect(take({ ...told, mode: eTrackMode.Datum })).toHaveLength(0);
    for (const category of [eCategory.Rock, eCategory.Debris])
    {
        expect(take({ ...told, category, categorySure: true })).toHaveLength(0);
        expect(take({ ...told, category, categorySure: false })).toHaveLength(1);
    }
});

test('the PCL catalogue owns its direct receiver calibration', () => {
  expect(SensorSuite.Models.pcl77.directReceiver).toEqual(directReceiver);
  expect(SensorSuite.Models.esm90.directReceiver).toBeUndefined();
});

test.each(['maxRange_km'] as const)(
  'PCL ignores the ESM %s setting', field => {
    const { own, source, target, picture } = fixture();
    const look = () => PclReceiver.Receive(own, [source, target], 1, 60, zeroNoise, picture.Records, 0);
    const baseline = look();
    expect(baseline).toHaveLength(1);
    const before = SensorTuning.esm[field];
    try {
      Object.assign(SensorTuning.esm, { [field]: field === 'maxRange_km' ? 1 : 180 });
      expect(look()).toEqual(baseline);
    } finally { Object.assign(SensorTuning.esm, { [field]: before }); }
  });

test('PCL applies the installed direct receiver range and gain', () => {
  const { own, source, target, picture } = fixture();
  const look = (receiver: typeof directReceiver) => PclReceiver.Receive(own, [source, target], 1, 60, zeroNoise, picture.Records, 0, receiver);
  expect(look(directReceiver)).toHaveLength(1);
  expect(look({ ...directReceiver, maxRange_km: 1_999 })).toEqual([]);
  expect(look({ ...directReceiver, gain_dBi: -100 })).toEqual([]);
});

test('shared RF reference encoding cancels its gain and threshold for PCL', () => {
  const { own, source, target, picture } = fixture();
  const look = () => PclReceiver.Receive(own, [{ ...source, radar: { ...source.radar!, power: RadarEquation.EsmPowerOfEirp(1e10, 9.4) } }, target],
    1, 60, zeroNoise, picture.Records, 0);
  const baseline = look();
  expect(baseline).toHaveLength(1);
  const before = { ...SensorTuning.esm };
  try {
    Object.assign(SensorTuning.esm, { receiverGain_dBi: 20, referenceSensitivity_dBm: -110, rangeRef_km: 45_000 });
    expect(look()).toEqual(baseline);
  } finally { Object.assign(SensorTuning.esm, before); }
});

test('installed PCL works with ESM off or destroyed, while its own shutdown leaves ESM available', () => {
  const observer = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
  const { own, source, target, picture } = fixture();
  const pcl = (ship = observer) => PclReceiver.Receive(own, [source, target], sensorEffectiveness(ship, eSensorUnitKey.Pcl),
    60, zeroNoise, picture.Records, 0, ship.units.avionics.pcl.spec.set.directReceiver);
  const baseline = pcl();
  expect(baseline).toHaveLength(1);
  observer.units.avionics.esm.powered = false;
  expect(pcl()).toEqual(baseline);
  observer.units.avionics.esm.powered = true;
  observer.units.avionics.esm.SetSwitchedOff(true);
  expect(pcl()).toEqual(baseline);
  for (const set of [SensorSuite.Models.esm80, SensorSuite.Models.esm90, SensorSuite.Models.esm100]) {
    const refit = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11, receivers: { esm: set } }, new PlayerHelm());
    expect(pcl(refit)).toEqual(baseline);
  }
  observer.units.avionics.esm.SetSwitchedOff(false);
  observer.units.avionics.pcl.powered = false;
  expect(pcl()).toEqual([]);
  expect(EsmReceiver.Receive(own, [at(2, 2_000, 0, searching())], esmReceiveScale(observer), createRng(1))).not.toHaveLength(0);
});

test('the encounter passes its installed PCL direct receiver to the sensor', () => {
  const scene = (cap: number) => {
    const pcl = { ...SensorSuite.Models.pcl77, directReceiver: { ...directReceiver, maxRange_km: cap } };
    const observer = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11, receivers: { pcl } }, new PlayerHelm());
    const source = createSpaceShip(2, { side: eSide.Red, hullNumber: 21, blueprint: SHIPS.burevestnik }, new PlayerHelm());
    const target = createSpaceShip(3, { side: eSide.Red, hullNumber: 22 }, new PlayerHelm());
    source.helm.s.pos = { x: 2_000, y: 0 }; target.helm.s.pos = { x: 1_000, y: 2_000 };
    for (const ship of [observer, source, target]) {
      ship.sensors.radar.on = false; ship.sensors.radar.fireControlOn = false; ship.transponder.Switch(false);
      ship.units.avionics.irst.powered = false;
    }
    source.sensors.radar.on = true;
    observer.units.avionics.esm.powered = false;
    stepEncounter(createEncounter(19, [observer], emptyEnvironment()), 1);
    fixture(cmsPicture(observer));
    const encounter = createEncounter(19, [observer, source, target], emptyEnvironment());
    stepEncounter(encounter, RadarEquation.PassiveLook_s({ frame_s: RadarControls.Frame_s(source.sensors.radar) }));
    // A single bistatic look reached the CMS and populated a preliminary range fix (still in TEN before 3-of-3).
    const { Tracks, Preliminary } = cmsPicture(observer);
    return observer.Cms.Looks.some(look => look.Detected && look.Sensor === eTrackSource.Passive)
      && [...Tracks, ...Preliminary].some(contact => contact.Range !== null);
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
  try { await expect(import('../../../src/sim/sensors/catalog/SensorSuite')).rejects.toThrow('pcl77.directReceiver'); }
  finally { vi.doUnmock('../../../data/sensors.json'); vi.resetModules(); }
});
