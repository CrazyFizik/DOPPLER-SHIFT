import { expect, test } from 'vitest';
import { createRng } from '../../../src/sim/rng';
import { stepEsm } from '../../../src/sim/sensors/passive';
import { averagePower_kW, esmPowerOf, esmReach_km, jammerDensity, jamToNoise, searchRange } from '../../../src/sim/sensors/radarEquation';
import { FIRE_CONTROL, RADARS } from '../../../src/sim/sensors/radarBlueprints';
import { EW_SUITES } from '../../../src/sim/sensors/ewBlueprints';
import { hullRcs } from '../../../src/sim/sensors/classifier';
import { SNR_REF } from '../../../src/sim/sensors/signature';
import { SENSOR_TUNING } from '../../../src/sim/sensors/tuning';
import { SHIPS } from '../../../src/sim/blueprints';
import { eEmitterKind } from '../../../src/sim/sensors/enums';
import { at } from '../../fixtures/sensors';

const corvette = SHIPS.burevestnik.radar;
const burevestnik = hullRcs(SHIPS.burevestnik);
/** Where a set sees Burevestnik half the time on one frame of `frame_s`, km. */
const seesAt = (set: typeof corvette | typeof RADARS.mr20, frame_s: number): number => searchRange(set, frame_s, burevestnik, SNR_REF);
const sees = seesAt(corvette, corvette.frameAtMax_s);

test('fire-control marks quote 1, 2 and 3 MW peaks; the average is the peak times the duty cycle', () => {
  expect([FIRE_CONTROL.mk1.peakPower_kW, FIRE_CONTROL.mk2.peakPower_kW, FIRE_CONTROL.mk3.peakPower_kW]).toEqual([1_000, 2_000, 3_000]);
  const e = FIRE_CONTROL.mk2.emission;
  expect(FIRE_CONTROL.mk2.averagePower_kW).toBeCloseTo(2_000 * e.prf_kHz * 1e3 * e.pulse_us * 1e-6, 9);
  expect(corvette.averagePower_kW).toBeCloseTo(averagePower_kW(corvette.peakPower_kW, corvette.emission), 9);
});

test('MR-20, MR-25 and MR-30 quote 20, 25 and 30 MW peaks and see Burevestnik at 6.5, 10 and 13.4 thousand km on the short frame', () => {
  const sets = [RADARS.mr20, RADARS.mr25, RADARS.mr30];
  expect(sets.map((set) => set.peakPower_kW)).toEqual([20_000, 25_000, 30_000]);
  const short = sets.map((set) => seesAt(set, set.minUpdate_s) / 1_000);
  [6.5, 10, 13.4].forEach((passport, k) => expect(short[k]).toBeCloseTo(passport, 1));
  for (const set of sets) {
    // The long frame (60 s at full RANGE) integrates twice the energy: 2^(1/4) farther.
    expect([set.minUpdate_s, set.frameAtMax_s]).toEqual([30, 60]);
    expect(seesAt(set, set.frameAtMax_s) / seesAt(set, set.minUpdate_s)).toBeCloseTo(2 ** 0.25, 6);
  }
});

test('ESM intercepts MR-25 well beyond its echo range, capped by the instrumented RF horizon', () => {
  const heard = esmReach_km(esmPowerOf(corvette, false));
  const long = seesAt(corvette, corvette.frameAtMax_s);
  expect(heard / long).toBeGreaterThan(4.9);
  expect(heard).toBe(SENSOR_TUNING.esm.maxRange_km);
  for (const set of [RADARS.mr20, RADARS.mr25, RADARS.mr30]) expect(esmReach_km(esmPowerOf(set, false))).toBeLessThanOrEqual(SENSOR_TUNING.esm.maxRange_km);
  // A fire-control main lobe would carry far beyond the receiver's instrumented range.
  expect(esmReach_km(esmPowerOf(FIRE_CONTROL.mk2, true))).toBe(SENSOR_TUNING.esm.maxRange_km);
});

test('the corvette jammer screens Burevestnik from MR-25 down to a few per cent of its detection range', () => {
  const density = jammerDensity(EW_SUITES.corvette.jammer);
  // J/N falls as 1/R²: it is 1 at R_j, and the burn-through range is R_det² / R_j.
  const jammerRange = Math.sqrt(jamToNoise(corvette, 1, density));
  const burnThrough = sees ** 2 / jammerRange;
  expect(burnThrough / sees).toBeGreaterThan(0.025);
  expect(burnThrough / sees).toBeLessThan(0.05);
  expect(jammerDensity(EW_SUITES.boat.jammer)).toBe(0);
});

test('an active seeker is heard through its main lobe only by the ship it homes on', () => {
  const params = { carrier_GHz: 35, prf_kHz: 20, pulse_us: 0.5 };
  const seeker = at(9, 1_000, 0, { transmissions: [{ kind: eEmitterKind.Seeker, power: 1e-6, params, boresight: { receiverId: 1, power: 1 } }] });
  expect(stepEsm(at(1, 0, 0), [seeker], 1, createRng(1))).toHaveLength(1);
  expect(stepEsm(at(2, 0, 0), [seeker], 1, createRng(1))).toHaveLength(0);
});
