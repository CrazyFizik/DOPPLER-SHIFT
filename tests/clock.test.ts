import { expect, test } from 'vitest';
import { advanceClock, AdvanceFrameClock, createClock, DecisionClock, SIM_DT, WARP_LEVELS } from '../src/sim/clock';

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

test.each([
    [144, 60, 1], [144, 1, 1], [59, 60, 60], [59, 1, 60],
    [50, 60, 1], [60, 60, 1], [165, 1, 60], [240, 60, 1],
] as const)('at %i Hz and x%i the clock delivers %i steps/s on the correct frames', (fps, warp, rate) =>
{
    const clock = createClock();
    clock.warp = warp;
    let steps = 0;
    for (let frame = 1; frame <= fps; frame++)
    {
        steps += advanceClock(clock, 1 / fps, false, rate);
        // The frame number gives an independent deadline with integer products.
        expect(steps, `frame ${frame}`).toBe(Math.floor(frame * warp * rate / fps));
    }
});

test.each([
    [1, 3_600_123.4], [60, 3_600_123.4], [1, 172_800_000.2], [60, 172_800_000.2],
] as const)('fractional timestamps at %i steps/s from %f ms keep every 144 Hz deadline', (rate, start_ms) =>
{
    const clock = createClock();
    let previous_ms: number = start_ms;
    let steps = 0;
    for (let frame = 1; frame <= 144; frame++)
    {
        const now_ms = start_ms + frame * 1000 / 144;
        steps += AdvanceFrameClock(clock, previous_ms, now_ms, false, rate);
        previous_ms = now_ms;
        expect(steps, `frame ${frame}`).toBe(Math.floor(frame * 60 * rate / 144));
    }
});

test('switching from x60 to x1 and fine steps keeps the previous frame boundary', () =>
{
    const clock = createClock();
    let previous_ms = 0;
    const seconds = [];
    for (const [warp, rate] of [[1, 1], [60, 1], [1, 60]] as const)
    {
        clock.warp = warp;
        const start_ms = previous_ms;
        let steps = 0;
        for (let frame = 1; frame <= 144; frame++)
        {
            const now_ms = start_ms + frame * 1000 / 144;
            steps += AdvanceFrameClock(clock, previous_ms, now_ms, false, rate);
            previous_ms = now_ms;
        }
        seconds.push(steps / rate);
    }
    expect(seconds).toEqual([1, 60, 1]);
});

test('a partial x60 second keeps its timestamp precision after switching to x1', () =>
{
    const clock = createClock();
    const start_ms = 3_600_123.4;
    let previous_ms = start_ms;
    let steps = 0;
    // Five fast frames and 132 normal frames at 144 Hz total exactly 3 s.
    for (let frame = 1; frame <= 137; frame++)
    {
        clock.warp = frame <= 5 ? 60 : 1;
        const now_ms = start_ms + frame * 1000 / 144;
        steps += AdvanceFrameClock(clock, previous_ms, now_ms, false, 1);
        previous_ms = now_ms;
        const weightedFrames = 60 * Math.min(5, frame) + Math.max(0, frame - 5);
        expect(steps, `frame ${frame}`).toBe(Math.floor(weightedFrames / 144));
    }
});

test('equal 165 Hz frames still land on the last second of a full day at x60', () =>
{
    const clock = createClock();
    let steps = 0;
    for (let frame = 0; frame < 86_400 * 165; frame++)
    {
        steps += advanceClock(clock, 1 / 165, false, 1);
    }
    expect(steps).toBe(5_184_000);
});

test('uneven frame timestamps deliver the last fine step at the one-second boundary', () =>
{
    const clock = createClock();
    clock.warp = 1;
    let previous = 0;
    let steps = 0;
    for (const now of [110, 330, 475, 720, 930, 1000])
    {
        steps += advanceClock(clock, (now - previous) / 1000, false, 60);
        previous = now;
    }
    expect(steps).toBe(60);
});

test('a frame one nanosecond short still owes time, even after a step change', () =>
{
    const clock = createClock();
    const shortfall = 1e-9;
    expect(advanceClock(clock, 1 / 60 - shortfall, false, 1)).toBe(0);
    expect(advanceClock(clock, 0, false, 60)).toBe(59);
    expect(advanceClock(clock, shortfall, false, 60)).toBe(1);
});

test('one missing nanosecond of game time cannot complete a coarse step', () =>
{
    const clock = createClock();
    clock.warp = 1;
    for (let frame = 0; frame < 3; frame++)
    {
        expect(advanceClock(clock, 0.25, false, 1)).toBe(0);
    }
    expect(advanceClock(clock, 0.25 - 1e-9, false, 1)).toBe(0);
    expect(advanceClock(clock, 1e-9, false, 1)).toBe(1);
});

test('rounding a boundary preserves the small differences between successive frames', () =>
{
    const clock = createClock();
    let steps = 0;
    for (let frame = 0; frame < 10; frame++)
    {
        steps += advanceClock(clock, (1 - 1e-10) / 60, false, 1);
    }
    expect(steps).toBe(9);
    expect(advanceClock(clock, 1e-9 / 60, false, 1)).toBe(1);
});

test('repeated frames with no elapsed time cannot pay for an unfinished step', () =>
{
    const clock = createClock();
    const missing_s = 1e-12;
    expect(advanceClock(clock, (1 - missing_s) / 60, false, 1)).toBe(0);
    let steps = 0;
    for (let frame = 0; frame < 10_000; frame++)
    {
        steps += advanceClock(clock, 0, false, 1);
    }
    expect(steps).toBe(0);
    expect(advanceClock(clock, missing_s / 60, false, 1)).toBe(1);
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
