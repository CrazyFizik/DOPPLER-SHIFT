import { expect, test } from 'vitest';
import { createRng } from '../../../src/sim/rng';
import { EsmReceiver } from '../../../src/sim/sensors/units/EsmReceiver';
import { RadarEquation } from '../../../src/sim/sensors/radar/RadarEquation';
import { RadarBlueprints } from '../../../src/sim/sensors/catalog/RadarBlueprints';
import { EwBlueprints } from '../../../src/sim/sensors/catalog/EwBlueprints';
import { Signature } from '../../../src/sim/sensors/signals/Signature';
import { Detection } from '../../../src/sim/sensors/signals/Detection';
import { SensorTuning } from '../../../src/sim/sensors/SensorTuning';
import { TORPEDOES } from '../../../src/sim/weapons/catalog/TorpedoCatalogue';
import { activeReach_km, semiActiveReach_km } from '../../../src/sim/weapons/physics/seekerSignals';
import { SHIPS } from '../../../src/sim/blueprints';
import { eEmitterKind } from '../../../src/sim/sensors/enums';
import { at } from '../../fixtures/sensors';
import { Waveform } from '../../../src/sim/sensors/Waveform';

const corvette = SHIPS.burevestnik.radar;
const burevestnik = Signature.HullRcs(SHIPS.burevestnik);
/** Where a set sees Burevestnik half the time on one frame of `frame_s`, km. */
const seesAt = (set: typeof corvette | typeof RadarBlueprints.Search.nsr300L, frame_s: number): number => RadarEquation.SearchRange(set, frame_s, burevestnik, Detection.ReferenceSnr);
/** The search frame at full RANGE: every beam position waits 2R/c. */
const fullFrame = (set: typeof RadarBlueprints.Search.nsr300L): number => Waveform.SearchFrame_s(set.beamWidth_deg, set.pulsesPerBeam, set.maxRange_km);
const sees = seesAt(corvette, fullFrame(corvette));

test('fire-control marks quote 150, 200 and 300 kW peaks; the average is the peak times the duty cycle', () => {
  expect([RadarBlueprints.FireControl.fcr150Ku.peakPower_kW, RadarBlueprints.FireControl.fcr200Ku.peakPower_kW, RadarBlueprints.FireControl.fcr300Ku.peakPower_kW]).toEqual([150, 200, 300]);
  const e = RadarBlueprints.FireControl.fcr200Ku.emission;
  expect(RadarBlueprints.FireControl.fcr200Ku.averagePower_kW).toBeCloseTo(200 * e.prf_kHz * 1e3 * e.pulse_us * 1e-6, 9);
  expect(corvette.averagePower_kW).toBeCloseTo(RadarEquation.AveragePower_kW(corvette.peakPower_kW, corvette.emission), 9);
});

test('NSR-300L, NSR-400L and NSR-600X quote 300, 400 and 600 kW peaks and see Burevestnik at 5.9, 11.0 and 16.8 thousand km at full RANGE', () => {
  const sets = [RadarBlueprints.Search.nsr300L, RadarBlueprints.Search.nsr400L, RadarBlueprints.Search.nsr600X];
  expect(sets.map((set) => set.peakPower_kW)).toEqual([300, 400, 600]);
  // NSR-300L's wide incoherent filter passes ±10 km/s of Doppler at 6.5 dB of extra noise.
  expect(10 * Math.log10(RadarBlueprints.Search.nsr300L.filterLoss)).toBeCloseTo(6.5, 1);
  // 360°/beam positions, each pulse of a beam waiting 2R/c: 53, 80 and 120 s at 60,000 km.
  [53.2, 80.1, 120.2].forEach((frame, k) => expect(fullFrame(sets[k])).toBeCloseTo(frame, 1));
  const full = sets.map((set) => seesAt(set, fullFrame(set)) / 1_000);
  [5.9, 11.0, 16.8].forEach((passport, k) => expect(full[k]).toBeCloseTo(passport, 1));
  for (const set of sets) {
    // A third of the RANGE is a third of the frame and its energy: 3^(1/4) nearer.
    const near = seesAt(set, Waveform.SearchFrame_s(set.beamWidth_deg, set.pulsesPerBeam, set.maxRange_km / 3));
    expect(seesAt(set, fullFrame(set)) / near).toBeCloseTo(3 ** 0.25, 6);
  }
});

test('fire control carries a semi-active round across the whole search radius of its ship, against every hull', () => {
  const { seeker: { semiActive, active } } = TORPEDOES.dual;
  const { nose, beam } = SensorTuning.rcs;
  for (const { radar } of Object.values(SHIPS).filter((bp) => bp.radar.fireControl.lockInterval_s > 0)) {
    const mark = radar.fireControl;
    for (const target of Object.values(SHIPS)) for (const aspect of [nose / beam, 1]) {
      const sigma = Signature.HullRcs(target) * aspect;
      const found = Math.min(RadarEquation.SearchRange(radar, fullFrame(radar), sigma, Detection.ReferenceSnr), mark.range_km);
      const locked = (RadarEquation.TrackSnrPerM2({ ...mark, band_GHz: mark.emission.band_GHz }, 1) * sigma / Detection.ReferenceSnr) ** 0.25;
      expect(locked, `${mark.id} on ${target.id}`).toBeGreaterThan(1.5 * found);
      // A DAMAGED set at half its output still lights the target for a seeker at its handover.
      expect(semiActiveReach_km(semiActive!, mark, 0.5, sigma, found), `${mark.id} on ${target.id}`).toBeGreaterThan(activeReach_km(active!, sigma));
    }
  }
});

test('ESM intercepts a long-wave search far beyond its echo range: a boat four times as far, a corvette to the limit of the instrument', () => {
  // One antenna gain catches the more power the longer the wave: λ²/4π of aperture.
  const heard = SensorTuning.esm.rangeRef_km * Math.sqrt(RadarEquation.SearchEsmPower(corvette));
  const long = seesAt(corvette, fullFrame(corvette));
  expect(heard).toBeGreaterThan(2 * SensorTuning.esm.maxRange_km);
  // The bridge's RADAR HEARD ring stops at the instrument's limit.
  expect(RadarEquation.EsmReach_km(RadarEquation.SearchEsmPower(corvette))).toBe(SensorTuning.esm.maxRange_km);
  // The least sensitive fitted receiver, ESM-80: the pinger is heard long before it sees.
  const boat = heard * Math.sqrt(RadarEquation.EsmReceiverGain(-80));
  expect(boat / long).toBeGreaterThan(4);
  expect(boat).toBeLessThan(SensorTuning.esm.maxRange_km);
  for (const set of [RadarBlueprints.Search.nsr300L, RadarBlueprints.Search.nsr400L, RadarBlueprints.Search.nsr600X]) expect(RadarEquation.EsmReach_km(RadarEquation.SearchEsmPower(set))).toBeLessThanOrEqual(SensorTuning.esm.maxRange_km);
  // A fire-control main lobe would carry far beyond the receiver's instrumented range.
  expect(RadarEquation.EsmReach_km(RadarEquation.EsmPowerOf(RadarBlueprints.FireControl.fcr200Ku, true))).toBe(SensorTuning.esm.maxRange_km);
});

test('a search radar is heard by the beam that spreads its energy over the frame, whatever array forms it', () => {
  for (const set of [RadarBlueprints.Search.nsr300L, RadarBlueprints.Search.nsr400L, RadarBlueprints.Search.nsr600X]) {
    // 360°/θ beams share the frame's solid angle, so the gain averaged over the frame is 4π/Ω: no
    // listener gets more energy than the transmitter radiates into the searched band.
    const gain = RadarEquation.SearchEsmPower(set) / RadarEquation.EsmPowerOfEirp(set.peakPower_kW * 1_000, set.emission.band_GHz);
    expect(gain * set.beamWidth_deg / 360).toBeCloseTo(4 * Math.PI / RadarEquation.SearchSolidAngle(set), 9);
    expect(RadarEquation.SearchEsmPower({ ...set, aperture_m2: 4 * set.aperture_m2 } as typeof set)).toBe(RadarEquation.SearchEsmPower(set));
    expect(RadarEquation.SearchEsmPower(set, 0.5)).toBeCloseTo(RadarEquation.SearchEsmPower(set) / 2, 9);
  }
});

test('an IFF challenge gives away no more than the search that prompts it; a public reply still carries far', () => {
  const { interrogatorPower_kW, interrogatorGain_dBi, transponderPower_kW, transponderGain_dBi, transponderCodeGain_dB, interrogator, transponder } = SensorTuning.iff;
  const reach = (power_kW: number, gain_dBi: number, band: number) => RadarEquation.EsmReach_km(RadarEquation.EsmPowerOfEirp(power_kW * 1_000 * 10 ** (gain_dBi / 10), band));
  const challenge = reach(interrogatorPower_kW, interrogatorGain_dBi, interrogator.blue.band_GHz);
  expect(challenge).toBeLessThan(RadarEquation.EsmReach_km(RadarEquation.SearchEsmPower(corvette)) / 3);
  // A receiver that knows the reply's pattern adds its pulses up.
  expect(reach(transponderPower_kW, transponderGain_dBi, transponder.band_GHz)).toBeLessThan(10_000);
  expect(reach(transponderPower_kW, transponderGain_dBi + transponderCodeGain_dB, transponder.band_GHz)).toBe(SensorTuning.esm.maxRange_km);
});

test('the corvette jammer screens Burevestnik from NSR-400L down to a few per cent of its detection range', () => {
  const density = RadarEquation.JammerDensity(EwBlueprints.corvette.jammer);
  // J/N falls as 1/R²: it is 1 at R_j, and the burn-through range is R_det² / R_j.
  const jammerRange = Math.sqrt(RadarEquation.JamToNoise(corvette, 1, density));
  const burnThrough = sees ** 2 / jammerRange;
  expect(burnThrough / sees).toBeGreaterThan(0.025);
  expect(burnThrough / sees).toBeLessThan(0.05);
  expect(RadarEquation.JammerDensity(EwBlueprints.none.jammer)).toBe(0);
});

test('outside its main lobe an antenna is no louder than an isotropic one, whatever its size', () => {
  const { peakPower_kW, aperture_m2, emission } = TORPEDOES.dual.seeker.active!;
  const side = RadarEquation.EsmPowerOf({ peakPower_kW, aperture_m2, emission }, false);
  expect(side).toBeCloseTo(RadarEquation.EsmPowerOfEirp(peakPower_kW * 1_000, emission.band_GHz), 12);
  expect(RadarEquation.EsmPowerOf({ peakPower_kW, aperture_m2: 10 * aperture_m2, emission }, false)).toBe(side);
  expect(RadarEquation.EsmPowerOf({ peakPower_kW, aperture_m2, emission }, true)).toBeGreaterThan(1_000 * side);
});

test('an active seeker is heard through its main lobe only by the ship it homes on', () => {
  const params = { carrier_GHz: 35, prf_kHz: 20, pulse_us: 0.5 };
  const seeker = at(9, 1_000, 0, { transmissions: [{ kind: eEmitterKind.Seeker, power: 1e-6, params, boresight: { receiverId: 1, power: 1 } }] });
  expect(EsmReceiver.Receive(at(1, 0, 0), [seeker], 1, createRng(1))).toHaveLength(1);
  expect(EsmReceiver.Receive(at(2, 0, 0), [seeker], 1, createRng(1))).toHaveLength(0);
});
