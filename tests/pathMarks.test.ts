import { expect, test } from 'vitest';
import { DOT_SPACING_PX, LABEL_SPACING_PX, pathMarks, SHIP_CLEARANCE_PX } from '../src/render/pathMarks';
import type { TrackPoint } from '../src/sim/rollingTrack';
import { vec, type Vec2 } from '../src/sim/vec';

function identity(p: Vec2): Vec2 {
  return p;
}

const ship = vec(0, 100);
const wide = { widthPx: 2000, heightPx: 400 };
const ticksPerSecond = 60;

function line(seconds: number, pixelsPerSecond: number, firstSecond = 0): TrackPoint[] {
  const track: TrackPoint[] = [];
  for (let t = firstSecond; t <= firstSecond + seconds; t++) {
    track.push({ tick: t * ticksPerSecond, pos: vec(t * pixelsPerSecond, 100) });
  }
  return track;
}

function labels(marks: ReturnType<typeof pathMarks>): string[] {
  const result: string[] = [];
  for (const mark of marks) {
    if (mark.label !== null) {
      result.push(mark.label);
    }
  }
  return result;
}

test('a visible fifteen-minute forecast uses five-minute labels and one dot per half interval', function () {
  const marks = pathMarks(line(900, 1), identity, ship, wide);
  expect(labels(marks)).toEqual(['00:05', '00:10', '00:15']);
  expect(marks).toMatchObject([{ x: 150 }, { x: 300 }, { x: 450 }, { x: 600 }, { x: 750 }, { x: 900 }]);
});

test('zoom or pan can reveal minute marks on a shorter visible part of the same track', function () {
  const track = line(900, 1);
  const narrow = { widthPx: 450, heightPx: 200 };
  function zoom(p: Vec2): Vec2 {
    return vec(2 * (p.x - 238), p.y);
  }
  const marks = pathMarks(track, zoom, zoom(ship), narrow);
  expect(labels(marks)).toEqual(['00:04', '00:05', '00:06', '00:07']);
  for (const mark of marks) {
    expect(mark.x).toBeGreaterThanOrEqual(0);
    expect(mark.x).toBeLessThanOrEqual(narrow.widthPx);
  }
});

test('time marks stay on the clock when the live ship advances between samples', function () {
  const marks = pathMarks(line(170, 3, 17), identity, vec(51, 100), wide);
  expect(labels(marks)).toEqual(['00:01', '00:02', '00:03']);
  expect(marks).toMatchObject([{ x: 90 }, { x: 180 }, { x: 270 }, { x: 360 }, { x: 450 }, { x: 540 }]);
});

test('a live switch off the whole-second boundary keeps absolute minute marks on the preview', () => {
  const track = [
    { tick: 20, pos: vec(0, 100) },
    { tick: 50, pos: vec(60, 100) },
    { tick: 80, pos: vec(120, 100) },
  ];
  const marks = pathMarks(track, identity, ship, wide, { start: 15, step: 60 });
  expect(marks.find(mark => mark.label === '00:01')?.x).toBe(119.5);
});

test('a loop back across earlier positions keeps marks and their labels clear', function () {
  const track: TrackPoint[] = [];
  const positions = [0, 50, 100, 155, 200, 101, 102, 49, 330];
  for (let i = 0; i < positions.length; i++) {
    track.push({ tick: i * 30 * ticksPerSecond, pos: vec(positions[i], 100) });
  }
  const marks = pathMarks(track, identity, ship, wide);
  expect(labels(marks)).toEqual(['00:01', '00:02', '00:04']);
  for (let i = 0; i < marks.length; i++) {
    for (let j = 0; j < i; j++) {
      const distance = Math.hypot(marks[i].x - marks[j].x, marks[i].y - marks[j].y);
      expect(distance).toBeGreaterThanOrEqual(DOT_SPACING_PX);
      if (marks[i].label && marks[j].label) {
        expect(distance).toBeGreaterThanOrEqual(LABEL_SPACING_PX);
      }
    }
  }
});

test('a parked ship stays clear, and time labels fit inside the plot', function () {
  const parked = line(900, 0);
  expect(pathMarks(parked, identity, ship, wide)).toEqual([]);
  const edge = { widthPx: 183, heightPx: 200 };
  const marks = pathMarks(line(180, 1), identity, ship, edge);
  expect(labels(marks)).not.toContain('00:03');
  for (const mark of marks) {
    expect(Math.hypot(mark.x - ship.x, mark.y - ship.y)).toBeGreaterThanOrEqual(SHIP_CLEARANCE_PX);
  }
});
