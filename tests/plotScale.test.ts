import { expect, test } from 'vitest';
import type { Camera } from '../src/render/camera';
import { drawPlot, formatPlotDistance, gridSpacingKm } from '../src/render/plot';
import { createDefaultFlight } from '../src/sim/ship/flightState';
import { createSpaceShip, PlayerHelm } from '../src/sim/ship/spaceShip';
import { shipView } from '../src/sim/ship/view';

const camera: Camera = { center: { x: 0, y: 0 }, kmPerPx: 1, widthPx: 800, heightPx: 600, followOffset: null };

test('the sparse grid uses 1–2–5 steps from close-up through the widest view', () => {
  for (const [kmPerPx, expected] of [[0.001, 0.2], [0.002, 0.5], [0.004, 1], [1, 200], [1000, 200000]]) {
    expect(gridSpacingKm({ ...camera, kmPerPx })).toBe(expected);
  }
});

test('range labels use metres below a kilometre and retain precision and grouping in kilometres', () => {
  expect(formatPlotDistance(0.025)).toBe('25 m');
  expect(formatPlotDistance(0.9995)).toBe('999.5 m');
  expect(formatPlotDistance(1)).toBe('1 km');
  expect(formatPlotDistance(2.5)).toBe('2.5 km');
  expect(formatPlotDistance(100000)).toBe('100,000 km');
});

test('the grid is fixed to the sector: a distant panned view labels sector coordinates', () => {
  const labels: string[] = [];
  const ctx = {
    beginPath() {}, stroke() {}, fillRect() {}, moveTo() {}, lineTo() {}, arc() {},
    fillText(label: string) { labels.push(label); },
  };
  drawPlot(ctx as unknown as CanvasRenderingContext2D, { ...camera, center: { x: 100000, y: 0 } }, shipView(createSpaceShip(1, { side: 'blue', hullNumber: 11 }, createDefaultFlight(), new PlayerHelm())), [], null);
  expect(labels).toEqual(['99,600', '99,800', '100,000', '100,200', '100,400', '200', '0', '-200']);
});
