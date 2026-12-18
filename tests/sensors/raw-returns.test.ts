// Raw returns: the radar display's echoes are drawn around the
// contacts' estimates with each look's noise, and its false returns from the false-plot laws.
import { expect, test } from 'vitest';
import type { DebrisField, Environment } from '../../src/sim/environment';
import { createRng } from '../../src/sim/rng';
import { SENSOR_TUNING } from '../../src/sim/sensors/tuning';
import { LookLog } from '../../src/sim/sensors/Look';
import { createRadar, paintedOffset, rawReturns, searchFalseLaws, stepRadar, type RadarPlot } from '../../src/sim/sensors/radar';
import { thresholdFor } from '../../src/sim/sensors/signature';
import { REFERENCE_RADAR } from '../fixtures/radar';
import { at } from '../fixtures/sensors';
import { fix, frame, point } from './contacts/sample-looks';

const DEG = Math.PI / 180;
const own = at(1, 0, 0);
const open = (fields: DebrisField[] = []): Environment => ({ fields, objects: [], nextId: 2000 });

test('one shared search dot stays one dot when its contributors and a directed update reach the same pass', () =>
{
  const log = frame(10);
  const state = point(3000);
  fix(log, 2, state);
  const paint = () => rawReturns(REFERENCE_RADAR, log.Looks, () => state.pos, [], createRng(2));
  const first = paint();
  expect(first).toHaveLength(1);
  log.Absorbed(log.Looks[0].Plot!, 3, 12);
  fix(log, 2, state, { lock: true });
  expect(log.Looks).toHaveLength(3);
  expect(paint()).toEqual(first);
});

test('an echo is drawn around its contact\'s estimate with the look\'s own noise along and across the line of sight', () =>
{
  const radar = { ...createRadar(0, REFERENCE_RADAR), on: true };
  const random = createRng(1);
  const target = at(2, 0, 10_000, { rcs: 1e5 });
  const log = new LookLog(0);
  for (let k = 0; k < 400 && !log.Looks.some((look) => look.Detected); k++) stepRadar(radar, own, [target], open(), 1, 1, random, log);
  const look = log.Looks.find((entry) => entry.Detected && entry.Source === 2)!;
  const plot = look.Plot as RadarPlot;
  const estimate = { x: 300, y: 10_200 };
  const draw = createRng(2);
  const echoes = Array.from({ length: 4_000 }, () => rawReturns(REFERENCE_RADAR, [look], () => estimate, [], draw)[0]);
  const mean = echoes.reduce((sum, echo) => ({ x: sum.x + echo.x / echoes.length, y: sum.y + echo.y / echoes.length }), { x: 0, y: 0 });
  // The line of sight is +y: range on y, bearing on x. Each return is the centroid's error plus a
  // uniform place in the painted cell: one pulse in range, ±half across.
  const spread = (axis: 'x' | 'y') => Math.sqrt(echoes.reduce((sum, echo) => sum + (echo[axis] - estimate[axis]) ** 2, 0) / echoes.length);
  const T = thresholdFor(SENSOR_TUNING.radar.pfa);
  const half = plot.range * REFERENCE_RADAR.beamWidth_deg * DEG * Math.sqrt(Math.log(plot.amplitude / T) / (8 * Math.LN2));
  const alongSigma = Math.sqrt(plot.errAlong ** 2 + REFERENCE_RADAR.rangeResolution_km ** 2 / 12);
  const acrossSigma = Math.sqrt(plot.errCross ** 2 + half ** 2 / 3);
  expect(Math.hypot(mean.x - estimate.x, mean.y - estimate.y)).toBeLessThan(4 * Math.hypot(alongSigma, acrossSigma) / Math.sqrt(echoes.length));
  expect(spread('y') / alongSigma).toBeGreaterThan(0.9);
  expect(spread('y') / alongSigma).toBeLessThan(1.1);
  expect(spread('x') / acrossSigma).toBeGreaterThan(0.9);
  expect(spread('x') / acrossSigma).toBeLessThan(1.1);
});

test('a return shows in the arc its echo painted: a bright echo blooms over the beam, one at the threshold is a speck', () =>
{
  const T = thresholdFor(SENSOR_TUNING.radar.pfa);
  const plot = (amplitude: number) => ({ range: 2_400, amplitude }) as RadarPlot;
  const widest = (amplitude: number) =>
  {
    const random = createRng(5);
    let most = 0;
    for (let n = 0; n < 2_000; n++) most = Math.max(most, Math.abs(paintedOffset(REFERENCE_RADAR, plot(amplitude), random).across));
    return most;
  };
  const beam = 2_400 * REFERENCE_RADAR.beamWidth_deg * DEG;
  // At 2T the echo paints the two-way 3 dB width, θ_B / √2 in all.
  expect(2 * widest(2 * T) / (beam / Math.SQRT2)).toBeCloseTo(1, 2);
  expect(widest(T)).toBe(0);
  expect(widest(1_000 * T)).toBeGreaterThan(widest(10 * T));
  expect(widest(1_000 * T)).toBeGreaterThan(beam);
});

/** Every false return the display draws over `seconds` of search. */
function falseReturns(env: Environment, others: ReturnType<typeof at>[], seconds: number): { x: number; y: number }[]
{
  const radar = { ...createRadar(0, REFERENCE_RADAR), on: true };
  const random = createRng(3);
  const draw = createRng(4);
  const out: { x: number; y: number }[] = [];
  for (let s = 0; s < seconds; s++)
  {
    stepRadar(radar, own, others, env, 1, 1, random);
    out.push(...rawReturns(REFERENCE_RADAR, [], () => null, searchFalseLaws(radar, own, others, env, 1, random), draw));
  }
  return out;
}

test('clutter returns stay inside their field, at the field\'s rate', () =>
{
  const field: DebrisField = { center: { x: 20_000, y: 5_000 }, radius_km: 1_500, vel: { x: 0, y: 0 }, clutterPerFrame: 25 };
  const returns = falseReturns(open([field]), [], 3_600);
  // A clutter return reads off its place by a threshold plot's error: a few tens of km across at this range.
  const inField = returns.filter((pos) => Math.hypot(pos.x - field.center.x, pos.y - field.center.y) <= field.radius_km + 200);
  const t = SENSOR_TUNING.radar;
  const thermal = t.cells * t.pfa * 3_600 / t.scan_s;
  expect(Math.abs(inField.length - 25 * 3_600 / t.scan_s)).toBeLessThan(4 * Math.sqrt(25 * 3_600 / t.scan_s));
  // Outside it, thermal noise alone.
  expect(returns.length - inField.length).toBeLessThan(thermal + 4 * Math.sqrt(thermal));
});

test('a jammer\'s strobe fills its bearing out to RANGE', () =>
{
  const jammer = at(3, 0, -30_000, { jammer: 1 });
  const returns = falseReturns(open(), [jammer], 3_600);
  const onBearing = returns.filter((pos) => Math.abs(Math.atan2(pos.y, pos.x) + Math.PI / 2) < REFERENCE_RADAR.beamWidth_deg * DEG);
  expect(onBearing.length).toBeGreaterThan(0.9 * returns.length);
  const ranges = onBearing.map((pos) => Math.hypot(pos.x, pos.y));
  expect(Math.min(...ranges)).toBeLessThan(10_000);
  expect(Math.max(...ranges)).toBeGreaterThan(45_000);
});
