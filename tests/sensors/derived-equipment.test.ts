import { describe, expect, it } from 'vitest';
import radarData from '../../data/radars.json';
import fireControlData from '../../data/fireControl.json';
import { createRadar, lockCell, stepLockDwell } from '../../src/sim/sensors/radar';
import { FIRE_CONTROL, fitRadar, RADARS } from '../../src/sim/sensors/radarBlueprints';
import { beamWidth_deg, bearingSigma_rad } from '../../src/sim/sensors/radarEquation';
import { Waveform } from '../../src/sim/sensors/Waveform';
import { dfError_rad, irBearingSigma_rad, pclBeam_rad, pclCell } from '../../src/sim/sensors/passive';
import { directionFinderOf, REFERENCE_ESM } from '../../src/sim/sensors/sensorSuite';
import { SHIPS } from '../../src/sim/blueprints';
import { SENSOR_TUNING } from '../../src/sim/sensors/tuning';
import { at } from '../fixtures/sensors';

const DEG = Math.PI / 180;

// Equipment data hold primary values only; derived values are computed on load.
describe('derived radar parameters', () => {
  it('derives the beam of a uniformly illuminated aperture, 0.886 λ/D', () => {
    // X band, 9.4 GHz: λ = 31.9 mm across a 0.93 m wide array.
    expect(beamWidth_deg(0.93, 9.4)).toBeCloseTo(0.886 * (299_792_458 / 9.4e9) / 0.93 * 180 / Math.PI, 12);
    expect(beamWidth_deg(0.93, 9.4)).toBeCloseTo(1.741, 3);
    // A wider array or a higher band narrows the beam.
    expect(beamWidth_deg(2, 9.4)).toBeLessThan(beamWidth_deg(0.93, 9.4));
    expect(beamWidth_deg(0.93, 5.6)).toBeGreaterThan(beamWidth_deg(0.93, 9.4));
  });

  it('keeps no stored beam width in the search radar catalogue', () => {
    for (const [id, set] of Object.entries(radarData)) {
      expect(set, id).not.toHaveProperty('beamWidth_deg');
      const loaded = RADARS[id as keyof typeof RADARS];
      expect(loaded.beamWidth_deg, id).toBeCloseTo(beamWidth_deg(loaded.arrayWidth_m, loaded.emission.band_GHz), 12);
    }
  });
});

describe('fire control is its own radar', () => {
  it('derives each fitted mark\'s pencil beam and blind zone; the data store neither', () => {
    for (const [id, set] of Object.entries(fireControlData)) {
      expect(set, id).not.toHaveProperty('beamWidth_deg');
      expect(set, id).not.toHaveProperty('minRange_km');
      const loaded = FIRE_CONTROL[id as keyof typeof FIRE_CONTROL];
      // The blind zone is the pulse's own length while it goes out, cτ/2.
      expect(loaded.minRange_km, id).toBeCloseTo(299_792.458 * loaded.emission.pulse_us * 1e-6 / 2, 9);
      if (loaded.lockInterval_s === 0) {
        expect(loaded.beamWidth_deg, id).toBe(0);
        continue;
      }
      expect(loaded.beamWidth_deg, id).toBeCloseTo(beamWidth_deg(loaded.arrayWidth_m, loaded.emission.band_GHz), 12);
      // The pulse can resolve the stated cell: τ·B ≥ 1.
      expect(loaded.emission.pulse_us * 1e-6 * Waveform.Bandwidth_Hz(loaded.rangeResolution_km), id).toBeGreaterThanOrEqual(0.99);
    }
    // Mk II: a 1.95 m dish at 15.5 GHz.
    expect(FIRE_CONTROL.mk2.beamWidth_deg).toBeCloseTo(0.50, 2);
  });

  it('is finer than the search set it is fitted beside: beam, cell and both accuracy floors', () => {
    for (const [search, mark] of [[RADARS.mr20, FIRE_CONTROL.mk1], [RADARS.mr25, FIRE_CONTROL.mk2], [RADARS.mr30, FIRE_CONTROL.mk3]] as const) {
      expect(mark.beamWidth_deg).toBeLessThan(search.beamWidth_deg);
      expect(mark.rangeResolution_km).toBeLessThan(search.rangeResolution_km);
      expect(mark.accuracy_km).toBeLessThan(search.accuracy_km);
      expect(mark.bearingAccuracy_deg).toBeLessThan(search.bearingAccuracy_deg);
    }
  });

  it('measures a LOCK plot with its own cell, not the search set\'s', () => {
    const spec = fitRadar(RADARS.mr25, FIRE_CONTROL.mk2);
    const fireControl = spec.fireControl;
    const cell = lockCell(createRadar(0, spec));
    expect(cell.Range_km).toBe(fireControl.rangeResolution_km);
    expect(cell.Bearing_rad).toBeCloseTo(fireControl.beamWidth_deg * DEG, 12);
    const own = at(1, 0, 0);
    const target = at(2, 4_000, 0);
    const [plot] = stepLockDwell({ ...createRadar(0, spec), fireControlOn: true, lockPhase: 10 }, own, [target], 1,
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
      const loaded = RADARS[id as keyof typeof RADARS];
      expect(loaded.minRange_km, id).toBeCloseTo(Waveform.PulseLength_km(loaded.emission.pulse_us), 12);
    }
    // MR-30's 40 µs pulse covers 6 km while it goes out.
    expect(RADARS.mr30.minRange_km).toBeCloseTo(6.0, 1);
  });

  it('gives the PCL receiver a beam at each illuminator\'s carrier, 0.886 λ/D', () => {
    const width = SENSOR_TUNING.passive.arrayWidth_m;
    for (const band of [1.3, 5.6, 9.4]) {
      expect(pclBeam_rad(band)).toBeCloseTo(beamWidth_deg(width, band) * DEG, 12);
      expect(pclCell(band).Bearing_rad).toBe(pclBeam_rad(band));
    }
    // A lower band, a wider beam: an L-band illuminator gives the coarsest bearings.
    expect(pclBeam_rad(1.3)).toBeGreaterThan(pclBeam_rad(9.4));
    expect(SENSOR_TUNING.passive).not.toHaveProperty('beamWidth_deg');
  });
});

describe('IRST bearing', () => {
  it('coarsens with range: a blurred spot\'s centroid, σ = hypot(floor, spot/SNR), SNR ∝ 1/R²', () => {
    const ir = SENSOR_TUNING.ir;
    const pixel = ir.resolution_deg * DEG;
    // A full reference plume (I = 1) with the default integration, out to its threshold range.
    const threshold_km = ir.rangeRef_km / Math.sqrt(ir.detectionSnr);
    let before = 0;
    for (const share of [0.01, 0.05, 0.1, 0.2, 0.4, 0.6, 0.8, 1]) {
      const snr = (ir.rangeRef_km / (share * threshold_km)) ** 2;
      const sigma = irBearingSigma_rad(snr);
      expect(sigma).toBeGreaterThan(before);
      before = sigma;
    }
    // At the threshold: the 12° spot over SNR 5, with the 0.6° floor.
    expect(before).toBeCloseTo(Math.hypot(ir.subpixelFloor * pixel, ir.blurPixels * pixel / ir.detectionSnr), 12);
    expect(before / DEG).toBeCloseTo(2.47, 2);
    expect(irBearingSigma_rad(Infinity) / DEG).toBeCloseTo(0.6, 12);
  });
});

describe('accuracy order (design recommendation)', () => {
  // Burevestnik's own sets at one common SNR: fire control, search, PCL on an X-band
  // illuminator, then ESM. IRST coarsens with range and is past the ESM floor at its threshold.
  const SNR = 20;
  const fc = SHIPS.burevestnik.radar.fireControl;
  const search = SHIPS.burevestnik.radar;
  const esm = directionFinderOf(REFERENCE_ESM);
  const ladder = [
    bearingSigma_rad(fc.beamWidth_deg * DEG, fc.bearingAccuracy_deg * DEG, SNR),
    bearingSigma_rad(search.beamWidth_deg * DEG, search.bearingAccuracy_deg * DEG, SNR),
    bearingSigma_rad(pclBeam_rad(9.4), SENSOR_TUNING.passive.bearingAccuracy_deg * DEG, SNR),
    dfError_rad(esm.dfAntennas, esm.bearingFloor_deg, SNR),
  ];

  it('orders fire control, search, PCL and ESM finest first at one SNR', () => {
    for (let i = 1; i < ladder.length; i++) expect(ladder[i]).toBeGreaterThan(ladder[i - 1]);
  });

  it('puts the IRST past the ESM floor at its own threshold', () => {
    expect(irBearingSigma_rad(SENSOR_TUNING.ir.detectionSnr)).toBeGreaterThan(esm.bearingFloor_deg * DEG);
  });
});
