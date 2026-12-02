import { expect, test } from 'vitest';
import { createWheelSteps, followShip, recenterOnShip, screenToWorld, worldToScreen, zoomAt, zoomStep, type Camera } from '../src/render/camera';
import { vec } from '../src/sim/vec';

const cam: Camera = { center: vec(100, 50), kmPerPx: 2, widthPx: 800, heightPx: 600, followOffset: null };

test('center maps to screen center', () => expect(worldToScreen(cam, vec(100, 50))).toEqual({ x: 400, y: 300 }));

test('north is up on screen', () => expect(worldToScreen(cam, vec(100, 70)).y).toBeLessThan(300));

test('screen↔world round-trip after resize', () => {
  const c2 = { ...cam, widthPx: 1234, heightPx: 777 };
  const p = vec(-37.5, 812.25);
  const back = screenToWorld(c2, worldToScreen(c2, p));
  expect(back.x).toBeCloseTo(p.x, 9);
  expect(back.y).toBeCloseTo(p.y, 9);
});

test('zoomAt keeps the point under the cursor fixed', () => {
  const s = vec(123, 456);
  const before = screenToWorld(cam, s);
  const after = screenToWorld(zoomAt(cam, s, 0.5), s);
  expect(after.x).toBeCloseTo(before.x, 9);
  expect(after.y).toBeCloseTo(before.y, 9);
});

test('keyboard and button zoom hold the plot centre and preserve the tracking offset', () => {
  const initial = { ...cam, followOffset: vec(20, -10) };
  // 800 px at 2 km/px is 1,600 km across: each step halves or doubles it, in whole kilometres.
  const closer = zoomStep(initial, 'in');
  expect(closer.kmPerPx * closer.widthPx).toBeCloseTo(800);
  expect(closer.center).toEqual(initial.center);
  expect(closer.followOffset).toEqual(initial.followOffset);
  expect(zoomStep(closer, 'out').kmPerPx * closer.widthPx).toBeCloseTo(1_600);
  const odd = zoomStep({ ...initial, kmPerPx: 1.2345 }, 'in');
  expect(odd.kmPerPx * odd.widthPx).toBeCloseTo(494, 9);
});

test('off-centre zoom preserves the anchor and the ship keeps its new screen position as it moves', () => {
  const ship = cam.center;
  const cursor = vec(700, 200);
  const initial = { ...cam, followOffset: vec(0, 0) };
  const next = zoomAt(initial, cursor, 0.5);
  expect(next.followOffset).toEqual(vec(300, 100));
  expect(screenToWorld(followShip(next, ship), cursor)).toEqual(screenToWorld(initial, cursor));
  const moved = vec(110, 70);
  const frame = followShip(next, moved);
  expect(worldToScreen(frame, moved)).toEqual(worldToScreen(next, ship));
  const zoomedAgain = zoomAt(frame, vec(500, 500), 2);
  expect(followShip(zoomedAgain, moved).center).toEqual(zoomedAgain.center);
});

test('recenter immediately follows the current ship, including when its model changes', () => {
  const current = vec(150, 75);
  expect(followShip(cam, current).center).toEqual(cam.center);
  const centered = recenterOnShip(cam, current);
  expect(centered.center).toEqual(current);
  expect(followShip(centered, vec(-300, 100)).center).toEqual(vec(-300, 100));
});

test.each([0.8, 1.25])('repeated wheel zoom by %s stops at a usable scale', (factor) => {
  const cursor = vec(700, 300);
  let next = cam;
  for (let i = 0; i < 150; i++) next = zoomAt(next, cursor, factor);
  expect(next.kmPerPx).toBeGreaterThan(0);
  expect(zoomAt(next, cursor, factor)).toEqual(next);
  expect(zoomAt(next, cursor, 1 / factor).kmPerPx).not.toBe(next.kmPerPx);
});

test('the wheel zooms one step a notch, however many events the device splits the notch into', () => {
  const steps = (events: { deltaY: number; deltaMode?: number; timeStamp: number }[]) => {
    const wheel = createWheelSteps();
    return events.map((e) => wheel({ deltaMode: 0, ...e }));
  };
  // A classic mouse: one 100 px event a notch, one step each.
  expect(steps([{ deltaY: 100, timeStamp: 0 }, { deltaY: 100, timeStamp: 300 }])).toEqual([1, 1]);
  // A smooth-scrolling wheel: one notch as five 20 px events is one step, not five.
  expect(steps([0, 10, 20, 30, 40].map((t) => ({ deltaY: -20, timeStamp: t })))).toEqual([0, 0, 0, 0, -1]);
  // Firefox counts lines: three lines are a notch.
  expect(steps([{ deltaY: 3, deltaMode: 1, timeStamp: 0 }])).toEqual([1]);
  // A pause forgets a part-notch; a reversal starts over.
  expect(steps([{ deltaY: 60, timeStamp: 0 }, { deltaY: 60, timeStamp: 1_000 }])).toEqual([0, 0]);
  expect(steps([{ deltaY: 60, timeStamp: 0 }, { deltaY: -60, timeStamp: 10 }, { deltaY: -60, timeStamp: 20 }])).toEqual([0, 0, -1]);
  // A huge single delta is still one step.
  expect(steps([{ deltaY: 1_000, timeStamp: 0 }])).toEqual([1]);
});
