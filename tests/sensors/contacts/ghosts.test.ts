// Images of real echoes: folded over the display's range and reflected off large bodies.
import { expect, test } from 'vitest';
import type { DebrisField, Environment, SpaceObject } from '../../../src/sim/environment';
import { createRng } from '../../../src/sim/rng';
import { eObjectKind } from '../../../src/sim/sensors/enums';
import { ObservationBuffer } from '../../../src/sim/sensors/ObservationBuffer';
import type { IBearingPlot } from '../../../src/sim/sensors/Observation';
import type { IRadarPlot } from '../../../src/sim/sensors/radar/RadarEcho';
import type { ISignature } from '../../../src/sim/sensors/signals/Signature';
import { SensorTuning } from '../../../src/sim/sensors/SensorTuning';
import { EsmReceiver } from '../../../src/sim/sensors/units/EsmReceiver';
import { Irst } from '../../../src/sim/sensors/units/Irst';
import { RadarControls } from '../../../src/sim/sensors/units/RadarControls';
import { SearchRadar } from '../../../src/sim/sensors/units/SearchRadar';
import { REFERENCE_RADAR } from '../../fixtures/radar';
import { at, searching } from '../../fixtures/sensors';

const DEG = Math.PI / 180;
const open = (objects: SpaceObject[] = [], fields: DebrisField[] = []): Environment => ({ fields, objects, nextId: 2000 });
const own = at(1, 0, 0);

/** Every look the search radar logs over `frames` frames, ghost echoes included. */
function frames(targets: ISignature[], env: Environment, count: number, range_km: number, mti = false): ObservationBuffer['Looks']
{
  const radar = { ...RadarControls.Create(0, REFERENCE_RADAR), on: true, range_km, mti };
  const log = new ObservationBuffer(0);
  const random = createRng(1);
  const ghosts = createRng(2);
  for (let k = 0; k < count; k++) SearchRadar.Scan(radar, own, targets, env, 1, RadarControls.Frame_s(radar), random, log, ghosts);
  return log.Looks;
}

test('a bright echo beyond RANGE folds to R − n c / (2 PRF) on its own bearing', () =>
{
  const range = 20_000;
  const target = at(2, 25_000 * Math.cos(0.3), 25_000 * Math.sin(0.3), { rcs: 1e6 });
  const looks = frames([target], open(), 400, range);
  expect(looks.filter((look) => look.Source === 2)).toEqual([]);
  const folds = looks.filter((look) => (look.Plot as IRadarPlot | null)?.ghost === 'fold:2');
  expect(folds.length).toBeGreaterThan(100);
  const mean = folds.reduce((sum, look) => sum + look.Range_km!, 0) / folds.length;
  expect(mean).toBeCloseTo(25_000 - range, -1);
  for (const look of folds) expect(Math.abs(look.Bearing - 0.3)).toBeLessThan(2 * DEG);
});

test('a multipath ghost reads on the body\'s bearing at the extra delay, and only while the source is near the body', () =>
{
  const body: SpaceObject = { id: 900, kind: eObjectKind.Asteroid, pos: { x: 10_000, y: 0 }, vel: { x: 0, y: 0 }, rcs: 1e10, ir: 0, radius_km: 50 };
  const ghostsOf = (target: ISignature) => frames([target], open([body]), 400, 20_000)
    .filter((look) => (look.Plot as IRadarPlot | null)?.ghost === 'path:2:900');
  const near = at(2, 10_000, 200, { rcs: 256 });
  const ghosts = ghostsOf(near);
  expect(ghosts.length).toBeGreaterThan(50);
  const range = Math.hypot(10_000, 200);
  const extra = (range + 200 + 10_000) / 2;
  const mean = ghosts.reduce((sum, look) => sum + look.Range_km!, 0) / ghosts.length;
  expect(mean).toBeCloseTo(extra, -1);
  for (const look of ghosts) expect(Math.abs(look.Bearing)).toBeLessThan(2 * DEG);
  // Far from the body the reflected path is too weak: the ghost is gone.
  expect(ghostsOf(at(2, 10_000, 6_000, { rcs: 256 }))).toEqual([]);
});

test('each reflected signal needs both legs and ESM measures their total path rate', () =>
{
    const mirror: SpaceObject = { id: 900, kind: eObjectKind.Asteroid, pos: { x: 5_000, y: 0 },
        vel: { x: 0, y: 0 }, rcs: 1e10, ir: 0, radius_km: 50 };
    const emitter = at(2, 5_000, 200, { ...searching(), rcs: 1e6, vel: { x: 0, y: 1 } });
    const signals = (x: number, y: number) =>
    {
        const screen = { ...mirror, id: 901, pos: { x, y }, rcs: 0, radius_km: 20 };
        const bodies = [mirror, screen];
        const radar = frames([emitter], open(bodies), 20, 20_000)
            .some(look => (look.Plot as IRadarPlot | undefined)?.ghost === 'path:2:900');
        const log = new ObservationBuffer(0);
        EsmReceiver.Reflections(own, [emitter], 1, () => 0.25, log, bodies);
        const reflection = log.Looks.find(look => (look.Plot as IBearingPlot)?.ghost?.startsWith('path:2:900:'));
        return { radar, esm: reflection?.Plot?.radial };
    };
    expect(signals(5_000, 100)).toEqual({ radar: false, esm: undefined });
    expect(signals(2_500, 0)).toEqual({ radar: false, esm: undefined });
    // Only search needs a clear outgoing leg from us to the emitter.
    expect(signals(2_500, 100)).toEqual({ radar: false, esm: expect.closeTo(1, 10) });
    expect(signals(2_500, 300)).toEqual({ radar: true, esm: expect.closeTo(1, 10) });
});

test('folded and reflected search echoes also pass through MTI at their own Doppler', () =>
{
    const body: SpaceObject = { id: 900, kind: eObjectKind.Asteroid, pos: { x: 10_000, y: 0 }, vel: { x: 0, y: 0 }, rcs: 1e10, ir: 0, radius_km: 50 };
    const images = (speed: number, mti: boolean) =>
    {
        const folded = at(2, 25_000, 2_000, { vel: { x: speed, y: 0 }, rcs: 1e6 });
        const reflected = at(3, 10_000, 200, { vel: { x: 0, y: speed }, rcs: 1e5 });
        return new Set(frames([folded, reflected], open([body]), 10, 20_000, mti)
            .map(look => (look.Plot as IRadarPlot | null)?.ghost).filter(Boolean));
    };
    const both = new Set(['fold:2', 'path:3:900']);
    expect(images(0, false)).toEqual(both);
    expect(images(0.02, true)).toEqual(new Set());
    expect(images(0.4, true)).toEqual(both);
});

test('the IRST cell is its detector resolution', () =>
{
  expect(Irst.Cell().Bearing_rad).toBeCloseTo(SensorTuning.ir.resolution_deg * DEG, 12);
});

test('an emitter near a large body is heard a second time off the body, and the second line dies with the geometry', () =>
{
  const body: SpaceObject = { id: 900, kind: eObjectKind.Asteroid, pos: { x: 5_000, y: 0 }, vel: { x: 0, y: 0 }, rcs: 1e10, ir: 0, radius_km: 50 };
  const lines = (y: number) =>
  {
    const log = new ObservationBuffer(0);
    EsmReceiver.Reflections(own, [at(2, 5_000, y, searching())], 1, createRng(9), log, [body]);
    return log.Looks;
  };
  const near = lines(200);
  expect(near.length).toBeGreaterThan(0);
  for (const look of near)
  {
    // Toward the body, within the direction finder's error on this weak reflection.
    expect(Math.abs(look.Bearing)).toBeLessThan(4 * (look.Plot as IBearingPlot).err);
    expect(look.Absorbed).toBe(true);
    expect((look.Plot as IBearingPlot).ghost).toMatch(/^path:2:900:/);
  }
  expect(lines(20_000)).toEqual([]);
});
