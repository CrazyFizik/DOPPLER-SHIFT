import { expect, test } from 'vitest';
import { maxKmPerPx, zoomStep, type Camera } from '../src/render/camera';
import { gridSpacingKm } from '../src/render/plot';

const camera: Camera = { center: { x: 0, y: 0 }, kmPerPx: 10, widthPx: 1000, heightPx: 600, followOffset: null,
  maxSpanKm: 132_000 };

test('the plot cannot zoom out past its radar span', () => {
  let cam = camera;
  for (let i = 0; i < 40; i++) cam = zoomStep(cam, 'out');
  expect(cam.kmPerPx).toBeCloseTo(132);
  expect(cam.kmPerPx).toBe(maxKmPerPx(cam));
});

test('the grid holds four to ten squares across the shorter side', () => {
  // 600 px at 10 km/px is 6,000 km: 1,000 km squares, six of them.
  expect(gridSpacingKm(camera)).toBe(1_000);
});
