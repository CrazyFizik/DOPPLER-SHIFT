// The screen samples individual reflectors. In the tactical path the strongest of a cell hides the rest.
import { expect, test } from 'vitest';
import type { DebrisField, Environment } from '../../src/sim/environment';
import { createRng } from '../../src/sim/rng';
import { SensorTuning } from '../../src/sim/sensors/SensorTuning';
import { eObjectKind, eRangeSensor } from '../../src/sim/sensors/enums';
import { ObservationBuffer } from '../../src/sim/sensors/ObservationBuffer';
import { RadarControls } from '../../src/sim/sensors/units/RadarControls';
import { RadarVideo } from '../../src/sim/sensors/radar/RadarVideo';
import { RadarEquation } from '../../src/sim/sensors/radar/RadarEquation';
import { SearchSweep } from '../../src/sim/sensors/radar/SearchSweep';
import { SearchRadar } from '../../src/sim/sensors/units/SearchRadar';
import type { IRadarPlot } from '../../src/sim/sensors/radar/RadarEcho';
import { Detection } from '../../src/sim/sensors/signals/Detection';
import { REFERENCE_RADAR } from '../fixtures/radar';
import { at } from '../fixtures/sensors';

const DEG = Math.PI / 180;
const own = at(1, 0, 0);
const open = (fields: DebrisField[] = []): Environment => ({ fields, objects: [], nextId: 2000 });

test.each([eObjectKind.Debris, eObjectKind.Ship])('three %s echoes paint independently inside a single CMS cell', kind =>
{
  const radar = { ...RadarControls.Create(0, REFERENCE_RADAR), on: true };
  const log = new ObservationBuffer(0);
  const pieces = [2, 3, 4].map(id => at(id, 0, 1_000, { kind, rcs: 30 }));
  const frame = RadarControls.Frame_s(radar);
  SearchRadar.Scan(radar, own, pieces, open(), 1, frame, createRng(5), log);
  expect(log.Looks.filter(l => l.Detected)).toHaveLength(1);
  const random = createRng(4);
  const raw = SearchSweep.Raw(radar, radar.sweep!, own, pieces, open(), 1, frame, random)
    .filter(p => p.objectId !== null);
  expect(raw.map(p => p.objectId)).toEqual(pieces.map(p => p.id));
  new RadarVideo().Record(radar, own.pos, raw, 1, random);
  expect(new Set(radar.afterglow.map(p => p.pos.x)).size).toBe(pieces.length);
});

test('approaching a fragment outside RANGE replaces its ambiguous echo with a direct return', () =>
{
  const radar = { ...RadarControls.Create(0, REFERENCE_RADAR), on: true, range_km: 2_000, mti: false };
  const frame = RadarControls.Frame_s(radar);
  const piece = at(2, 3_000, 0, { kind: eObjectKind.Debris, rcs: 30 });
  const random = createRng(5);
  function Sweep(x: number)
  {
    const sweep = SearchRadar.Advance(radar, frame);
    return SearchSweep.Raw(radar, sweep, at(1, x, 0), [piece], open(), 1, frame, random);
  }
  const distant = Sweep(0);
  expect(distant.some(p => p.objectId === piece.id)).toBe(false);
  const folded = distant.find(p => p.fold?.source === piece.id);
  expect(folded?.objectId).toBeNull();
  expect(folded?.range).toBeLessThan(radar.range_km);

  const near = Sweep(1_500);
  expect(near.some(p => p.fold?.source === piece.id)).toBe(false);
  expect(near.filter(p => p.objectId === piece.id)).toHaveLength(1);
});

test('independent display measurements include thermal error and one pulse and beam footprint', () =>
{
  const radar = { ...RadarControls.Create(0, REFERENCE_RADAR), on: true };
  const frame = RadarControls.Frame_s(radar);
  const sweep = SearchRadar.Advance(radar, frame);
  const target = at(2, 0, 10_000, { rcs: 1e5 });
  const draw = createRng(2);
  const echoes = [];
  for (let n = 0; n < 4000; n++)
  {
    const plot = SearchSweep.Raw(radar, sweep, own, [target], open(), 1, frame, draw).find(p => p.objectId === 2);
    if (plot) echoes.push({ plot, pos: RadarVideo.Paint(REFERENCE_RADAR, own.pos, plot, draw) });
  }
  expect(echoes.length).toBeGreaterThan(3500);
  const { plot } = echoes[0];
  const along = echoes.map(e => Math.hypot(e.pos.x, e.pos.y) - 10_000);
  const across = echoes.map(e => 10_000 * (Math.atan2(e.pos.y, e.pos.x) - Math.PI / 2));
  const alongSigma = Math.sqrt(plot.errAlong ** 2 + REFERENCE_RADAR.rangeResolution_km ** 2 / 12);
  const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
  const spread = (values: number[]) => Math.sqrt(mean(values.map((value) => value ** 2)));
  const T = Detection.Threshold(SensorTuning.radar.pfa);
  const arcVariance = mean(echoes.map(({ plot: p }) => (10_000 * REFERENCE_RADAR.beamWidth_deg * DEG) ** 2 *
    Math.log(Math.max(1, p.amplitude / T)) / (24 * Math.LN2)));
  const acrossSigma = Math.sqrt(plot.errCross ** 2 + arcVariance);
  expect(Math.hypot(mean(along), mean(across))).toBeLessThan(4 * Math.hypot(alongSigma, acrossSigma) / Math.sqrt(echoes.length));
  expect(spread(along) / alongSigma).toBeGreaterThan(0.9);
  expect(spread(along) / alongSigma).toBeLessThan(1.1);
  expect(spread(across) / acrossSigma).toBeGreaterThan(0.9);
  expect(spread(across) / acrossSigma).toBeLessThan(1.1);
});

test('a return shows in the arc its echo painted: a bright echo blooms over the beam, one at the threshold is a speck', () =>
{
  const T = Detection.Threshold(SensorTuning.radar.pfa);
  const plot = (amplitude: number) => ({ range: 2_400, amplitude }) as IRadarPlot;
  const widest = (amplitude: number) =>
  {
    const random = createRng(5);
    let most = 0;
    for (let n = 0; n < 2_000; n++) most = Math.max(most, Math.abs(RadarVideo.PaintedOffset(REFERENCE_RADAR, plot(amplitude), random).across));
    return most;
  };
  const beam = 2_400 * REFERENCE_RADAR.beamWidth_deg * DEG;
  // At 2T the echo paints the two-way 3 dB width, θ_B / √2 in all.
  expect(2 * widest(2 * T) / (beam / Math.SQRT2)).toBeCloseTo(1, 2);
  expect(widest(T)).toBe(0);
  expect(widest(1_000 * T)).toBeGreaterThan(widest(10 * T));
  expect(widest(1_000 * T)).toBeGreaterThan(beam);
});

test('the painted arc keeps its distance across a wide beam', () =>
{
  const wide = { ...REFERENCE_RADAR, beamWidth_deg: 12.6 };
  const antenna = { x: 500, y: -200 };
  const plot = { kind: eRangeSensor.Radar, pos: { x: antenna.x, y: antenna.y + 8_000 }, bearing: 90 * DEG, range: 8_000,
    amplitude: 100 * Detection.Threshold(SensorTuning.radar.pfa), errAlong: 0, errCross: 0 } as IRadarPlot;
  const draw = createRng(6);
  let widest = 0;
  for (let n = 0; n < 500; n++)
  {
    const dot = RadarVideo.Paint(wide, antenna, plot, draw);
    const [x, y] = [dot.x - antenna.x, dot.y - antenna.y];
    expect(Math.abs(Math.hypot(x, y) - 8_000)).toBeLessThanOrEqual(wide.rangeResolution_km / 2 + 1e-6);
    widest = Math.max(widest, Math.abs(Math.atan2(x, y)) / DEG);
  }
  expect(widest).toBeGreaterThan(10);
});

/** Every false return the display draws over `seconds` of search. */
function falseReturns(env: Environment, others: ReturnType<typeof at>[], seconds: number): { x: number; y: number }[]
{
  const radar = { ...RadarControls.Create(0, REFERENCE_RADAR), on: true };
  const draw = createRng(4);
  const out: { x: number; y: number }[] = [];
  for (let s = 0; s < seconds; s++)
  {
    const sweep = SearchRadar.Advance(radar, 1);
    for (const plot of SearchSweep.Raw(radar, sweep, own, others, env, 1, 1, draw))
      if (plot.objectId === null) out.push(RadarVideo.Paint(radar.spec, own.pos, plot, draw));
  }
  return out;
}

test('clutter returns stay inside their field, at the field\'s rate', () =>
{
  const field: DebrisField = { center: { x: 20_000, y: 5_000 }, radius_km: 1_500, vel: { x: 0, y: 0 }, clutterPerFrame: 25 };
  const returns = falseReturns(open([field]), [], 3_600);
  // A clutter return reads off its place by a threshold plot's error: a few tens of km across at this range.
  const inField = returns.filter((pos) => Math.hypot(pos.x - field.center.x, pos.y - field.center.y) <= field.radius_km + 200);
  const t = SensorTuning.radar;
  const thermal = t.cells * t.pfa * 3_600 / t.scan_s;
  expect(Math.abs(inField.length - 25 * 3_600 / t.scan_s)).toBeLessThan(4 * Math.sqrt(25 * 3_600 / t.scan_s));
  // Outside it, thermal noise alone.
  expect(returns.length - inField.length).toBeLessThan(thermal + 4 * Math.sqrt(thermal));
});

test('sidelobes fill the swept arc while a saturated jammer remains outside the main beam', () =>
{
  const radar = { ...RadarControls.Create(0, REFERENCE_RADAR), on: true, range_km: 12_000 };
  const own = at(1, 0, 0);
  const jammer = at(3, -2_000, 0, { jammer: 0.0005, rcs: 0 });
  const dt = RadarControls.Frame_s(radar) / 4;
  const sweep = { ...SearchRadar.Advance(radar, dt), from: -Math.PI / 4 };
  const raw = SearchSweep.Raw(radar, sweep, own, [jammer], open(), 1, dt, createRng(3));
  expect(raw.length).toBeGreaterThan(10);
  expect(raw.every(p => p.objectId === null && Math.abs(p.bearing) < Math.PI / 3)).toBe(true);
  expect(SearchSweep.Receive(radar, sweep, own, [jammer], open(), 1, createRng(3))).toEqual([]);
  expect(SearchSweep.Raw(radar, sweep, own, [], open(), 1, dt, createRng(3))).toHaveLength(0);
});

test('a distant jammer paints a strobe across its range cells before its sidelobes fill the sweep', () =>
{
  const jammer = at(3, 0, -30_000, { jammer: 0.00005 });
  const returns = falseReturns(open(), [jammer], 3_600);
  const onBearing = returns.filter((pos) => Math.abs(Math.atan2(pos.y, pos.x) + Math.PI / 2) < REFERENCE_RADAR.beamWidth_deg * DEG);
  const loss = RadarEquation.JamToNoise(REFERENCE_RADAR, 30_000, jammer.jammer);
  const probability = Math.exp(-Detection.Threshold(SensorTuning.radar.pfa) / (1 + loss));
  const radar = RadarControls.Create(0, REFERENCE_RADAR);
  const expected = probability * SensorTuning.jamming.cellsPerBeam * radar.range_km / SensorTuning.radar.maxRange_km
    * 3_600 / RadarControls.Frame_s(radar);
  expect(Math.abs(onBearing.length - expected)).toBeLessThan(4 * Math.sqrt(expected));
  expect(onBearing.length).toBeGreaterThan(returns.length - onBearing.length);
  const ranges = onBearing.map((pos) => Math.hypot(pos.x, pos.y));
  expect(Math.min(...ranges)).toBeLessThan(10_000);
  expect(Math.max(...ranges)).toBeGreaterThan(45_000);
});
