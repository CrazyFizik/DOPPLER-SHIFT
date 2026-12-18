import { expect, test } from 'vitest';
import { PublishedError } from '../../../src/sim/sensors/picture/PublishedError';
import { SENSOR_TUNING } from '../../../src/sim/sensors/tuning';

const TAU = SENSOR_TUNING.tracker.publishTau_s;

test('a new estimate shows the filter\'s value', () =>
{
  const shown = new PublishedError();
  expect(shown.Publish(250, 10, 0.1)).toBe(250);
});

test('a falling error converges exponentially in logarithmic units, never faster than the lag', () =>
{
  const shown = new PublishedError();
  shown.Publish(300, 0, 0.1);
  let last = 300;
  for (let t = 1; t <= 600; t++)
  {
    const value = shown.Publish(0.5, t, 0.1);
    expect(last / value).toBeLessThan(Math.exp(Math.log(300 / 0.5) / TAU) * 1.0001);
    last = value;
  }
  // After τ the logarithmic distance has shrunk by e.
  const probe = new PublishedError();
  probe.Publish(300, 0, 0.1);
  const after = probe.Publish(0.5, TAU, 0.1);
  expect(Math.log(after / 0.5)).toBeCloseTo(Math.log(300 / 0.5) / Math.E, 6);
});

test('an error that jumps from look to look is shown as a steady value between the extremes', () =>
{
  const shown = new PublishedError();
  let value = 0;
  for (let t = 0; t < 2_000; t++) value = shown.Publish(t % 2 === 0 ? 45 : 0.5, t, 0.1);
  expect(value).toBeGreaterThan(3);
  expect(value).toBeLessThan(6);
});

test('several calls at one time blend from the earlier time, so the order of the calls cannot matter', () =>
{
  const a = new PublishedError();
  a.Publish(100, 0, 0.1);
  a.Publish(1, 1, 0.1);
  const b = new PublishedError();
  b.Publish(100, 0, 0.1);
  expect(a.Publish(10, 1, 0.1)).toBe(b.Publish(10, 1, 0.1));
});

test('an exact fix shows at once; once the reports stop the error grows from the floor', () =>
{
  const shown = new PublishedError();
  shown.Publish(80, 0, 0.1);
  expect(shown.Publish(0, 1, 0.1)).toBe(0);
  const next = shown.Publish(50, 2, 0.1);
  expect(next).toBeGreaterThan(0.1);
  expect(next).toBeLessThan(0.2);
});

test('a reset starts again from the filter', () =>
{
  const shown = new PublishedError();
  shown.Publish(80, 0, 0.1);
  shown.Reset();
  expect(shown.Publish(0.02, 1, 1e-4)).toBe(0.02);
});

test('subsecond readings between the same observations do not bias the next whole second', () =>
{
  const coarse = new PublishedError();
  const fine = new PublishedError();
  const raw = (time: number) => time === 0 ? 0 : time < 30 ? 0.5 * time ** 1.5 : 1;
  for (let tick = 0; tick <= 60 * 60; tick++)
  {
    const time = tick / 60;
    const shown = fine.Publish(raw(time), time, 0.1);
    if (tick % 60 === 0) expect(shown).toBe(coarse.Publish(raw(time), time, 0.1));
  }
});
