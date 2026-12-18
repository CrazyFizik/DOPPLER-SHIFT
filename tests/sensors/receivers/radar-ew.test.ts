import { expect, test } from 'vitest';
import { emptyEnvironment } from '../../../src/sim/ship/encounter';
import { createRadar, illuminatedObject, stepLockDwell, stepRadar } from '../../../src/sim/sensors/radar';
import { jamToNoise, jammingTowards, trackSnrPerM2 } from '../../../src/sim/sensors/radarEquation';
import { crossSection } from '../../../src/sim/sensors/signature';
import { SENSOR_TUNING } from '../../../src/sim/sensors/tuning';
import { REFERENCE_RADAR } from '../../fixtures/radar';
import { at } from '../../fixtures/sensors';

const own = at(1, 0, 0);
const ghost = { key: 1_000_001, range_km: 20, bearing: 0, radial_kms: .5 };

test('FC can follow the stronger DRFM echo inside its observed gate with SEARCH off', () => {
  const target = at(2, 4000, 0, { heading: 0, drfm: [ghost] });
  const radar = { ...createRadar(0, REFERENCE_RADAR), fireControlOn: true, lockPhase: 10 };
  const plots = stepLockDwell(radar, own, [target], 1, () => .25, target.id,
    { pos: target.pos, uncertainty: 100 });
  expect(plots).toHaveLength(1);
  expect(plots[0].lock).toBe(true);
  expect(plots[0].objectId).toBe(ghost.key);
  expect(plots[0].range).toBeCloseTo(4020, 8);
  expect(plots[0].radial).toBeCloseTo(.5, 8);
});

test('a range-pulled DRFM lock still illuminates its real source, but not a source outside the physical beam', () => {
  const target = at(2, 4000, 0, { drfm: [{ ...ghost, range_km: 1000 }] });
  const aim = { pos: { x: 5000, y: 0 }, uncertainty: 10 };
  expect(illuminatedObject(REFERENCE_RADAR, own, [target], aim)).toBe(target.id);
  expect(illuminatedObject(REFERENCE_RADAR, own, [{ ...target, pos: { x: 0, y: 4000 },
    drfm: [{ ...ghost, range_km: 1000, bearing: -Math.PI / 2 }] }], aim)).toBeNull();
  expect(illuminatedObject(REFERENCE_RADAR, own, [{ ...target, drfm: null }], aim)).toBeNull();
});

test('the LOCK answers from the strongest return in its gate, not the one nearest the estimate', () => {
  const aim = { pos: { x: 4000, y: 0 }, uncertainty: 10 };
  const held = at(2, 4000, 0, { rcs: 100 });
  const brighter = at(3, 4005, 0, { rcs: 1000 });
  expect(illuminatedObject(REFERENCE_RADAR, own, [held, brighter], aim)).toBe(brighter.id);
  // Beyond the range window a return does not answer, however bright.
  expect(illuminatedObject(REFERENCE_RADAR, own, [held, { ...brighter, pos: { x: 4100, y: 0 } }], aim)).toBe(held.id);
});

test('SEARCH rejects apparent DRFM ranges outside its instrument window, including negative delay results', () => {
  const target = at(2, 3000, 0, { drfm: [{ ...ghost, range_km: 2000 }, { ...ghost, key: ghost.key + 1, range_km: -4000 }] });
  const radar = { ...createRadar(0, REFERENCE_RADAR), on: true, range_km: 4000 };
  const plots = stepRadar(radar, own, [target], emptyEnvironment(), 1, 1, () => .25);
  expect(plots.some(plot => plot.objectId === target.id)).toBe(true);
  expect(plots.some(plot => plot.objectId === ghost.key || plot.objectId === ghost.key + 1)).toBe(false);
});

test('FC jammer noise uses its own receiving aperture and noise, independent of the fitted SEARCH receiver', () => {
  const target = at(2, 4000, 0, { jammer: 1e-10 });
  const fc = { ...REFERENCE_RADAR.fireControl, aperture_m2: .7, noiseTemperature_K: 470, losses_dB: 11 };
  const radar = { ...createRadar(0, { ...REFERENCE_RADAR, fireControl: fc }), fireControlOn: true, lockPhase: 10 };
  const plots = stepLockDwell(radar, own, [target], 1, () => .00001, target.id);
  expect(plots).toHaveLength(1);
  const expected = trackSnrPerM2({ ...fc, band_GHz: fc.emission.band_GHz }, 4000)
    * crossSection(target, own.pos) / (1 + jamToNoise(fc, 4000, target.jammer));
  expect(plots[0].snr).toBeCloseTo(expected, 10);
});

test('jammer noise follows receiver-local distance, pointing and thermal noise without a singular coincident position', () => {
  const receiver = REFERENCE_RADAR.fireControl;
  const jammer = at(2, 1000, 0, { jammer: .001 });
  const noise = (from: { x: number; y: number }, bearing = 0) => jammingTowards(receiver, from, [jammer], bearing, .01);
  const main = noise(own.pos);
  expect(noise({ x: 500, y: 0 }) / main).toBeCloseTo(4, 12);
  expect(noise(own.pos, Math.PI / 2) / main).toBeCloseTo(SENSOR_TUNING.jamming.sidelobe, 12);
  expect(jammingTowards({ ...receiver, noiseTemperature_K: receiver.noiseTemperature_K * 2 }, own.pos, [jammer], 0, .01) / main).toBeCloseTo(.5, 12);
  expect(Number.isFinite(noise(jammer.pos))).toBe(true);
  expect(jammingTowards(receiver, own.pos, [{ ...jammer, jammer: 0 }], 0, .01)).toBe(0);
});

test('DRFM cannot keep a FC measurement after expiration or forge a ghost outside the observed angular gate', () => {
  const target = at(2, 4000, 0, { heading: 0 });
  const look = (drfm: typeof target.drfm) => stepLockDwell({ ...createRadar(0, REFERENCE_RADAR), fireControlOn: true, lockPhase: 10 },
    own, [{ ...target, drfm }], 1, () => .25, target.id, { pos: target.pos, uncertainty: 1 });
  expect(look([{ ...ghost, bearing: 1 }]).map(plot => plot.objectId)).toEqual([target.id]);
  expect(look(null).map(plot => plot.objectId)).toEqual([target.id]);
});

test('a stronger repeater outside the Doppler gate cannot displace the measured skin return', () =>
{
    const target = at(2, 4000, 0, { heading: 0, drfm: [{ ...ghost, range_km: 1, radial_kms: 5 }] });
    const radar = { ...createRadar(0, REFERENCE_RADAR), fireControlOn: true, lockPhase: 10 };
    const aim = { pos: target.pos, uncertainty: 10, radial: 0, radialSigma: 0 };
    const plots = stepLockDwell(radar, own, [target], 1, () => 0.01, target.id, aim);
    expect(plots.map(plot => plot.objectId)).toEqual([target.id]);
});

test('equally strong repeater echoes follow the recent range estimate regardless of list order', () =>
{
    const far = { ...ghost, key: 1_000_002, range_km: 30 };
    const target = at(2, 4000, 0, { heading: 0, drfm: [ghost, far] });
    const radar = { ...createRadar(0, REFERENCE_RADAR), fireControlOn: true, lockPhase: 10 };
    const plots = stepLockDwell(radar, own, [target], 1, () => 0.01, target.id, { pos: { x: 4030, y: 0 }, uncertainty: 20 });
    expect(plots.map(plot => plot.objectId)).toEqual([far.key]);
});
