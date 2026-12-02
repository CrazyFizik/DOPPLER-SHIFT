import { expect, test } from 'vitest';
import { advanceClock, createClock, DecisionClock, SIM_DT, WARP_LEVELS } from '../src/sim/clock';

test('the available warp levels are x1 and x60, with x60 selected by default', () => {
  expect(WARP_LEVELS).toEqual([1, 60]);
  expect(createClock().warp).toBe(60);
  expect(SIM_DT).toBe(1 / 60);
});

test('one real second at x1 runs exactly 60 steps', () => {
  const c = createClock();
  c.warp = 1;
  let n = 0;
  for (let i = 0; i < 60; i++) n += advanceClock(c, 1 / 60, false);
  expect(n).toBe(60);
});

test('default warp runs 60 fixed steps at 60 fps and 120 at 30 fps', () => {
  const c = createClock();
  expect(advanceClock(c, 1 / 60, false)).toBe(60);
  expect(advanceClock(c, 1 / 30, false)).toBe(120);
});

test.each([30, 60, 144, 165])('at %i visible frames per second warp x60 delivers 3,600 fixed ticks', function (framesPerSecond) {
  const clock = createClock();
  let ticks = 0;
  for (let frame = 0; frame < framesPerSecond; frame++) {
    ticks += advanceClock(clock, 1 / framesPerSecond, false);
  }
  expect(ticks).toBe(3600);
  expect(advanceClock(clock, 60, true)).toBe(0);
  expect(advanceClock(clock, SIM_DT, false)).toBe(60);
});

test('hidden tab runs no steps and drops accumulated time', () => {
  const c = createClock();
  advanceClock(c, 0.01, false);
  expect(advanceClock(c, 5, true)).toBe(0);
  expect(c.accumulator).toBe(0);
});

test.each([[1, 15], [60, 900]] as const)('a long frame at x%i is clamped in real time to %i fixed steps', (warp, steps) => {
  const clock = createClock();
  clock.warp = warp;
  expect(advanceClock(clock, 10, false)).toBe(steps);
  expect(clock.accumulator).toBe(0);
});

test('switching the step keeps unspent game time and x60 needs only one 1 s step per frame at 60 fps', () => {
  const c = createClock();
  expect(advanceClock(c, SIM_DT / 2, false, 1)).toBe(0);
  expect(advanceClock(c, SIM_DT / 2, false, 60)).toBe(60);
  expect(advanceClock(c, SIM_DT, false, 1)).toBe(1);
  c.warp = 1;
  for (let frame = 0; frame < 59; frame++) expect(advanceClock(c, SIM_DT, false, 1)).toBe(0);
  expect(advanceClock(c, SIM_DT, false, 1)).toBe(1);
});

test('a slower step crosses a captain decision once without restarting its cadence', () => {
  const clock = new DecisionClock(5);
  expect(clock.advance(SIM_DT)).toBe(0);
  for (let i = 0; i < 5; i++) expect(clock.advance(1)).toBeUndefined();
  expect(clock.advance(1)).toBeCloseTo(5 + SIM_DT);
  for (let i = 0; i < 4; i++) expect(clock.advance(1)).toBeUndefined();
  expect(clock.advance(SIM_DT)).toBeCloseTo(10 + SIM_DT);
});
