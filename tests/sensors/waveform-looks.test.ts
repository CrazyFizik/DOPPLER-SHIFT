import { expect, test } from 'vitest';
import type { Environment } from '../../src/sim/environment';
import { createRng } from '../../src/sim/rng';
import { eObservationChannel, eTrackSource } from '../../src/sim/sensors/enums';
import { LookLog } from '../../src/sim/sensors/Look';
import { createRadar, fireControlEclipsed, fireControlRadial, fireControlVelocityResolution, radarFrame, searchCell, searchVelocityResolution,
  stepLockDwell, stepRadar } from '../../src/sim/sensors/radar';
import { FIRE_CONTROL, fitRadar, RADARS } from '../../src/sim/sensors/radarBlueprints';
import { sightingPicture } from './picture/fixture';
import { Waveform } from '../../src/sim/sensors/Waveform';
import type { Signature } from '../../src/sim/sensors/signature';
import { REFERENCE_RADAR } from '../fixtures/radar';
import { at } from '../fixtures/sensors';

const C = 299_792.458;
const open = (): Environment => ({ fields: [], objects: [], nextId: 2000 });

/** Every look one source gets from `steps` search frames. */
function searchLooks(target: Signature, steps: number, env = open(), mti = false, range_km = REFERENCE_RADAR.maxRange_km, seed = 1)
{
  const radar = { ...createRadar(0, REFERENCE_RADAR), on: true, mti, range_km };
  const log = new LookLog(0);
  const random = createRng(seed);
  for (let k = 0; k < steps; k++) stepRadar(radar, at(1, 0, 0), [target], env, 1, radarFrame(radar), random, log);
  return log.Looks.filter((look) => look.Sensor === eTrackSource.Radar && look.Source === target.id);
}

test('SEARCH: the PRF leaves RANGE unambiguous and the frame is the beam positions times 2R/c', () =>
{
  const mr20 = { ...createRadar(0, fitRadar(RADARS.mr20, FIRE_CONTROL.mk1)), range_km: 20_000 };
  expect(Waveform.SearchPrf_Hz(20_000)).toBeCloseTo(C / 40_000, 9);
  // 360° over MR-20's 2.6° beam: 138 positions, each waiting 2R/c.
  expect(radarFrame(mr20)).toBeCloseTo(360 / RADARS.mr20.beamWidth_deg * 40_000 / C, 9);
  expect(radarFrame(mr20)).toBeCloseTo(18.5, 1);
  const mr30 = { ...createRadar(0, fitRadar(RADARS.mr30, FIRE_CONTROL.mk3)), range_km: 60_000 };
  expect(radarFrame(mr30)).toBeCloseTo(111.4, 1);
  // Halving RANGE halves the frame.
  expect(radarFrame({ ...mr30, range_km: 30_000 })).toBeCloseTo(radarFrame(mr30) / 2, 9);
});

test('SEARCH: a look measures RV inside its pulse, σ = λ / 2τ / √(2·SNR)', () =>
{
  const target = at(2, 25_000, 0, { vel: { x: 0.4, y: 0 } });
  const hits = searchLooks(target, 4_000).filter((look) => look.Detected);
  expect(hits.length).toBeGreaterThan(500);
  const snr = hits[0].Snr;
  const errors = hits.map((look) => look.Radial! - 0.4);
  const sigma = Math.sqrt(errors.reduce((sum, e) => sum + e * e, 0) / errors.length);
  const expected = searchVelocityResolution(REFERENCE_RADAR) / Math.sqrt(2 * snr);
  expect(Math.abs(sigma / expected - 1)).toBeLessThan(0.08);
  expect(searchVelocityResolution(REFERENCE_RADAR)).toBeCloseTo(C / (REFERENCE_RADAR.emission.band_GHz * 1e9) / (2 * REFERENCE_RADAR.emission.pulse_us * 1e-6), 9);
});

test('TWS: a tracked contact\'s velocity error shrinks over frames', () =>
{
  const radar = { ...createRadar(0, REFERENCE_RADAR), on: true, range_km: 20_000 };
  const picture = sightingPicture(7);
  const random = createRng(7);
  const own = at(1, 0, 0);
  const frame = radarFrame(radar);
  const variance: number[] = [];
  for (let k = 0; k < 40; k++)
  {
    const time = k * frame;
    const target = at(2, 15_000 + 0.5 * time, 3_000 - 0.2 * time, { vel: { x: 0.5, y: -0.2 } });
    const log = new LookLog(time);
    log.Configure(eObservationChannel.Search, searchCell(radar));
    stepRadar(radar, own, [target], open(), 1, frame, random, log);
    picture.Integrate(log.Looks, time, own, id => id === target.id ? target : undefined);
    const track = picture.RecordByKey(target.id);
    if (track && (k === 8 || k === 39)) variance.push(track.velocityVariance);
  }
  expect(variance).toHaveLength(2);
  expect(variance[1]).toBeLessThan(variance[0]);
});

test('STT: the velocity gate puts the Doppler RV in the track\'s interval; a stale track picks a wrong one', () =>
{
  const spec = REFERENCE_RADAR;
  const span = Waveform.RadialSpan_kms(spec.fireControl.prfSchedule_kHz[0] * 1e3, spec.fireControl.emission.band_GHz);
  // About ±100 m/s in Ku band: the reason the gate needs a track.
  expect(span).toBeGreaterThan(0.15);
  expect(span).toBeLessThan(0.4);
  const truth = 3.2;
  const aim = { pos: { x: 0, y: 0 }, uncertainty: 10 };
  // A good track: the reading (here 1 m/s off by noise) lands in the truth's interval.
  expect(Math.abs(fireControlRadial(spec, truth + 0.001, truth, { ...aim, radial: truth + 0.02, radialSigma: 0.01 }) - truth)).toBeLessThan(0.002);
  // A stale track sure of a wrong RV: off by a whole span.
  const stale = fireControlRadial(spec, truth, truth, { ...aim, radial: truth + 0.8 * span, radialSigma: 0.01 });
  expect(stale - truth).toBeCloseTo(span, 9);
  // A coarse track: the whole schedule resolves it.
  expect(fireControlRadial(spec, truth, truth, { ...aim, radial: truth + 5, radialSigma: span })).toBe(truth);
  expect(fireControlVelocityResolution(spec)).toBeLessThan(1e-3);
});

test('STT: a LOCK dwell on a tracked target reads the fine Doppler RV; no track, no look', () =>
{
  const radar = { ...createRadar(0, REFERENCE_RADAR), on: true, fireControlOn: true };
  const target = at(2, 8_000, 0, { vel: { x: 1.7, y: 0 } });
  const random = createRng(3);
  const log = new LookLog(0);
  const aim = { pos: { x: 8_000, y: 0 }, uncertainty: 5, radial: 1.69, radialSigma: 0.01 };
  const plots = [];
  for (let k = 0; k < 50; k++) plots.push(...stepLockDwell(radar, at(1, 0, 0), [target], 1, random, 2, aim, 1, log));
  expect(plots.length).toBeGreaterThan(10);
  for (const plot of plots) expect(Math.abs(plot.radial! - 1.7)).toBeLessThan(1e-3);
  const none = new LookLog(0);
  for (let k = 0; k < 50; k++) expect(stepLockDwell(radar, at(1, 0, 0), [target], 1, random, null, undefined, 1, none)).toEqual([]);
  expect(none.Looks).toHaveLength(0);
});

test('eclipsing: an echo returning during the pulse gives no look; FC hops PRFs past a single eclipse', () =>
{
  const halfPulse = C * REFERENCE_RADAR.emission.pulse_us * 1e-6 / 2;
  expect(searchLooks(at(2, 0.6 * halfPulse, 0), 5)).toHaveLength(0);
  expect(searchLooks(at(2, 1.5 * halfPulse, 0), 5)).toHaveLength(5);
  const fc = REFERENCE_RADAR.fireControl;
  const prf = fc.prfSchedule_kHz[0] * 1e3;
  // An eclipse on the tracking PRF alone: the next PRF of the schedule sees it.
  const eclipsedOnFirst = 3 * C / (2 * prf) + 0.3 * C * fc.emission.pulse_us * 1e-6 / 2;
  expect(Waveform.Eclipsed(eclipsedOnFirst, prf, fc.emission.pulse_us * 1e-6 * prf)).toBe(true);
  expect(fireControlEclipsed(REFERENCE_RADAR, eclipsedOnFirst)).toBe(false);
  expect(fireControlEclipsed(REFERENCE_RADAR, 0.3 * C * fc.emission.pulse_us * 1e-6 / 2)).toBe(true);
});

test('MTI blind speeds: in a field a target folding onto the clutter is lost; one between blind speeds is seen', () =>
{
  const range_km = 20_000;
  const prf = Waveform.SearchPrf_Hz(range_km);
  const span = Waveform.RadialSpan_kms(prf, REFERENCE_RADAR.emission.band_GHz);
  const field = { center: { x: 12_000, y: 0 }, radius_km: 1_000, vel: { x: 0.3, y: 0 }, clutterPerFrame: 30 };
  const env: Environment = { ...open(), fields: [field] };
  // Both echoes move well clear of the drift band. Only one folds back onto the field.
  const blind = at(2, 12_000, 0, { vel: { x: 0.3 + 7_000 * span, y: 0 } });
  const between = at(2, 12_000, 0, { vel: { x: 0.3 + 7_000.5 * span, y: 0 } });
  expect(searchLooks(blind, 40, env, true, range_km).filter((look) => look.Detected)).toHaveLength(0);
  expect(searchLooks(between, 40, env, true, range_km).filter((look) => look.Detected).length).toBeGreaterThan(20);
  // Over a spread of speeds the blind share is the notch's share of the span.
  let lost = 0;
  const speeds = 2_000;
  for (let k = 0; k < speeds; k++)
  {
    const radial = 0.3 + 0.5 + k * 0.000_731;
    if (Waveform.BlindSpeedGap(radial, 0.3, prf, REFERENCE_RADAR.emission.band_GHz) < REFERENCE_RADAR.mtiNotchShare * span / 2) lost++;
  }
  expect(Math.abs(lost / speeds - REFERENCE_RADAR.mtiNotchShare)).toBeLessThan(0.03);
});
