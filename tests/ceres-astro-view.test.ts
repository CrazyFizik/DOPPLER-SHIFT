import { expect, it } from 'vitest';
import { CeresChart } from '../src/game/ceres/CeresChart';
import { AstroView } from '../src/render/AstroView';
import { worldToScreen } from '../src/render/camera';

const chart = new CeresChart(2);
const p = { x: 211, y: 190 };

it('measures the horizontal field in km across the plot and keeps the whole sector legible', () => {
  const view = new AstroView(chart);
  view.Reset(false);
  for (const [width, height] of [[934, 597], [1450, 936], [520, 690]]) {
    view.Resize(width, height);
    const left = view.World({ x: 0, y: 0 });
    const right = view.World({ x: width, y: 0 });
    expect(view.WidthKm).toBeCloseTo(right.x - left.x, 5);
    expect(view.WidthKm % 50_000).toBe(0);
    for (const b of chart.Map.bases) {
      const s = worldToScreen(view.Camera, b.pos);
      expect(s.x).toBeGreaterThan(12);
      expect(s.x).toBeLessThan(width - 12);
      expect(s.y).toBeGreaterThan(12);
      expect(s.y).toBeLessThan(height - 12);
    }
  }
});

it('anchors wheel steps and clips at the same strategic width for wheel, buttons and resize', () => {
  const view = new AstroView(chart);
  view.Resize(934, 597);
  const fix = view.World(p);
  for (let i = 0; i < 14; i++) view.Zoom('in', p);
  expect(view.WidthKm).toBe(150_000);
  expect(view.CanZoomIn).toBe(false);
  expect(view.World(p).x).toBeCloseTo(fix.x, 6);
  expect(view.World(p).y).toBeCloseTo(fix.y, 6);
  view.Resize(514, 510);
  view.Zoom('in');
  expect(view.WidthKm).toBe(150_000);
  view.Zoom('out');
  expect(view.WidthKm).toBe(300_000);
  view.Zoom('in', p);
  expect(view.WidthKm).toBe(200_000);
  for (let i = 0; i < 12; i++) view.Zoom('out');
  expect(view.CanZoomOut).toBe(false);
  expect(view.CanZoomIn).toBe(true);
});

it('keeps all three orbits in frame even on a wide chart and restores the sector after panning', () => {
  const view = new AstroView(chart);
  view.Resize(934, 597);
  const wide = view.WidthKm;
  view.Pan(450, 320);
  view.Reset(true);
  expect(view.WidthKm).toBe(250_000);
  for (const [width, height] of [[1480, 500], [420, 720]]) {
    view.Resize(width, height);
    expect(view.WidthKm).toBeGreaterThanOrEqual(150_000);
    expect(Math.min(width, height) * view.Camera.kmPerPx).toBeGreaterThan(116_000);
    expect(view.World({ x: width / 2, y: height / 2 })).toEqual(chart.Center);
  }
  view.Resize(934, 597);
  view.Reset(false);
  expect(view.WidthKm).toBe(wide);
});
