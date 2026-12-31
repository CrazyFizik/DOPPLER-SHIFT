/**
 * The ESM channel plan and leakage spectrum matching.
 */
import { expect, test } from 'vitest';
import profiles from '../../../data/emSignatures.json';
import { SHIPS } from '../../../src/sim/blueprints';
import { ChannelPlan } from '../../../src/sim/sensors/ChannelPlan';
import { Detection } from '../../../src/sim/sensors/signals/Detection';
import { SpectrumMatch, type IHeardSpectrum } from '../../../src/sim/sensors/SpectrumMatch';
import { SensorTuning } from '../../../src/sim/sensors/SensorTuning';
import { designLines } from '../../../src/sim/ship/electromagneticSignature';

test('the plan has 64 log-spaced channels from 30 MHz to 30 GHz, about 11.6 % apart', () => {
  expect(ChannelPlan.ChannelOf(0.03)).toBe(0);
  expect(ChannelPlan.ChannelOf(30)).toBe(63);
  expect(ChannelPlan.Centre_GHz(1) / ChannelPlan.Centre_GHz(0)).toBeCloseTo(1.116, 3);
  expect(ChannelPlan.ChannelOf(3.0)).toBe(42);
});

test('every equipment line lies on a channel centre, and a line off the plan is rejected', () => {
  const bands = Object.values(profiles).flatMap((models) => Object.values(models).flatMap((lines) => lines.map((line) => line.band_GHz)));
  expect(bands.length).toBeGreaterThan(30);
  for (const band of bands) expect(ChannelPlan.OnCentre(band)).toBe(true);
  expect(ChannelPlan.OnCentre(0.35)).toBe(false);
});

test('a design\'s lines are read once and cached', () => {
  const bp = Object.values(SHIPS)[0];
  expect(designLines(bp)).toBe(designLines(bp));
});

const design = ChannelPlan.Spectrum([{ band_GHz: 0.3348, power: 100 }, { band_GHz: 0.8981, power: 10 }, { band_GHz: 1.248, power: 1 }]);
const other = ChannelPlan.Spectrum([{ band_GHz: 0.3348, power: 100 }, { band_GHz: 0.8981, power: 16 }, { band_GHz: 1.248, power: 1 }]);

/** `design`'s lines as heard with its strongest line at `snr`. */
function heardAt(snr: number, which = design): IHeardSpectrum {
  const heard = SpectrumMatch.Create();
  for (let channel = 0; channel < ChannelPlan.Channels; channel++) {
    if (!ChannelPlan.Has(which.Mask, channel)) continue;
    const level = snr * 10 ** (which.Level_dB[channel] / 10);
    if (level >= 1) SpectrumMatch.Hear(heard, ChannelPlan.Centre_GHz(channel), level);
  }
  return heard;
}

test('range and the receiver\'s sensitivity cancel: one design heard strongly at two levels gives the same odds', () => {
  const odds = (snr: number) => SpectrumMatch.Likelihood(design, heardAt(snr), 1) - SpectrumMatch.Likelihood(other, heardAt(snr), 1);
  expect(odds(1e5)).toBeGreaterThan(1.5);
  expect(odds(1e4)).toBeCloseTo(odds(1e5), 0);
});

test('a faint spectrum leaves several designs within 1 nat', () => {
  const faint = heardAt(20);
  expect(Math.abs(SpectrumMatch.Likelihood(design, faint, 1) - SpectrumMatch.Likelihood(other, faint, 1))).toBeLessThan(1);
});

test('an unexplained line costs ln ε; an expected strong line not heard costs ln(1 − Pd)', () => {
  const heard = SpectrumMatch.Create();
  SpectrumMatch.Hear(heard, 0.3348, 1_000);
  expect(SpectrumMatch.Likelihood(ChannelPlan.Spectrum([]), heard, 1)).toBeCloseTo(Math.log(SensorTuning.classifier.epsilon.esm), 9);
  const twoLines = ChannelPlan.Spectrum([{ band_GHz: 0.3348, power: 100 }, { band_GHz: 0.8981, power: 10 }]);
  expect(SpectrumMatch.Likelihood(twoLines, heard, 1)).toBeCloseTo(Detection.LogNormalCdf(1 - 100), 6);
});

test('a line heard once at high SNR keeps its evidence through weaker looks, and the held level does not drift', () => {
  const heard = SpectrumMatch.Create();
  SpectrumMatch.Hear(heard, 0.8981, 400);
  for (let look = 0; look < 1_000; look++) SpectrumMatch.Hear(heard, 0.8981, 400 * (0.5 + 0.5 * (look % 7) / 7));
  const channel = ChannelPlan.ChannelOf(0.8981);
  expect(heard.Snr[channel]).toBe(400);
  expect(heard.Level_dB[channel]).toBeCloseTo(10 * Math.log10(400), 5);
});
