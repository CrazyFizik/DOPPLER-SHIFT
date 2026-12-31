import { expect, test } from 'vitest';
import type { Environment } from '../../src/sim/environment';
import { createRng } from '../../src/sim/rng';
import { eObservationChannel, eTrackSource } from '../../src/sim/sensors/enums';
import { ObservationBuffer } from '../../src/sim/sensors/ObservationBuffer';
import { RadarControls } from '../../src/sim/sensors/units/RadarControls';
import { RadarEcho, type IRadarPlot } from '../../src/sim/sensors/radar/RadarEcho';
import { SearchSweep } from '../../src/sim/sensors/radar/SearchSweep';
import { FireControlRadar } from '../../src/sim/sensors/units/FireControlRadar';
import { FireControlBeam } from '../../src/sim/sensors/radar/FireControlBeam';
import { SearchRadar } from '../../src/sim/sensors/units/SearchRadar';
import { RadarBlueprints } from '../../src/sim/sensors/catalog/RadarBlueprints';
import { createPicture } from './picture/fixture';
import { Waveform } from '../../src/sim/sensors/Waveform';
import type { ISignature } from '../../src/sim/sensors/signals/Signature';
import { REFERENCE_RADAR } from '../fixtures/radar';
import { at } from '../fixtures/sensors';

const C = 299_792.458;
const open = (): Environment => ({ fields: [], objects: [], nextId: 2000 });

/** Every look one source gets from `steps` search frames. */
function searchLooks(target: ISignature, steps: number, env = open(), mti = false, range_km = REFERENCE_RADAR.maxRange_km, seed = 1, spec = REFERENCE_RADAR)
{
  const radar = { ...RadarControls.Create(0, spec), on: true, mti, range_km };
  const log = new ObservationBuffer(0);
  const random = createRng(seed);
  for (let k = 0; k < steps; k++) SearchRadar.Scan(radar, at(1, 0, 0), [target], env, 1, RadarControls.Frame_s(radar), random, log);
  return log.Looks.filter((look) => look.Sensor === eTrackSource.Radar && look.Source === target.id);
}

test('SEARCH: the PRF leaves RANGE unambiguous and the frame is the beam positions times the pulses in a beam times 2R/c', () =>
{
  const nsr300L = { ...RadarControls.Create(0, RadarBlueprints.Fit(RadarBlueprints.Search.nsr300L, RadarBlueprints.FireControl.fcr150Ku)), range_km: 20_000 };
  expect(Waveform.SearchPrf_Hz(20_000)).toBeCloseTo(C / 40_000, 9);
  // 360° over NSR-300L's 16° beam: 22 positions, each waiting 2R/c six times.
  expect(RadarControls.Frame_s(nsr300L)).toBeCloseTo(6 * 360 / RadarBlueprints.Search.nsr300L.beamWidth_deg * 40_000 / C, 9);
  expect(RadarControls.Frame_s(nsr300L)).toBeCloseTo(17.7, 1);
  const nsr600X = { ...RadarControls.Create(0, RadarBlueprints.Fit(RadarBlueprints.Search.nsr600X, RadarBlueprints.FireControl.fcr300Ku)), range_km: 60_000 };
  // Three coherent pulses in each of NSR-600X's 100 broadened X-band beam positions.
  expect(RadarControls.Frame_s(nsr600X)).toBeCloseTo(3 * 360 / RadarBlueprints.Search.nsr600X.beamWidth_deg * 120_000 / C, 9);
  expect(RadarControls.Frame_s(nsr600X)).toBeCloseTo(120.2, 1);
  // Halving RANGE halves the frame.
  expect(RadarControls.Frame_s({ ...nsr600X, range_km: 30_000 })).toBeCloseTo(RadarControls.Frame_s(nsr600X) / 2, 9);
});

test('SEARCH: a look measures RV over its burst CPI, σ = λ / (2·T_CPI) / √(2·SNR)', () =>
{
  // Seven pulses at 12.5 kHz (PRI 80 µs, pulse 20 µs) span a 500 µs coherent processing interval.
  const nsr400L = RadarBlueprints.Fit(RadarBlueprints.Search.nsr400L, RadarBlueprints.FireControl.fcr200Ku);
  const cpi400 = Waveform.CoherentTime_s(nsr400L.pulsesPerBeam, nsr400L.emission.prf_kHz * 1e3, nsr400L.emission.pulse_us);
  expect(cpi400).toBeCloseTo(500e-6, 12);
  expect(RadarEcho.SearchResolution_kms(nsr400L)).toBeCloseTo(C / 1.3e9 / (2 * cpi400), 9);
  const nsr600X = RadarBlueprints.Fit(RadarBlueprints.Search.nsr600X, RadarBlueprints.FireControl.fcr300Ku);
  const cpi600 = Waveform.CoherentTime_s(nsr600X.pulsesPerBeam, nsr600X.emission.prf_kHz * 1e3, nsr600X.emission.pulse_us);
  expect(cpi600).toBeCloseTo(90e-6, 12);
  expect(RadarEcho.SearchResolution_kms(nsr600X)).toBeCloseTo(C / 9.4e9 / (2 * cpi600), 9);
  const target = at(2, 25_000, 0, { vel: { x: 0.4, y: 0 } });
  const [look] = searchLooks(target, 1);
  expect(look.Radial).toBeCloseTo(0.4, 12);
  expect((look.Plot as IRadarPlot).errRadial).toBeCloseTo(RadarEcho.SearchResolution_kms(REFERENCE_RADAR) / Math.sqrt(2 * look.Snr), 12);
  const refCpi = Waveform.CoherentTime_s(REFERENCE_RADAR.pulsesPerBeam, REFERENCE_RADAR.emission.prf_kHz * 1e3, REFERENCE_RADAR.emission.pulse_us);
  expect(RadarEcho.SearchResolution_kms(REFERENCE_RADAR)).toBeCloseTo(C / (REFERENCE_RADAR.emission.band_GHz * 1e9) / (2 * refCpi), 9);
});

test('TWS: a tracked contact\'s velocity error shrinks over frames', () =>
{
  const radar = { ...RadarControls.Create(0, REFERENCE_RADAR), on: true, range_km: 20_000 };
  const picture = createPicture(7);
  const random = createRng(7);
  const own = at(1, 0, 0);
  const frame = RadarControls.Frame_s(radar);
  const variance: number[] = [];
  for (let k = 0; k < 20; k++)
  {
    const time = k * frame;
    const target = at(2, 15_000 + 0.5 * time, 3_000 - 0.2 * time, { vel: { x: 0.5, y: -0.2 } });
    const log = new ObservationBuffer(time);
    log.Configure(eObservationChannel.Search, SearchSweep.Cell(radar));
    SearchRadar.Scan(radar, own, [target], open(), 1, frame, random, log);
    picture.Integrate(log.Looks, time, own, id => id === target.id ? target : undefined);
    const track = picture.RecordByKey(target.id);
    if (track && (k === 3 || k === 15)) variance.push(track.velocityVariance);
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
  expect(Math.abs(RadarEcho.LockRadial_kms(spec, truth + 0.001, truth, { ...aim, radial: truth + 0.02, radialSigma: 0.01 }) - truth)).toBeLessThan(0.002);
  // A stale track sure of a wrong RV: off by a whole span.
  const stale = RadarEcho.LockRadial_kms(spec, truth, truth, { ...aim, radial: truth + 0.8 * span, radialSigma: 0.01 });
  expect(stale - truth).toBeCloseTo(span, 9);
  // A coarse track: the whole schedule resolves it.
  expect(RadarEcho.LockRadial_kms(spec, truth, truth, { ...aim, radial: truth + 5, radialSigma: span })).toBe(truth);
  expect(RadarEcho.LockResolution_kms(spec)).toBeLessThan(1e-3);
});

test('a stale lock selects the same Doppler interval for the apparent centre and the raw echo', () =>
{
    const spec = REFERENCE_RADAR;
    const radar = { ...RadarControls.Create(0, spec), on: true, fireControlOn: true };
    const target = at(2, 6_000, 0, { vel: { x: 1.7, y: 0 } });
    const span = Waveform.RadialSpan_kms(spec.fireControl.prfSchedule_kHz[0] * 1e3, spec.fireControl.emission.band_GHz);
    const aim = { pos: target.pos, uncertainty: 5, radial: target.vel.x + span, radialSigma: 0.01 };
    const log = new ObservationBuffer(0);
    const random = createRng(3);
    for (let k = 0; k < 50; k++) FireControlRadar.Dwell(radar, at(1, 0, 0), [target], 1, random, target.id, aim, 1, log);
    const hits = log.Looks.filter(l => l.Detected);
    expect(hits.length).toBeGreaterThan(0);
    for (const hit of hits)
    {
        expect(hit.Centre?.Radial).toBeCloseTo(aim.radial, 10);
        expect(hit.Radial).toBeCloseTo(aim.radial, 3);
    }
});

test('STT: a LOCK dwell on a tracked target reads the fine Doppler RV; no track, no look', () =>
{
  const radar = { ...RadarControls.Create(0, REFERENCE_RADAR), on: true, fireControlOn: true };
  const target = at(2, 8_000, 0, { vel: { x: 1.7, y: 0 } });
  const random = createRng(3);
  const log = new ObservationBuffer(0);
  const aim = { pos: { x: 8_000, y: 0 }, uncertainty: 5, radial: 1.69, radialSigma: 0.01 };
  const plots = [];
  for (let k = 0; k < 50; k++) plots.push(...FireControlRadar.Dwell(radar, at(1, 0, 0), [target], 1, random, 2, aim, 1, log));
  expect(plots.length).toBeGreaterThan(10);
  for (const plot of plots) expect(Math.abs(plot.radial! - 1.7)).toBeLessThan(1e-3);
  const none = new ObservationBuffer(0);
  for (let k = 0; k < 50; k++) expect(FireControlRadar.Dwell(radar, at(1, 0, 0), [target], 1, random, null, undefined, 1, none)).toEqual([]);
  expect(none.Looks).toHaveLength(0);
});

test('eclipsing: a search set is blind inside its own pulse and nowhere else; FC hops PRFs past a single eclipse', () =>
{
  const halfPulse = C * REFERENCE_RADAR.emission.pulse_us * 1e-6 / 2;
  const fitted = { ...REFERENCE_RADAR, minRange_km: Waveform.PulseLength_km(REFERENCE_RADAR.emission.pulse_us) };
  const looks = (range: number) => searchLooks(at(2, range, 0), 5, open(), false, 20_000, 1, fitted);
  expect(looks(0.6 * halfPulse)).toHaveLength(0);
  expect(looks(1.5 * halfPulse)).toHaveLength(5);
  // The pulses it blanks later in the train cost every range alike: no range drops out.
  const interval = C / (2 * REFERENCE_RADAR.emission.prf_kHz * 1e3);
  for (let k = 1; k <= 8; k++) expect(looks(2_000 + k * interval / 8)).toHaveLength(5);
  const fc = REFERENCE_RADAR.fireControl;
  const prf = fc.prfSchedule_kHz[0] * 1e3;
  // An eclipse on the tracking PRF alone: the next PRF of the schedule sees it.
  const eclipsedOnFirst = 3 * C / (2 * prf) + 0.3 * C * fc.emission.pulse_us * 1e-6 / 2;
  expect(Waveform.Eclipsed(eclipsedOnFirst, prf, fc.emission.pulse_us * 1e-6 * prf)).toBe(true);
  expect(RadarEcho.Eclipsed(REFERENCE_RADAR, eclipsedOnFirst)).toBe(false);
  expect(RadarEcho.Eclipsed(REFERENCE_RADAR, 0.3 * C * fc.emission.pulse_us * 1e-6 / 2)).toBe(true);
});

test('FCR-300Ku illuminates through an eclipse but reports a miss at the due dwell', () =>
{
    const spec = RadarBlueprints.Fit(RadarBlueprints.Search.nsr600X, RadarBlueprints.FireControl.fcr300Ku);
    const fc = spec.fireControl;
    const own = at(1, 0, 0);
    for (const km of [1_498, 1_500, 1_501])
    {
        const radar = { ...RadarControls.Create(0, spec), fireControlOn: true };
        const target = at(2, km, 0, { rcs: 1e10, vel: { x: -1, y: 0 } });
        const aim = { pos: target.pos, uncertainty: 0, radial: -1, radialSigma: 0 };
        const log = new ObservationBuffer(0);
        const visit = (dt: number) => FireControlRadar.Visit(radar, own, [target], dt, () => 0.25, 2, aim, 1, log);
        expect(FireControlBeam.IlluminatedObject(spec, own, [target], aim)).toBe(2);
        expect(visit(fc.lockInterval_s - fc.dwell_s)).toBeUndefined();
        expect(log.Looks).toHaveLength(0);
        const plot = visit(fc.dwell_s);
        expect(log.Looks).toHaveLength(1);
        expect(log.Looks[0].Detected).toBe(km !== 1_500);
        if (km === 1_500) expect(plot).toBeNull();
        else
        {
            expect(plot!.radial).toBeCloseTo(-1, 9);
            expect(plot!.errAlong).toBeCloseTo(fc.accuracy_km, 6);
            expect(plot!.errCross / km).toBeCloseTo(fc.bearingAccuracy_deg * Math.PI / 180, 7);
        }
    }
});

test('directed tracking requires the new bearing in the predicted beam even across multiple old cells', () =>
{
    const spec = RadarBlueprints.Fit(RadarBlueprints.Search.nsr400L, RadarBlueprints.FireControl.fcr200Ku);
    const own = at(1, 0, 0);
    const previous = at(2, 1_000, 0, { vel: { x: 0, y: 3 } });
    const next = at(2, 1_000, 3 * spec.fireControl.lockInterval_s, { vel: previous.vel });
    expect(FireControlBeam.IlluminatedObject(spec, own, [next], { pos: previous.pos, uncertainty: 0 })).toBeNull();
    expect(FireControlBeam.IlluminatedObject(spec, own, [next], { pos: next.pos, uncertainty: 0 })).toBe(2);
});

test('MTI blind speeds: in a field a target folding onto the clutter at the pulse PRF is lost; one between blind speeds is seen', () =>
{
  const range_km = 20_000;
  const prf = REFERENCE_RADAR.emission.prf_kHz * 1e3;
  const span = Waveform.RadialSpan_kms(prf, REFERENCE_RADAR.emission.band_GHz);
  const field = { center: { x: 12_000, y: 0 }, radius_km: 1_000, vel: { x: 0.3, y: 0 }, clutterPerFrame: 30 };
  const env: Environment = { ...open(), fields: [field] };
  // Both echoes move well clear of the drift band. Only one folds back onto the field at a pulse-PRF blind speed.
  const blind = at(2, 12_000, 0, { vel: { x: 0.3 + 2 * span, y: 0 } });
  const between = at(2, 12_000, 0, { vel: { x: 0.3 + 2.5 * span, y: 0 } });
  expect(searchLooks(blind, 40, env, true, range_km).filter((look) => look.Detected)).toHaveLength(0);
  expect(searchLooks(between, 40, env, true, range_km).filter((look) => look.Detected).length).toBeGreaterThan(20);
  // On a long 60,000 km scan, a steady ship moving between pulse-PRF blind speeds is not notched by a c/(2R) comb.
  const nsr400L = RadarBlueprints.Fit(RadarBlueprints.Search.nsr400L, RadarBlueprints.FireControl.fcr200Ku);
  const cruiser = at(3, 12_000, 0, { rcs: 1_000, vel: { x: 0.8, y: 0 } });
  expect(searchLooks(cruiser, 20, env, true, 60_000, 1, nsr400L).filter((look) => look.Detected).length).toBeGreaterThan(15);
  // Over a spread of speeds the blind share matches the periodic MTI notch's share of the PRF span.
  const halfWidth = RadarEcho.MtiHalfWidth(REFERENCE_RADAR);
  const expectedBlind = Waveform.MtiBlindFraction(halfWidth, prf, REFERENCE_RADAR.emission.band_GHz);
  let lost = 0;
  const speeds = 2_000;
  for (let k = 0; k < speeds; k++)
  {
    const radial = 0.3 + 0.5 + k * 0.007_31;
    if (Waveform.BlindSpeedGap(radial, 0.3, prf, REFERENCE_RADAR.emission.band_GHz) < halfWidth) lost++;
  }
  expect(Math.abs(lost / speeds - expectedBlind)).toBeLessThan(0.03);
});
