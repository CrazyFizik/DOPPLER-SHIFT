import { expect, test } from 'vitest';
import { GhostReference } from '../../fixtures/GhostReference';
import { createRng } from '../../../src/sim/rng';
import { GateEvidence } from '../../../src/sim/sensors/picture/GateEvidence';
import { ErrorProcess } from '../../../src/sim/sensors/picture/ErrorProcess';
import { SENSOR_TUNING } from '../../../src/sim/sensors/tuning';

const CONFIRM_BOUND = GateEvidence.ConfirmBound;
const DROP_BOUND = GateEvidence.DropBound;

const Q = 1e-8;
const LOOK = { Along_km: 2, Cross_km: 50 };

/** A process looked at every `dt` seconds `n` times; the cross-axis error after each look. */
function run(n: number, dt: number, seed = 1): { errors: number[]; process: ErrorProcess }
{
  const process = new ErrorProcess(createRng(seed), 0);
  const errors: number[] = [];
  for (let k = 1; k <= n; k++)
  {
    process.Measure(k * dt, Q, LOOK, 0.05);
    errors.push(process.PositionError().Cross_km);
  }
  return { errors, process };
}

test('across contacts the settled error has the filter\'s variance: each settles at its own draw times sigma', () =>
{
  let sum = 0;
  let variance = 0;
  for (let seed = 1; seed <= 2_000; seed++)
  {
    const { errors, process } = run(2_000, 10, seed);
    sum += errors[errors.length - 1] ** 2;
    variance = process.PositionVariance.Cross;
  }
  expect(Math.abs(sum / 2_000 / variance - 1)).toBeLessThan(0.1);
});

test('the estimate does not jitter: it converges without a step back, by a hundredth of a sigma a look once settled', () =>
{
  for (const seed of [7, 8, 9])
  {
    const { errors, process } = run(400, 10, seed);
    const sigma = Math.sqrt(process.PositionVariance.Cross);
    const steps = errors.slice(1).map((e, k) => e - errors[k]);
    for (let k = 300; k < steps.length; k++) expect(Math.abs(steps[k])).toBeLessThan(0.01 * sigma);
    // No high-frequency motion: past the first looks, consecutive steps never reverse.
    let reversals = 0;
    for (let k = 10; k < steps.length; k++) if (steps[k] * steps[k - 1] < 0) reversals++;
    expect(reversals).toBeLessThanOrEqual(2);
  }
});

test('a burn carried into the error is corrected back to the plateau by the looks, with lag', () =>
{
  const { errors, process } = run(400, 10, 9);
  const plateau = errors[errors.length - 1];
  const p = process.PositionError();
  const v = process.VelocityError();
  // The source changed velocity by 0.5 km/s across the line ten seconds ago.
  process.Carry({ Along_km: p.Along_km, Cross_km: p.Cross_km - 5 }, { Along_kms: v.Along_kms, Cross_kms: v.Cross_kms - 0.5 });
  let error = 0;
  for (let k = 1; k <= 2_000; k++)
  {
    process.Measure(4_000 + k * 10, Q, LOOK, 0.05);
    error = process.PositionError().Cross_km;
    if (k === 1) expect(Math.abs(error - plateau)).toBeGreaterThan(1);
  }
  expect(error).toBeCloseTo(plateau, 0);
});

test('between looks the error moves only along its velocity error; a look moves it by the gain', () =>
{
  const process = new ErrorProcess(createRng(5), 0);
  for (let k = 1; k <= 20; k++) process.Measure(k * 10, Q, LOOK, 0.05);
  const p0 = process.PositionError();
  const v0 = process.VelocityError();
  process.Predict(260, Q);
  const p1 = process.PositionError();
  expect(p1.Cross_km).toBeCloseTo(p0.Cross_km + 60 * v0.Cross_kms, 9);
  expect(p1.Along_km).toBeCloseTo(p0.Along_km + 60 * v0.Along_kms, 9);
  expect(process.VelocityError()).toEqual(v0);
  // A look moves the error by its gain toward the plateau, far less than one look's error.
  const before = process.PositionError().Cross_km;
  process.Measure(270, Q, LOOK, 0.05);
  expect(Math.abs(process.PositionError().Cross_km - before)).toBeLessThan(LOOK.Cross_km);
});

test('the first fix\'s offset is that plot\'s own error per axis, and the first fix shows it once', () =>
{
  const process = new ErrorProcess(createRng(3), 0);
  const first = { Along_km: 0.5, Cross_km: 30 };
  process.RollOffset(first);
  process.Measure(0, Q, first, null);
  expect(process.OffsetSigmaAlong).toBeCloseTo(first.Along_km, 9);
  expect(process.OffsetSigmaCross).toBeCloseTo(first.Cross_km, 9);
  // The estimate stands where the first plot put it: its whole error is the offset.
  expect(process.PositionError().Along_km).toBeCloseTo(process.Offset().Along_km, 9);
  expect(process.PositionError().Cross_km).toBeCloseTo(process.Offset().Cross_km, 9);
  // Shown once, not as the offset plus the same plot's error in the filter.
  const shown = process.PredictedVariance(0, 0);
  expect(shown.Along).toBeCloseTo(first.Along_km ** 2, 6);
  expect(shown.Cross).toBeCloseTo(first.Cross_km ** 2, 6);
});

test('while looks hold it, the error is the offset; looks refine it on both axes alike down to the sensor\'s accuracy', () =>
{
  const t = SENSOR_TUNING.tracker;
  const process = new ErrorProcess(createRng(3), 0);
  const look = { Along_km: 0.5, Cross_km: 30 };
  process.RollOffset(look);
  const snr = 30;
  const refinement = 0.016;
  const accuracy = 1;
  for (let k = 0; k < 50; k++)
  {
    process.Measure(k * t.biasLook_s, Q, look, null);
    process.Refine(k * t.biasLook_s, snr, refinement, accuracy);
  }
  const w = snr / (snr + t.biasSnrHalf);
  const total = Math.max(accuracy, Math.hypot(look.Along_km, look.Cross_km) * Math.exp(-50 * w * refinement));
  expect(Math.hypot(process.OffsetSigmaAlong, process.OffsetSigmaCross)).toBeCloseTo(total, 6);
  expect(process.OffsetSigmaCross / process.OffsetSigmaAlong).toBeCloseTo(look.Cross_km / look.Along_km, 6);
  // No plot adds noise of its own beyond the first: the shown error is the offset.
  const shown = process.PredictedVariance(49 * t.biasLook_s, 0);
  expect(Math.sqrt(shown.Cross)).toBeCloseTo(process.OffsetSigmaCross, 3);
  expect(Math.abs(process.PositionError().Cross_km - process.Offset().Cross_km)).toBeLessThan(1e-6);
});

test('looks shrink the velocity error; time with no looks grows the position error by it alone', () =>
{
  const { process } = run(30, 16);
  expect(process.VelocitySigma).toBeLessThan(SENSOR_TUNING.tracker.initialVelocitySigma_kms / 4);
  const p0 = process.PositionSigma(0);
  const p = process.PositionSigma(600);
  expect(p).toBeGreaterThan(p0);
  // No process noise in the coast: bounded by σ_p + t σ_v.
  expect(p).toBeLessThanOrEqual(p0 + 600 * process.VelocitySigma + 1e-9);
});

test('a look\'s correction settles over the revisit: the estimate and its sigma have no step, and the look is in by the next', () =>
{
  const revisit = 16;
  const process = new ErrorProcess(createRng(9), 0);
  process.Measure(0, Q, LOOK, null, undefined, revisit);
  // What the estimate shows: the error the last look left plus what of its correction is still to come.
  const shown = (time: number): number => process.PositionError().Cross_km + process.Settling(time).Cross_km;
  for (let k = 1; k <= 40; k++)
  {
    const time = k * revisit;
    process.Predict(time, Q);
    const before = shown(time);
    const sigmaBefore = process.AxisSigma(0).Cross;
    // The contact carries the shown error in, as it stands against its source.
    process.Carry({ Along_km: process.PositionError().Along_km + process.Settling(time).Along_km, Cross_km: before },
      { Along_kms: process.VelocityError().Along_kms, Cross_kms: process.VelocityError().Cross_kms + process.Settling(time).Cross_kms });
    process.Measure(time, Q, LOOK, null, undefined, revisit);
    expect(Math.abs(shown(time) - before)).toBeLessThan(1e-9);
    expect(process.AxisSigma(0).Cross).toBeCloseTo(sigmaBefore, 9);
    // One revisit on, the share still to come is gone: only its velocity part's carry remains.
    const settled = process.Settling(time + revisit);
    expect(settled.Cross_kms).toBe(0);
  }
});

test('the velocity error stays its own draw times sigma as looks shrink sigma: across contacts its variance is the filter\'s', () =>
{
  // Position-only looks on a source at rest: the velocity sigma shrinks look by look. The realised
  // velocity error must keep its one draw times the posterior sigma, not lag behind a plateau that
  // falls faster (that inflated it toward (1 + √ρ) of its draw).
  const ratios: number[] = [];
  for (let seed = 1; seed <= 400; seed++)
  {
    const process = new ErrorProcess(createRng(seed), 0);
    for (let k = 1; k <= 30; k++)
    {
      // As a contact does: the estimate's error as it stands, its correction still settling, is carried in.
      process.Predict(k * 10, 0);
      const position = process.PositionError();
      const velocity = process.VelocityError();
      const settling = process.Settling(k * 10);
      process.Carry({ Along_km: position.Along_km + settling.Along_km, Cross_km: position.Cross_km + settling.Cross_km },
        { Along_kms: velocity.Along_kms + settling.Along_kms, Cross_kms: velocity.Cross_kms + settling.Cross_kms });
      process.Measure(k * 10, 0, LOOK, null, SENSOR_TUNING.tracker.initialVelocitySigma_kms, 10);
    }
    const cross = (process as unknown as { _cross: { vv: number } })._cross.vv;
    ratios.push(process.VelocityError().Cross_kms / Math.sqrt(cross));
  }
  const variance = ratios.reduce((sum, r) => sum + r * r, 0) / ratios.length;
  expect(variance).toBeGreaterThan(0.8);
  expect(variance).toBeLessThan(1.25);
});

test('a bearing look between ranges does not stop the range\'s correction: the along estimate arrives as if it had not come', () =>
{
  // Ranged looks every 72 s settle over the revisit. A burn the contact carried in moves the along
  // error 5 km; the next range corrects it over the next 72 s. A bearing one second later measures
  // only across: the along estimate must still arrive where the range put it.
  const RANGE = { Along_km: 0.2, Cross_km: 3 };
  const BEARING = { Along_km: Infinity, Cross_km: 3 };
  const carry = (process: ErrorProcess, time: number, alongShift = 0): void =>
  {
    process.Predict(time, 0);
    const position = process.PositionError();
    const velocity = process.VelocityError();
    const settling = process.Settling(time);
    process.Carry({ Along_km: position.Along_km + settling.Along_km + alongShift, Cross_km: position.Cross_km + settling.Cross_km },
      { Along_kms: velocity.Along_kms + settling.Along_kms, Cross_kms: velocity.Cross_kms + settling.Cross_kms });
  };
  const along = (withBearing: boolean): number =>
  {
    const process = new ErrorProcess(createRng(5), 0);
    for (let k = 0; k < 10; k++)
    {
      carry(process, k * 72);
      process.Measure(k * 72, 0, RANGE, null, 2, 72);
    }
    carry(process, 720, 5);
    process.Measure(720, 0, RANGE, null, 2, 72);
    if (withBearing)
    {
      carry(process, 721);
      process.Measure(721, 0, BEARING, null, 2, 1);
    }
    process.Predict(792, 0);
    return process.PositionError().Along_km + process.Settling(792).Along_km;
  };
  expect(Math.abs(along(false))).toBeLessThan(4);
  expect(along(true)).toBeCloseTo(along(false), 6);
});

/** Two cross-range fixes of a coasting contact. Sample the settling mark and final estimate. */
function crossFix(...looks: [time: number, sigma: number, revisit: number][])
{
    const process = new ErrorProcess(createRng(5), 0);
    process.Measure(0, 0, { Along_km: Infinity, Cross_km: 9 }, null, 2, 10);
    for (const [time, cross, revisit] of looks)
    {
        process.Predict(time, 0);
        const pending = process.Settling(time);
        process.Carry({ Along_km: 0, Cross_km: process.PositionError().Cross_km + pending.Cross_km },
            { Along_kms: 0, Cross_kms: process.VelocityError().Cross_kms + pending.Cross_kms });
        process.Measure(time, 0, { Along_km: Infinity, Cross_km: cross }, null, 2, revisit);
    }
    process.Predict(11, 0);
    const settling = process.AxisSigma(0).Cross;
    process.Predict(20, 0);
    return {
        settling,
        sigma: process.AxisSigma(0).Cross,
        velocity: Math.abs(process.VelocityError().Cross_kms + process.Settling(20).Cross_kms),
    };
}

test.each([0, 1])('a coarse bearing %i s after a precise fix preserves the fix while it settles', delay =>
{
    const radar = crossFix([10, 2, 10]);
    const fused = crossFix([10, 2, 10], [10 + delay, 130, 1]);
    expect(fused.sigma).toBeLessThan(radar.sigma);
    expect(fused.velocity).toBeLessThan(radar.velocity);
    expect(fused.settling).toBeCloseTo(radar.settling, 2);
});

test('the order of simultaneous fixes does not change their precision or settling time', () =>
{
    const fused = crossFix([10, 2, 10], [10, 130, 1]);
    const reversed = crossFix([10, 130, 1], [10, 2, 10]);
    expect(reversed.settling).toBeCloseTo(fused.settling, 9);
    expect(reversed.velocity).toBeCloseTo(fused.velocity, 9);
    expect(reversed.sigma).toBeCloseTo(fused.sigma, 9);
});

test('an ineffective refinement cannot spend the interval of a simultaneous useful one', () =>
{
  const run = (noop: boolean) => {
    const process = new ErrorProcess(createRng(5), 0);
    process.RollOffset({ Along_km: 3, Cross_km: 4 });
    if (noop) process.Refine(1, 10, 1, 6);
    process.Refine(1, 10, 1, 1);
    return Math.hypot(process.OffsetSigmaAlong, process.OffsetSigmaCross);
  };
  expect(run(false)).toBeLessThan(5);
  expect(run(true)).toBe(run(false));
});

test('neighbouring scores on opposite sides of a decision boundary have distinct cache entries', () =>
{
  for (const sign of [-1, 1, -1])
  {
    const chance = GhostReference.Walk(0, CONFIRM_BOUND + sign * 1e-6, -20, 0.5, 0.5);
    expect(chance).toBe(sign > 0 ? 0.5 : 0.25);
  }
});

test('memoized vectors are private and later stages disambiguate identical first stages', () =>
{
  const up = [CONFIRM_BOUND * 0.6, CONFIRM_BOUND * 0.6];
  const read = () => GhostReference.Walk(0, up, -100, 0, 0.5);
  expect(read()).toBe(0.25);
  up[1] = -1;
  expect(read()).toBe(0);
  up.pop();
  expect(read()).toBe(0.25);
});

test('the compact probability walk sums paths with the same hit count and last result', () =>
{
  // Enumerate a small finite tree independently. The third hit always terminates the walk.
  const gain = [2, 4, CONFIRM_BOUND - DROP_BOUND + 1];
  const fresh = [0.1, 0.3, 0.2];
  const persistent = [0.6, 0.4, 0.8];
  const miss = -2;
  function enumerate(score: number, hits: number, lastHit: boolean): number {
    if (score >= CONFIRM_BOUND) return 1;
    if (!lastHit && score <= DROP_BOUND) return 0;
    const p = (lastHit ? persistent : fresh)[hits];
    return p * enumerate(score + gain[hits], hits + 1, true)
      + (1 - p) * enumerate(score + miss, hits, false);
  }
  for (const start of [0, 1, -1]) {
    const expected = enumerate(start, 0, true);
    expect(GhostReference.Walk(start, gain, miss, fresh, persistent)).toBeCloseTo(expected, 12);
  }
});
