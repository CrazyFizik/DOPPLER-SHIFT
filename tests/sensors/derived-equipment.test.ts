import { describe, expect, it } from 'vitest';
import radarData from '../../data/radars.json';
import fireControlData from '../../data/fireControl.json';
import { RadarControls } from '../../src/sim/sensors/units/RadarControls';
import { FireControlBeam } from '../../src/sim/sensors/radar/FireControlBeam';
import { FireControlRadar } from '../../src/sim/sensors/units/FireControlRadar';
import { RadarBlueprints } from '../../src/sim/sensors/catalog/RadarBlueprints';
import { RadarEquation } from '../../src/sim/sensors/radar/RadarEquation';
import { Waveform } from '../../src/sim/sensors/Waveform';
import { DirectionFinder } from '../../src/sim/sensors/signals/DirectionFinder';
import { Irst } from '../../src/sim/sensors/units/Irst';
import { PclReceiver } from '../../src/sim/sensors/units/PclReceiver';
import { SensorSuite } from '../../src/sim/sensors/catalog/SensorSuite';
import { SHIPS } from '../../src/sim/blueprints';
import { SensorTuning } from '../../src/sim/sensors/SensorTuning';
import { at } from '../fixtures/sensors';

const DEG = Math.PI / 180;

// Equipment data hold primary values only; derived values are computed on load.
describe('derived radar parameters', () => {
  it('names each fitted search and fire-control set by peak radiated kW and carrier band', () => {
    const bands = [['L', 1, 2], ['X', 8, 12], ['Ku', 12, 18]] as const;
    for (const [role, sets] of [['NSR', RadarBlueprints.Search], ['FCR', RadarBlueprints.FireControl]] as const) {
      for (const set of Object.values(sets)) {
        if (set.id === 'none') continue;
        const frequency = set.emission.band_GHz;
        const band = bands.find(([, low, high]) => frequency >= low && frequency < high)?.[0];
        expect(band, set.name).toBeDefined();
        const suffix = `${set.peakPower_kW}${band}`;
        expect(set.name).toBe(`${role}-${suffix}`);
        expect(set.id).toBe(role.toLowerCase() + suffix);
      }
    }
  });

  it('derives the beam of a uniformly illuminated aperture, 0.886 λ/D', () => {
    // X band, 9.4 GHz: λ = 31.9 mm across a 0.93 m wide array.
    expect(RadarEquation.BeamWidth_deg(0.93, 9.4)).toBeCloseTo(0.886 * (299_792_458 / 9.4e9) / 0.93 * 180 / Math.PI, 12);
    expect(RadarEquation.BeamWidth_deg(0.93, 9.4)).toBeCloseTo(1.741, 3);
    // A wider array or a higher band narrows the beam.
    expect(RadarEquation.BeamWidth_deg(2, 9.4)).toBeLessThan(RadarEquation.BeamWidth_deg(0.93, 9.4));
    expect(RadarEquation.BeamWidth_deg(0.93, 5.6)).toBeGreaterThan(RadarEquation.BeamWidth_deg(0.93, 9.4));
  });

  it('keeps no stored beam width in the search radar catalogue', () => {
    for (const [id, set] of Object.entries(radarData)) {
      expect(set, id).not.toHaveProperty('beamWidth_deg');
      const loaded = RadarBlueprints.Search[id as keyof typeof RadarBlueprints.Search];
      expect(loaded.beamWidth_deg, id).toBeCloseTo(RadarEquation.BeamWidth_deg(loaded.arrayWidth_m, loaded.emission.band_GHz), 12);
    }
  });
});

describe('fire control is its own radar', () => {
  it('derives each fitted mark\'s pencil beam and blind zone; the data store neither', () => {
    for (const [id, set] of Object.entries(fireControlData)) {
      expect(set, id).not.toHaveProperty('beamWidth_deg');
      expect(set, id).not.toHaveProperty('minRange_km');
      const loaded = RadarBlueprints.FireControl[id as keyof typeof RadarBlueprints.FireControl];
      // The blind zone is the pulse's own length while it goes out, cτ/2.
      expect(loaded.minRange_km, id).toBeCloseTo(299_792.458 * loaded.emission.pulse_us * 1e-6 / 2, 9);
      if (loaded.lockInterval_s === 0) {
        expect(loaded.beamWidth_deg, id).toBe(0);
        continue;
      }
      expect(loaded.beamWidth_deg, id).toBeCloseTo(RadarEquation.BeamWidth_deg(loaded.arrayWidth_m, loaded.emission.band_GHz), 12);
      // The pulse can resolve the stated cell: τ·B ≥ 1.
      expect(loaded.emission.pulse_us * 1e-6 * Waveform.Bandwidth_Hz(loaded.rangeResolution_km), id).toBeGreaterThanOrEqual(0.99);
    }
    // FCR-200Ku: a 2.26 m dish at 15.5 GHz.
    expect(RadarBlueprints.FireControl.fcr200Ku.beamWidth_deg).toBeCloseTo(0.435, 2);
  });

  it('is finer than the search set it is fitted beside: beam, cell and both accuracy floors', () => {
    for (const [search, mark] of [[RadarBlueprints.Search.nsr300L, RadarBlueprints.FireControl.fcr150Ku], [RadarBlueprints.Search.nsr400L, RadarBlueprints.FireControl.fcr200Ku], [RadarBlueprints.Search.nsr600X, RadarBlueprints.FireControl.fcr300Ku]] as const) {
      expect(mark.beamWidth_deg).toBeLessThan(search.beamWidth_deg);
      expect(mark.rangeResolution_km).toBeLessThan(search.rangeResolution_km);
      expect(mark.accuracy_km).toBeLessThan(search.accuracy_km);
      expect(mark.bearingAccuracy_deg).toBeLessThan(search.bearingAccuracy_deg);
    }
  });

  it('measures a LOCK plot with its own cell, not the search set\'s', () => {
    const spec = RadarBlueprints.Fit(RadarBlueprints.Search.nsr400L, RadarBlueprints.FireControl.fcr200Ku);
    const fireControl = spec.fireControl;
    const cell = FireControlBeam.Cell(RadarControls.Create(0, spec));
    expect(cell.Range_km).toBe(fireControl.rangeResolution_km);
    expect(cell.Bearing_rad).toBeCloseTo(fireControl.beamWidth_deg * DEG, 12);
    const own = at(1, 0, 0);
    const target = at(2, 4_000, 0);
    const [plot] = FireControlRadar.Dwell({ ...RadarControls.Create(0, spec), fireControlOn: true, lockPhase: 10 }, own, [target], 1,
      () => 0.5, target.id, { pos: target.pos, uncertainty: 1 });
    expect(plot.lock).toBe(true);
    const snr = plot.snr;
    expect(plot.errCross / plot.range).toBeCloseTo(Math.hypot(fireControl.bearingAccuracy_deg * DEG, fireControl.beamWidth_deg * DEG / (1.6 * Math.sqrt(2 * snr))), 12);
    expect(plot.errAlong).toBeCloseTo(Math.hypot(fireControl.accuracy_km, fireControl.rangeResolution_km / Math.sqrt(2 * snr)), 12);
  });
});

describe('search blind zone and PCL beam', () => {
  it('blanks each search set for its own pulse, cτ/2', () => {
    for (const [id, set] of Object.entries(radarData)) {
      expect(set, id).not.toHaveProperty('minRange_km');
      const loaded = RadarBlueprints.Search[id as keyof typeof RadarBlueprints.Search];
      expect(loaded.minRange_km, id).toBeCloseTo(Waveform.PulseLength_km(loaded.emission.pulse_us), 12);
    }
    // NSR-600X's 10 µs pulse covers 1.5 km while it goes out.
    expect(RadarBlueprints.Search.nsr600X.minRange_km).toBeCloseTo(1.5, 1);
  });

  it('derives consistent coherent CPI, MTI and summary specs for every fitted radar', () => {
    const s300 = RadarBlueprints.DescribeSearch(RadarBlueprints.Search.nsr300L);
    const s400 = RadarBlueprints.DescribeSearch(RadarBlueprints.Search.nsr400L);
    const s600 = RadarBlueprints.DescribeSearch(RadarBlueprints.Search.nsr600X);
    expect(s300.DopplerResolution_kms).toBe(Infinity);
    expect(s300.MtiHalfWidth_kms).toBe(0);
    // Coherent sets require ≥2 pulses, strictly monotonic beam/range/Doppler progression, and <50% blind share.
    expect(RadarBlueprints.Search.nsr400L.pulsesPerBeam).toBeGreaterThanOrEqual(2);
    expect(RadarBlueprints.Search.nsr600X.pulsesPerBeam).toBeGreaterThanOrEqual(2);
    expect(s600.BeamWidth_deg).toBeLessThan(s400.BeamWidth_deg);
    expect(s400.BeamWidth_deg).toBeLessThan(s300.BeamWidth_deg);
    expect(s600.DopplerResolution_kms).toBeLessThan(s400.DopplerResolution_kms);
    expect(s400.MtiBlindFraction).toBeGreaterThan(0);
    expect(s400.MtiBlindFraction).toBeLessThan(0.5);
    expect(s600.MtiBlindFraction).toBeGreaterThan(0);
    expect(s600.MtiBlindFraction).toBeLessThan(0.5);
    for (const fc of Object.values(RadarBlueprints.FireControl)) {
      if (fc.lockInterval_s === 0) continue;
      const summary = RadarBlueprints.DescribeFireControl(fc);
      expect(summary.TimeBandwidth).toBeGreaterThanOrEqual(0.99);
      expect(summary.LockResolution_kms).toBeLessThan(summary.PulseDopplerResolution_kms);
    }
  });

  it('radiates its average power in the pulses of its own emission, with the eclipsed share inside its losses', () => {
    for (const [id, set] of Object.entries(RadarBlueprints.Search)) {
      const { prf_kHz, pulse_us } = set.emission;
      const duty = prf_kHz * 1e3 * pulse_us * 1e-6;
      expect(set.averagePower_kW, id).toBeCloseTo(set.peakPower_kW * duty, 9);
      // An echo from any range keeps the pulses that come back while the set listens.
      const kept = 10 ** (-Waveform.EclipseLoss_dB(duty) / 10);
      expect(kept, id).toBeCloseTo(1 - duty, 9);
      expect(Waveform.EclipseLoss_dB(duty), id).toBeLessThan(set.losses_dB);
    }
  });

  it('gives the PCL receiver a beam at each illuminator\'s carrier, 0.886 λ/D', () => {
    const width = SensorTuning.passive.arrayWidth_m;
    for (const band of [1.3, 5.6, 9.4]) {
      expect(PclReceiver.Beam_rad(band)).toBeCloseTo(RadarEquation.BeamWidth_deg(width, band) * DEG, 12);
      expect(PclReceiver.Cell(band).Bearing_rad).toBe(PclReceiver.Beam_rad(band));
    }
    // A lower band, a wider beam: an L-band illuminator gives the coarsest bearings.
    expect(PclReceiver.Beam_rad(1.3)).toBeGreaterThan(PclReceiver.Beam_rad(9.4));
    expect(SensorTuning.passive).not.toHaveProperty('beamWidth_deg');
  });
});

describe('IRST bearing', () => {
  it('coarsens with range: a blurred spot\'s centroid, σ = hypot(floor, spot/SNR), SNR ∝ 1/R²', () => {
    const ir = SensorTuning.ir;
    const pixel = ir.resolution_deg * DEG;
    // A full reference plume (I = 1) with the default integration, out to its threshold range.
    const threshold_km = ir.rangeRef_km / Math.sqrt(ir.detectionSnr);
    let before = 0;
    for (const share of [0.01, 0.05, 0.1, 0.2, 0.4, 0.6, 0.8, 1]) {
      const snr = (ir.rangeRef_km / (share * threshold_km)) ** 2;
      const sigma = Irst.BearingSigma_rad(snr);
      expect(sigma).toBeGreaterThan(before);
      before = sigma;
    }
    // At the threshold: the 12° spot over SNR 5, with the 0.6° floor.
    expect(before).toBeCloseTo(Math.hypot(ir.subpixelFloor * pixel, ir.blurPixels * pixel / ir.detectionSnr), 12);
    expect(before / DEG).toBeCloseTo(2.47, 2);
    expect(Irst.BearingSigma_rad(Infinity) / DEG).toBeCloseTo(0.6, 12);
  });
});

describe('accuracy order (design recommendation)', () => {
  // Burevestnik's own sets at one common SNR: fire control, search, PCL on a search radar
  // like its own, then ESM. IRST coarsens with range and is past the ESM floor at its threshold.
  const SNR = 20;
  const fc = SHIPS.burevestnik.radar.fireControl;
  const search = SHIPS.burevestnik.radar;
  const esm = SensorSuite.DirectionFinder(SensorSuite.ReferenceEsm);
  const ladder = [
    RadarEquation.BearingSigma_rad(fc.beamWidth_deg * DEG, fc.bearingAccuracy_deg * DEG, SNR),
    RadarEquation.BearingSigma_rad(search.beamWidth_deg * DEG, search.bearingAccuracy_deg * DEG, SNR),
    RadarEquation.BearingSigma_rad(PclReceiver.Beam_rad(search.emission.band_GHz), SensorTuning.passive.bearingAccuracy_deg * DEG, SNR),
    DirectionFinder.Error_rad(esm.dfAntennas, esm.bearingFloor_deg, SNR),
  ];

  it('orders fire control, search, PCL and ESM finest first at one SNR', () => {
    for (let i = 1; i < ladder.length; i++) expect(ladder[i]).toBeGreaterThan(ladder[i - 1]);
  });

  it('puts the IRST past the ESM floor at its own threshold', () => {
    expect(Irst.BearingSigma_rad(SensorTuning.ir.detectionSnr)).toBeGreaterThan(esm.bearingFloor_deg * DEG);
  });
});
