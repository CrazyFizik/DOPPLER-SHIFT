import { expect, test } from 'vitest';
import type { Camera } from '../src/render/camera';
import { appendVisibleLeg, drawTrackExtension, type TrackExtension } from '../src/render/trackExtension';
import { vec, type Vec2 } from '../src/sim/vec';

const camera: Camera = { center: vec(0, 0), kmPerPx: 1, widthPx: 100, heightPx: 80, followOffset: null };
const still = vec(0, 0);

function record(start: Vec2, extension: TrackExtension, cam: Camera = camera) {
  const moves: Vec2[] = [];
  const lines: Vec2[] = [];
  const curves: { first: Vec2; second: Vec2; end: Vec2 }[] = [];
  const context = {
    beginPath() {}, stroke() {},
    moveTo(x: number, y: number) { moves.push(vec(x, y)); },
    lineTo(x: number, y: number) { lines.push(vec(x, y)); },
    bezierCurveTo(x1: number, y1: number, x2: number, y2: number, x: number, y: number) {
      curves.push({ first: vec(x1, y1), second: vec(x2, y2), end: vec(x, y) });
    },
  };
  const visible = drawTrackExtension(context as unknown as CanvasRenderingContext2D, cam, start, extension);
  return { moves, lines, curves, visible };
}

test('the estimate leaves along the forecast velocity, rounds the pass and ends at the stop', function () {
  const path = record(still, { velocity: vec(0, 1), waypoints: [vec(12, 0), vec(12, 3)], exitVelocity: still });
  expect(path.curves).toHaveLength(2);
  expect(path.visible).toBe(true);
  const [first, last] = path.curves;
  expect(first.first).toEqual(vec(50, 36));
  expect(first.end).toEqual(vec(62, 40));
  // The same tangent enters and leaves the corner. The shorter leg limits both handles.
  expect(first.second).toEqual(vec(61.5, 40.5));
  expect(last.first).toEqual(vec(62.5, 39.5));
  expect(last.end).toEqual(vec(62, 37));
  expect(last.second).toEqual(last.end);
  expect(path.lines).toEqual([]);
});

test('COURSE leaves the last waypoint on the requested heading, all the way to the edge', function () {
  const path = record(still, { velocity: still, waypoints: [vec(12, 0)], exitVelocity: vec(0, 0.02) });
  expect(path.curves[0].second).toEqual(vec(62, 44));
  expect(path.lines).toEqual([vec(62, 0)]);
});

test('the coast ray crosses a panned and zoomed viewport even when the horizon is offscreen', function () {
  const cam = { ...camera, center: vec(10000, 0), kmPerPx: 0.5 };
  const flight = { velocity: vec(0.0001, 0), waypoints: [], exitVelocity: vec(0.0001, 0) };
  const path = record(vec(0, 3), flight, cam);
  expect(path.moves.at(-1)).toEqual(vec(0, 34));
  expect(path.lines).toEqual([vec(100, 34)]);
  expect(record(vec(11000, 3), flight, cam).lines).toEqual([]);
  expect(record(vec(0, 300), flight, cam).lines).toEqual([]);
  expect(record(vec(0, 300), flight, cam).visible).toBe(false);
  expect(path.visible).toBe(true);
});

test('a holding ship has no extension and repeated or reversing waypoints introduce no loop', function () {
  expect(record(still, { velocity: vec(1, 0), waypoints: [], exitVelocity: still }).lines).toEqual([]);
  expect(record(still, { velocity: vec(1, 0), waypoints: [], exitVelocity: still }).visible).toBe(false);
  const path = record(still, { velocity: still, waypoints: [still, vec(12, 0), vec(12, 0), still], exitVelocity: still });
  expect(path.curves).toHaveLength(2);
  expect(path.curves[0].second).toEqual(vec(62, 40));
  expect(path.curves[1].first).toEqual(vec(62, 40));
  expect(path.lines).toEqual([]);
});

test('sector-scale curves reaching a zoomed viewport submit only short visible pieces to canvas', function () {
  const cam = { ...camera, center: vec(500000, 0), kmPerPx: 0.001 };
  const path = record(still, { velocity: vec(1, 0), waypoints: [vec(1000000, 0)], exitVelocity: still }, cam);
  expect(path.curves.length).toBeGreaterThan(0);
  expect(path.moves[0].x).toBeLessThanOrEqual(0);
  expect(path.curves.at(-1)!.end.x).toBeGreaterThanOrEqual(cam.widthPx);
  for (const curve of path.curves) {
    for (const point of [curve.first, curve.second, curve.end]) {
      expect(point.x).toBeGreaterThanOrEqual(-cam.widthPx);
      expect(point.x).toBeLessThanOrEqual(2 * cam.widthPx);
    }
  }
  expect(path.moves).toHaveLength(1);
  const away = { ...cam, center: vec(500000, 10) };
  expect(record(still, { velocity: vec(1, 0), waypoints: [vec(1000000, 0)], exitVelocity: still }, away).curves).toEqual([]);
});

test('a control hull overlapping a corner does not show the estimate legend for an invisible path', function () {
  const path = record(vec(-60, 37), { velocity: still, waypoints: [vec(-47, 50)], exitVelocity: still });
  expect(path.visible).toBe(false);
  expect(path.curves).toEqual([]);
  expect(path.lines).toEqual([]);
});

test('an offscreen route segment is clipped at both ends and never extended past its waypoint', function () {
  const commands: Vec2[] = [];
  const ctx = {
    moveTo(x: number, y: number) { commands.push(vec(x, y)); },
    lineTo(x: number, y: number) { commands.push(vec(x, y)); },
  } as unknown as CanvasRenderingContext2D;
  appendVisibleLeg(ctx, camera, vec(-1500, 0), vec(-100, 0));
  appendVisibleLeg(ctx, camera, vec(100, 0), vec(1500, 0));
  appendVisibleLeg(ctx, camera, vec(0, 0), vec(0, 0));
  expect(commands).toEqual([]);
  appendVisibleLeg(ctx, camera, vec(2000000, 0), vec(-2000000, 0));
  expect(commands).toHaveLength(2);
  expect(commands[0].x).toBeCloseTo(100, 8);
  expect(commands[1].x).toBeCloseTo(0, 8);
  expect(commands[0].y).toBe(40);
  expect(commands[1].y).toBe(40);
});
