import { expect, test } from 'vitest';
import type { Camera } from '../src/render/camera';
import { drawPlot, formatPlotDistance, gridSpacingKm } from '../src/render/plot';
import { createDefaultFlight } from '../src/sim/ship/flightState';
import { createSpaceShip, PlayerHelm } from '../src/sim/ship/spaceShip';
import { shipView } from '../src/sim/ship/view';
import { eSide } from '../src/sim/ship/enums';

const camera: Camera = { center: { x: 0, y: 0 }, kmPerPx: 1, widthPx: 800, heightPx: 600, followOffset: null };

test('the grid uses 1–2–5 steps with four to ten squares across the shorter side, close-up through the widest view', () => {
  for (const kmPerPx of [0.001, 0.002, 0.004, 0.03, 1, 7, 1000]) {
    const step = gridSpacingKm({ ...camera, kmPerPx });
    const mantissa = step / 10 ** Math.floor(Math.log10(step) + 1e-9);
    expect([1, 2, 5].some((m) => Math.abs(mantissa - m) < 1e-6)).toBe(true);
    const squares = Math.min(camera.widthPx, camera.heightPx) * kmPerPx / step;
    expect(squares).toBeGreaterThanOrEqual(4);
    expect(squares).toBeLessThan(10 + 1e-9);
  }
});

test('range labels use metres below a kilometre and retain precision and grouping in kilometres', () => {
  expect(formatPlotDistance(0.025)).toBe('25 M');
  expect(formatPlotDistance(0.9995)).toBe('999.5 M');
  expect(formatPlotDistance(1)).toBe('1 KM');
  expect(formatPlotDistance(2.5)).toBe('2.5 KM');
  expect(formatPlotDistance(100000)).toBe('100,000 KM');
});

test('the grid is fixed to the sector: a distant panned view labels sector coordinates', () => {
  const labels: string[] = [];
  const ctx = {
    save() {}, restore() {}, beginPath() {}, stroke() {}, fill() {}, fillRect() {}, moveTo() {}, lineTo() {}, arc() {}, closePath() {},
    fillText(label: string) { labels.push(label); },
  };
  drawPlot(ctx as unknown as CanvasRenderingContext2D, { ...camera, center: { x: 100000, y: 0 } }, shipView(createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, createDefaultFlight(), new PlayerHelm())), [], null);
  // Labels sit on sector multiples of the grid step, the sector origin included.
  const step = gridSpacingKm(camera);
  expect(labels).toContain('100,000');
  expect(labels).toContain('0');
  for (const label of labels) expect(Math.abs(Number(label.replace(/,/g, '')) % step)).toBe(0);
});
