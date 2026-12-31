import { Typeface } from './Typeface';
import { Palette } from '../game/Palette';
import { ChannelPlan } from '../sim/sensors/ChannelPlan';
import type { IEmitterEstimate } from '../sim/sensors/signals/Emission';
import { eEmitterKind } from '../sim/sensors/enums';

/**
 * The WPN spectrum groups one contact's measured emitters on a log-frequency axis so nearby
 * carriers remain distinguishable across bands. Each peak stands at a measured carrier. Its
 * height is the latest intercept's level and its width the carrier's measurement error, so a tall,
 * narrow line is a firm reading. Equipment leakage shows as faint fixed tones, a radar as a strong
 * line, a noise jammer as a broad hump. Nothing here comes from the contact's truth: only
 * measured emitter parameters and per-channel leakage peaks.
 */

/** Displayed band, GHz: the lowest equipment tone to above the seeker band. */
export const SPECTRUM_MIN_GHZ = 0.02;
export const SPECTRUM_MAX_GHZ = 50;
/** Level at the top of the plot, dB over the intercept threshold (SNR 1 is 0 dB). */
export const SPECTRUM_TOP_DB = 60;
/** Heard within this many seconds: drawn in the live trace; older ones remain as dim memory lines. */
export const SPECTRUM_LIVE_S = 15;

/** IEEE radar letter bands over the displayed span (VHF and UHF below L). */
export const SPECTRUM_BANDS: readonly { name: string; lo: number; hi: number }[] = [
  { name: 'VHF', lo: 0.03, hi: 0.3 }, { name: 'UHF', lo: 0.3, hi: 1 }, { name: 'L', lo: 1, hi: 2 },
  { name: 'S', lo: 2, hi: 4 }, { name: 'C', lo: 4, hi: 8 }, { name: 'X', lo: 8, hi: 12 },
  { name: 'Ku', lo: 12, hi: 18 }, { name: 'K', lo: 18, hi: 27 }, { name: 'Ka', lo: 27, hi: 40 },
];

/** Short peak tags by emitter kind. */
export const EMITTER_TAGS = {
  [eEmitterKind.Radar]: 'RAD', [eEmitterKind.FireControl]: 'FC', [eEmitterKind.Jammer]: 'JAM',
  [eEmitterKind.Iff]: 'IFF', [eEmitterKind.Transponder]: 'XPDR', [eEmitterKind.Seeker]: 'SKR',
  [eEmitterKind.Equipment]: 'EQ', [eEmitterKind.Datalink]: 'LINK',
} as const satisfies Record<eEmitterKind, string>;

/** A noise jammer's barrage, decades (about ±12 % of its centre). */
const BARRAGE_DECADES = 0.05;
/** The narrowest drawn peak, px: a perfectly measured tone is still a visible line. */
const MIN_PEAK_PX = 1.2;
/** Width of a peak-hold mark in the existing spectrum, CSS px. */
const HOLD_MARK_PX = 5;

export interface SpectrumPeak {
  kind: eEmitterKind;
  tag: string;
  carrier_GHz: number;
  /** Latest level, dB over threshold (0 when the estimate carries no level). */
  level_dB: number;
  /** One-sigma width in decades of frequency. */
  width: number;
  /** Seconds since last heard. */
  age: number;
  live: boolean;
  /** The letter band the carrier falls in, or '' outside them. */
  band: string;
}

export function bandOf(carrier_GHz: number): string {
  return SPECTRUM_BANDS.find((band) => carrier_GHz >= band.lo && carrier_GHz < band.hi)?.name ?? '';
}

/** The contact's peaks, lowest frequency first. Emitters without a carrier (no measurement) are left out. */
export function spectrumPeaks(emitters: readonly Readonly<IEmitterEstimate>[] | undefined, time: number): SpectrumPeak[] {
  const peaks: SpectrumPeak[] = [];
  for (const emitter of emitters ?? []) {
    if (!(emitter.carrier_GHz > 0)) continue;
    const relative = emitter.carrierSigma ?? 1 / Math.sqrt(emitter.weight);
    const noise = emitter.kind === eEmitterKind.Jammer && emitter.prf_kHz === 0;
    const age = Math.max(0, time - emitter.heard);
    peaks.push({
      kind: emitter.kind, tag: EMITTER_TAGS[emitter.kind], carrier_GHz: emitter.carrier_GHz,
      level_dB: emitter.snr !== undefined && emitter.snr > 0 ? Math.max(0, 10 * Math.log10(emitter.snr)) : 0,
      width: noise ? BARRAGE_DECADES : relative / Math.LN10, age, live: age <= SPECTRUM_LIVE_S, band: bandOf(emitter.carrier_GHz),
    });
  }
  return peaks.sort((a, b) => a.carrier_GHz - b.carrier_GHz);
}

/** A steady receiver noise floor, dB: hashed by pixel and whole second, so it shimmers once a second, not per frame. */
function floorAt(x: number, second: number): number {
  let h = Math.imul(x + 1, 0x9e3779b1) ^ Math.imul(second + 7, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h ^= h >>> 12;
  return 1.5 + 2.5 * ((h >>> 0) / 0xffffffff);
}

const LOG_MIN = Math.log10(SPECTRUM_MIN_GHZ);
const LOG_SPAN = Math.log10(SPECTRUM_MAX_GHZ) - LOG_MIN;

/**
 * Draw the spectrum into `canvas` (sized by CSS). `message` is centred over the plot (no
 * contact, nothing heard, receiver offline); `listening` draws the receiver's trace under it.
 */
export function drawSpectrum(canvas: HTMLCanvasElement, peaks: readonly SpectrumPeak[], time: number, message?: string, listening = !message, peakSnr?: readonly number[]): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (width <= 0 || height <= 0) return;
  const rect = canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const pixelsWide = Math.max(1, Math.round(rect.width * dpr));
  const pixelsHigh = Math.max(1, Math.round(rect.height * dpr));
  if (canvas.width !== pixelsWide) canvas.width = pixelsWide;
  if (canvas.height !== pixelsHigh) canvas.height = pixelsHigh;
  ctx.setTransform(pixelsWide / width, 0, 0, pixelsHigh / height, 0, 0);
  ctx.clearRect(0, 0, width, height);

  const top = 13;
  const bottom = height - 13;
  const plotHeight = bottom - top;
  const xOf = (ghz: number) => ((Math.log10(ghz) - LOG_MIN) / LOG_SPAN) * width;
  const yOf = (dB: number) => bottom - Math.min(1, Math.max(0, dB / SPECTRUM_TOP_DB)) * plotHeight;

  // Band edges and names along the foot; level graticule every 20 dB.
  ctx.font = Typeface.Of(10);
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'center';
  ctx.strokeStyle = Palette.Line;
  ctx.lineWidth = 1;
  ctx.setLineDash([2, 3]);
  for (let dB = 20; dB < SPECTRUM_TOP_DB; dB += 20) {
    const y = Math.round(yOf(dB)) + 0.5;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
    ctx.stroke();
  }
  ctx.setLineDash([]);
  for (const band of SPECTRUM_BANDS) {
    const edge = Math.round(xOf(band.lo)) + 0.5;
    ctx.beginPath();
    ctx.moveTo(edge, bottom);
    ctx.lineTo(edge, bottom + 4);
    ctx.stroke();
    // A name is drawn only where its band is wide enough to hold it (K between Ku and Ka is not).
    const span = xOf(band.hi) - xOf(band.lo);
    if (ctx.measureText(band.name).width + 3 > span) continue;
    ctx.fillStyle = Palette.Dim;
    ctx.fillText(band.name, (xOf(band.lo) + xOf(band.hi)) / 2, height - 2);
  }
  ctx.beginPath();
  ctx.moveTo(0, bottom + 0.5);
  ctx.lineTo(width, bottom + 0.5);
  ctx.stroke();

  if (message) {
    ctx.fillStyle = Palette.Dim;
    ctx.font = Typeface.Of(12);
    ctx.textBaseline = 'middle';
    ctx.fillText(message, width / 2, top + plotHeight / 2);
  }
  if (!listening) return;

  // Remembered emitters, no longer heard: dim lines at their last level.
  ctx.strokeStyle = Palette.Magenta;
  ctx.globalAlpha = 0.35;
  ctx.setLineDash([3, 2]);
  for (const peak of peaks) {
    if (peak.live) continue;
    const x = Math.round(xOf(peak.carrier_GHz)) + 0.5;
    ctx.beginPath();
    ctx.moveTo(x, bottom);
    ctx.lineTo(x, yOf(peak.level_dB));
    ctx.stroke();
  }
  ctx.setLineDash([]);
  ctx.globalAlpha = 1;

  // The live trace: the noise floor and each live peak as a Gaussian in log frequency.
  const live = peaks.filter((peak) => peak.live);
  const second = Math.floor(time);
  const columns = Math.ceil(width);
  ctx.beginPath();
  for (let x = 0; x <= columns; x++) {
    const decade = LOG_MIN + (x / width) * LOG_SPAN;
    let level = floorAt(x, second);
    for (const peak of live) {
      const sigma = Math.max(peak.width, (MIN_PEAK_PX / width) * LOG_SPAN);
      const d = (decade - Math.log10(peak.carrier_GHz)) / sigma;
      if (d * d < 50) level = Math.max(level, peak.level_dB * Math.exp(-0.5 * d * d));
    }
    const y = yOf(level);
    if (x === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.lineTo(width, bottom);
  ctx.lineTo(0, bottom);
  ctx.closePath();
  ctx.fillStyle = Palette.Fade(Palette.Magenta, 0.14);
  ctx.fill();
  ctx.strokeStyle = Palette.Magenta;
  ctx.lineWidth = 1.2;
  ctx.stroke();

  // A short cap holds each channel's best equipment reading independently of the live trace.
  if (peakSnr) {
    ctx.fillStyle = Palette.Magenta;
    peakSnr.forEach((snr, channel) => {
      if (snr <= 0) return;
      const x = xOf(ChannelPlan.Centre_GHz(channel));
      ctx.fillRect(Math.round(x - HOLD_MARK_PX / 2), Math.round(yOf(10 * Math.log10(snr))), HOLD_MARK_PX, 1);
    });
  }

  // Tags over the peaks, strongest first; a tag that would overlap one already placed moves to the
  // nearest free row inside the plot.
  ctx.font = Typeface.Of(10, true);
  ctx.textBaseline = 'bottom';
  const ROW = 10;
  const placed: { x: number; y: number; w: number }[] = [];
  for (const peak of [...peaks].sort((a, b) => b.level_dB - a.level_dB)) {
    const w = ctx.measureText(peak.tag).width + 4;
    const x = Math.min(width - w / 2, Math.max(w / 2, xOf(peak.carrier_GHz)));
    const home = Math.min(bottom - 2, Math.max(ROW, yOf(peak.level_dB) - 2));
    const free = (y: number) => !placed.some((p) => Math.abs(p.x - x) < (p.w + w) / 2 && Math.abs(p.y - y) < ROW);
    let y = home;
    for (let step = 1; !free(y) && step < 12; step++) {
      const up = home - step * ROW;
      const down = home + step * ROW;
      if (up >= ROW && free(up)) y = up;
      else if (down <= bottom - 2 && free(down)) y = down;
    }
    placed.push({ x, y, w });
    ctx.globalAlpha = peak.live ? 1 : 0.5;
    ctx.fillStyle = Palette.Magenta;
    ctx.fillText(peak.tag, x, y);
  }
  ctx.globalAlpha = 1;
}
