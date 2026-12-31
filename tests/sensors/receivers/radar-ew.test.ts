import { expect, test } from 'vitest';
import { emptyEnvironment } from '../../../src/sim/ship/encounter';
import { RadarControls } from '../../../src/sim/sensors/units/RadarControls';
import { FireControlBeam } from '../../../src/sim/sensors/radar/FireControlBeam';
import { FireControlRadar } from '../../../src/sim/sensors/units/FireControlRadar';
import { SearchRadar } from '../../../src/sim/sensors/units/SearchRadar';
import { SearchSweep } from '../../../src/sim/sensors/radar/SearchSweep';
import { RadarEquation } from '../../../src/sim/sensors/radar/RadarEquation';
import { Signature } from '../../../src/sim/sensors/signals/Signature';
import { SensorTuning } from '../../../src/sim/sensors/SensorTuning';
import { REFERENCE_RADAR } from '../../fixtures/radar';
import { at, searching } from '../../fixtures/sensors';
import { Detection } from '../../../src/sim/sensors/signals/Detection';
import { ObservationBuffer } from '../../../src/sim/sensors/ObservationBuffer';

const own = at(1, 0, 0);
const ghost = { key: 1_000_001, range_km: 20, bearing: 0, radial_kms: .5 };

test('FC can follow the stronger DRFM echo inside its observed gate with SEARCH off', () => {
  const target = at(2, 4000, 0, { heading: 0, drfm: [ghost] });
  const radar = { ...RadarControls.Create(0, REFERENCE_RADAR), fireControlOn: true, lockPhase: 10 };
  const plots = FireControlRadar.Dwell(radar, own, [target], 1, () => .25, target.id,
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
  expect(FireControlBeam.IlluminatedObject(REFERENCE_RADAR, own, [target], aim)).toBe(target.id);
  expect(FireControlBeam.IlluminatedObject(REFERENCE_RADAR, own, [{ ...target, pos: { x: 0, y: 4000 },
    drfm: [{ ...ghost, range_km: 1000, bearing: -Math.PI / 2 }] }], aim)).toBeNull();
  expect(FireControlBeam.IlluminatedObject(REFERENCE_RADAR, own, [{ ...target, drfm: null }], aim)).toBeNull();
});

test('the LOCK answers from the strongest return in its gate, not the one nearest the estimate', () => {
  const aim = { pos: { x: 4000, y: 0 }, uncertainty: 10 };
  const held = at(2, 4000, 0, { rcs: 100 });
  const brighter = at(3, 4005, 0, { rcs: 1000 });
  expect(FireControlBeam.IlluminatedObject(REFERENCE_RADAR, own, [held, brighter], aim)).toBe(brighter.id);
  // Beyond the range window a return does not answer, however bright.
  expect(FireControlBeam.IlluminatedObject(REFERENCE_RADAR, own, [held, { ...brighter, pos: { x: 4100, y: 0 } }], aim)).toBe(held.id);
});

test('SEARCH rejects apparent DRFM ranges outside its instrument window, including negative delay results', () => {
  const target = at(2, 3000, 0, { drfm: [{ ...ghost, range_km: 2000 }, { ...ghost, key: ghost.key + 1, range_km: -4000 }] });
  const radar = { ...RadarControls.Create(0, REFERENCE_RADAR), on: true, range_km: 4000 };
  const plots = SearchRadar.Scan(radar, own, [target], emptyEnvironment(), 1, 1, () => .25);
  expect(plots.some(plot => plot.objectId === target.id)).toBe(true);
  expect(plots.some(plot => plot.objectId === ghost.key || plot.objectId === ghost.key + 1)).toBe(false);
});

test('FC jammer noise uses its own receiving aperture and noise, independent of the fitted SEARCH receiver', () => {
  const target = at(2, 4000, 0, { jammer: 1e-10 });
  const fc = { ...REFERENCE_RADAR.fireControl, aperture_m2: .7, noiseTemperature_K: 470, losses_dB: 11 };
  const radar = { ...RadarControls.Create(0, { ...REFERENCE_RADAR, fireControl: fc }), fireControlOn: true, lockPhase: 10 };
  const plots = FireControlRadar.Dwell(radar, own, [target], 1, () => .00001, target.id);
  expect(plots).toHaveLength(1);
  const expected = RadarEquation.TrackSnrPerM2({ ...fc, band_GHz: fc.emission.band_GHz }, 4000)
    * Signature.CrossSection(target, own.pos) / (1 + RadarEquation.JamToNoise(fc, 4000, target.jammer));
  expect(plots[0].snr).toBeCloseTo(expected, 10);
});

test('jammer noise follows receiver-local distance, pointing and thermal noise without a singular coincident position', () => {
  const receiver = REFERENCE_RADAR.fireControl;
  const jammer = at(2, 1000, 0, { jammer: .001 });
  const noise = (from: { x: number; y: number }, bearing = 0) => RadarEquation.JammingTowards(receiver, from, [jammer], bearing, .01);
  const main = noise(own.pos);
  expect(noise({ x: 500, y: 0 }) / main).toBeCloseTo(4, 12);
  expect(noise(own.pos, Math.PI / 2) / main).toBeCloseTo(SensorTuning.jamming.sidelobe, 12);
  expect(RadarEquation.JammingTowards({ ...receiver, noiseTemperature_K: receiver.noiseTemperature_K * 2 }, own.pos, [jammer], 0, .01) / main).toBeCloseTo(.5, 12);
  expect(Number.isFinite(noise(jammer.pos))).toBe(true);
  expect(RadarEquation.JammingTowards(receiver, own.pos, [{ ...jammer, jammer: 0 }], 0, .01)).toBe(0);
});

test('DRFM cannot keep a FC measurement after expiration or forge a ghost outside the observed angular gate', () => {
  const target = at(2, 4000, 0, { heading: 0 });
  const look = (drfm: typeof target.drfm) => FireControlRadar.Dwell({ ...RadarControls.Create(0, REFERENCE_RADAR), fireControlOn: true, lockPhase: 10 },
    own, [{ ...target, drfm }], 1, () => .25, target.id, { pos: target.pos, uncertainty: 1 });
  expect(look([{ ...ghost, bearing: 1 }]).map(plot => plot.objectId)).toEqual([target.id]);
  expect(look(null).map(plot => plot.objectId)).toEqual([target.id]);
});

test('a strong object outside any acquisition gate cannot answer a lock on the estimated mark', () =>
{
    const target = at(2, 1000, 0, { rcs: 100 });
    const aim = { pos: target.pos, uncertainty: 1, radial: 0, radialSigma: 0 };
    const illuminates = (pos: typeof target.pos, radial: number) =>
        FireControlBeam.IlluminatedObject(REFERENCE_RADAR, own, [target], { ...aim, pos, radial });
    expect(illuminates(target.pos, 0)).toBe(target.id);
    expect(illuminates({ x: 1000, y: 500 }, 0)).toBeNull();
    expect(illuminates({ x: 2000, y: 0 }, 0)).toBeNull();
    expect(illuminates(target.pos, 20)).toBeNull();
});

test('uncertainty in depth cannot widen the angular gate towards a neighbouring ship', () =>
{
    const aim = { pos: { x: 4000, y: 0 }, uncertainty: Math.hypot(500, 1), along: 500, across: 1 };
    const neighbour = at(2, 4000, 400);
    expect(FireControlBeam.IlluminatedObject(REFERENCE_RADAR, own, [neighbour], aim)).toBeNull();
    expect(FireControlBeam.IlluminatedObject(REFERENCE_RADAR, own, [at(3, 4400, 0)], aim)).toBe(3);
});

test('a stronger repeater outside the Doppler gate cannot displace the measured skin return', () =>
{
    const target = at(2, 4000, 0, { heading: 0, drfm: [{ ...ghost, range_km: 1, radial_kms: 5 }] });
    const radar = { ...RadarControls.Create(0, REFERENCE_RADAR), fireControlOn: true, lockPhase: 10 };
    const aim = { pos: target.pos, uncertainty: 10, radial: 0, radialSigma: 0 };
    const plots = FireControlRadar.Dwell(radar, own, [target], 1, () => 0.01, target.id, aim);
    expect(plots.map(plot => plot.objectId)).toEqual([target.id]);
});

test('equally strong repeater echoes follow the recent range estimate regardless of list order', () =>
{
    const far = { ...ghost, key: 1_000_002, range_km: 30 };
    const target = at(2, 4000, 0, { heading: 0, drfm: [ghost, far] });
    const radar = { ...RadarControls.Create(0, REFERENCE_RADAR), fireControlOn: true, lockPhase: 10 };
    const plots = FireControlRadar.Dwell(radar, own, [target], 1, () => 0.01, target.id, { pos: { x: 4030, y: 0 }, uncertainty: 20 });
    expect(plots.map(plot => plot.objectId)).toEqual([far.key]);
});

test('another set on our carrier lowers the SNR, most of all toward itself, and a change of channel or band removes it', () =>
{
  const band = REFERENCE_RADAR.emission.band_GHz;
  const target = at(2, 6000, 0);
  const emitter = (x: number, y: number, band_GHz = band) => at(3, x, y, { rcs: 0, radar: { ...searching().radar!, band_GHz } });
  const snr = (others: ReturnType<typeof at>[], channel = 0) =>
  {
    const radar = { ...RadarControls.Create(0, REFERENCE_RADAR), on: true, channel };
    const log = new ObservationBuffer(0);
    SearchRadar.Scan(radar, own, [target, ...others], emptyEnvironment(), 1, RadarControls.Frame_s(radar), () => .25, log);
    return log.Looks.find(look => look.Source === 2)!.Snr;
  };
  const clear = snr([]);
  const behind = snr([emitter(500, 0)]), aside = snr([emitter(0, 500)]);
  expect(aside).toBeLessThan(clear);
  expect(behind).toBeLessThan(aside);
  expect((clear / behind - 1) / (clear / aside - 1)).toBeCloseTo(1 / SensorTuning.jamming.sidelobe, 6);
  expect(snr([emitter(500, 0)], 1)).toBeCloseTo(clear, 10);
  expect(snr([emitter(500, 0, band + 5)])).toBeCloseTo(clear, 10);
});

test('the background a set measures is what it collects through its sidelobes', () =>
{
  const radar = { ...RadarControls.Create(0, REFERENCE_RADAR), on: true };
  const emitter = at(3, 500, 0, { radar: { ...searching().radar!, band_GHz: REFERENCE_RADAR.emission.band_GHz } });
  const alone = SearchSweep.Background(radar, own, [at(2, 500, 0)], []);
  expect(alone).toBe(0);
  const loud = SearchSweep.Background(radar, own, [emitter], []);
  expect(loud).toBeCloseTo(SensorTuning.jamming.sidelobe
    * RadarEquation.JamToNoise(REFERENCE_RADAR, 500, RadarEquation.CoChannelDensity(emitter.radar!)), 10);
  expect(SearchSweep.Background({ ...radar, channel: 2 }, own, [emitter], [])).toBe(0);
});

test('the lock counts a dwell from the SNR of even odds, the one at which seekers see', () =>
{
  expect(Detection.Probability(Detection.ReferenceSnr, Detection.Threshold(SensorTuning.radar.pfa))).toBeCloseTo(.5, 12);
  expect(Detection.ReferenceSnr).toBeCloseTo(12.29, 2);
});

test('a fire-control acquisition cone two beams wide shares its dwell energy across both beam positions', () =>
{
  const target = at(2, 4_000, 0, { rcs: 1_000, aspectDependent: false });
  const beam_rad = REFERENCE_RADAR.fireControl.beamWidth_deg * Math.PI / 180;
  // Half-width = beam/2 + 2·across/R. Setting across = beam·R/4 makes total cone width = 2·beam.
  const across = beam_rad * 4_000 / 4;
  const dwell = (uncertainty: number) => FireControlRadar.Dwell(
    { ...RadarControls.Create(0, REFERENCE_RADAR), fireControlOn: true, lockPhase: 10 },
    own, [target], 1, () => 0.25, target.id, { pos: target.pos, uncertainty, along: 0, across: uncertainty })[0];
  const tight = dwell(0);
  const twoBeams = dwell(across);
  expect(tight.snr / twoBeams.snr).toBeCloseTo(2, 6);
});
