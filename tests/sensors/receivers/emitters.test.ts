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
import { Waveform } from '../../../src/sim/sensors/Waveform';

const corvette = SHIPS.burevestnik.radar;
const burevestnik = hullRcs(SHIPS.burevestnik);
/** Where a set sees Burevestnik half the time on one frame of `frame_s`, km. */
const seesAt = (set: typeof corvette | typeof RADARS.mr20, frame_s: number): number => searchRange(set, frame_s, burevestnik, SNR_REF);
/** The search frame at full RANGE: every beam position waits 2R/c. */
const fullFrame = (set: typeof RADARS.mr20): number => Waveform.SearchFrame_s(set.beamWidth_deg, set.maxRange_km);
const sees = seesAt(corvette, fullFrame(corvette));

test('fire-control marks quote 1, 2 and 3 MW peaks; the average is the peak times the duty cycle', () => {
  expect([FIRE_CONTROL.mk1.peakPower_kW, FIRE_CONTROL.mk2.peakPower_kW, FIRE_CONTROL.mk3.peakPower_kW]).toEqual([1_000, 2_000, 3_000]);
  const e = FIRE_CONTROL.mk2.emission;
  expect(FIRE_CONTROL.mk2.averagePower_kW).toBeCloseTo(2_000 * e.prf_kHz * 1e3 * e.pulse_us * 1e-6, 9);
  expect(corvette.averagePower_kW).toBeCloseTo(averagePower_kW(corvette.peakPower_kW, corvette.emission), 9);
});

test('MR-20, MR-25 and MR-30 quote 20, 20 and 30 MW peaks and see Burevestnik at 5.2, 12.2 and 18.5 thousand km at full RANGE', () => {
  const sets = [RADARS.mr20, RADARS.mr25, RADARS.mr30];
  expect(sets.map((set) => set.peakPower_kW)).toEqual([20_000, 20_000, 30_000]);
  // MR-20's wide incoherent filter passes ±10 km/s of Doppler at 6.5 dB of extra noise.
  expect(10 * Math.log10(RADARS.mr20.filterLoss)).toBeCloseTo(6.5, 1);
  // 360°/beam positions, each waiting 2R/c: 55, 83 and 111 s at 60,000 km.
  [55.4, 82.8, 111.4].forEach((frame, k) => expect(fullFrame(sets[k])).toBeCloseTo(frame, 1));
  const full = sets.map((set) => seesAt(set, fullFrame(set)) / 1_000);
  [5.2, 12.2, 18.5].forEach((passport, k) => expect(full[k]).toBeCloseTo(passport, 1));
  for (const set of sets) {
    // A third of the RANGE is a third of the frame and its energy: 3^(1/4) nearer.
    const near = seesAt(set, Waveform.SearchFrame_s(set.beamWidth_deg, set.maxRange_km / 3));
    expect(seesAt(set, fullFrame(set)) / near).toBeCloseTo(3 ** 0.25, 6);
  }
});

test('ESM intercepts MR-25 well beyond its echo range, capped by the instrumented RF horizon', () => {
  const heard = esmReach_km(esmPowerOf(corvette, false));
  const long = seesAt(corvette, fullFrame(corvette));
  expect(heard / long).toBeGreaterThan(4.8);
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
