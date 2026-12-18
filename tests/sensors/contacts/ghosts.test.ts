// Ghosts: false contacts from formulas, folded and
// reflected echoes of real sources.
import { expect, test, vi } from 'vitest';
import { sightingPicture } from '../picture/fixture';
import { ContactQueries } from '../../../src/sim/sensors/picture/ContactQueries';
import { GhostReference } from '../../fixtures/GhostReference';
import type { DebrisField, Environment, SpaceObject } from '../../../src/sim/environment';
import { createRng } from '../../../src/sim/rng';
import { GateEvidence } from '../../../src/sim/sensors/picture/GateEvidence';
import { eBearingSensor, eEmitterKind, eObjectKind, eRangeSensor, eObservationChannel, eTrackSource } from '../../../src/sim/sensors/enums';
import { ChannelPlan } from '../../../src/sim/sensors/ChannelPlan';
import { BearingGhostGate, GhostSource, RangedGhostGate, type FalseLaw } from '../../../src/sim/sensors/GhostSource';
import { LookLog } from '../../../src/sim/sensors/Look';
import { esmCell, esmFalseLaw, esmReflections, excursionPersistence, irCell, irFalseLaw, irPersistence } from '../../../src/sim/sensors/passive';
import type { BearingPlot } from '../../../src/sim/sensors/observation';
import { createRadar, inArc, radarFrame, searchCell, searchFalseLaws, stepRadar, type RadarPlot } from '../../../src/sim/sensors/radar';
import { gaussian, irFalseAlarm, type Signature } from '../../../src/sim/sensors/signature';
import { SENSOR_TUNING } from '../../../src/sim/sensors/tuning';
import { REFERENCE_RADAR } from '../../fixtures/radar';
import { at, REFERENCE_RCS, searching } from '../../fixtures/sensors';

const CONFIRM_BOUND = GateEvidence.ConfirmBound;
const DROP_BOUND = GateEvidence.DropBound;

const DEG = Math.PI / 180;
const open = (objects: SpaceObject[] = [], fields: DebrisField[] = []): Environment => ({ fields, objects, nextId: 2000 });
const own = at(1, 0, 0);

/** Every look the search radar logs over `frames` frames, ghost echoes included. */
function frames(targets: Signature[], env: Environment, count: number, range_km: number, mti = false): LookLog['Looks']
{
  const radar = { ...createRadar(0, REFERENCE_RADAR), on: true, range_km, mti };
  const log = new LookLog(0);
  const random = createRng(1);
  const ghosts = createRng(2);
  for (let k = 0; k < count; k++) stepRadar(radar, own, targets, env, 1, radarFrame(radar), random, log, ghosts);
  return log.Looks;
}

test('a bright echo beyond RANGE folds to R − n c / (2 PRF) on its own bearing', () =>
{
  const range = 20_000;
  const target = at(2, 25_000 * Math.cos(0.3), 25_000 * Math.sin(0.3), { rcs: 1e6 });
  const looks = frames([target], open(), 400, range);
  expect(looks.filter((look) => look.Source === 2)).toEqual([]);
  const folds = looks.filter((look) => (look.Plot as RadarPlot | null)?.ghost === 'fold:2');
  expect(folds.length).toBeGreaterThan(100);
  const mean = folds.reduce((sum, look) => sum + look.Range_km!, 0) / folds.length;
  expect(mean).toBeCloseTo(25_000 - range, -1);
  for (const look of folds) expect(Math.abs(look.Bearing - 0.3)).toBeLessThan(2 * DEG);
});

test('a multipath ghost reads on the body\'s bearing at the extra delay, and only while the source is near the body', () =>
{
  const body: SpaceObject = { id: 900, kind: eObjectKind.Asteroid, pos: { x: 10_000, y: 0 }, vel: { x: 0, y: 0 }, rcs: 1e10, ir: 0, radius_km: 50 };
  const ghostsOf = (target: Signature) => frames([target], open([body]), 400, 20_000)
    .filter((look) => (look.Plot as RadarPlot | null)?.ghost === 'path:2:900');
  const near = at(2, 10_000, 200, { rcs: 256 });
  const ghosts = ghostsOf(near);
  expect(ghosts.length).toBeGreaterThan(50);
  const range = Math.hypot(10_000, 200);
  const extra = (range + 200 + 10_000) / 2;
  const mean = ghosts.reduce((sum, look) => sum + look.Range_km!, 0) / ghosts.length;
  expect(mean).toBeCloseTo(extra, -1);
  for (const look of ghosts) expect(Math.abs(look.Bearing)).toBeLessThan(2 * DEG);
  // Far from the body the reflected path is too weak: the ghost is gone.
  expect(ghostsOf(at(2, 10_000, 6_000, { rcs: 256 })).length).toBeLessThan(2);
});

test('folded and reflected search echoes also pass through MTI at their own Doppler', () =>
{
    const body: SpaceObject = { id: 900, kind: eObjectKind.Asteroid, pos: { x: 10_000, y: 0 }, vel: { x: 0, y: 0 }, rcs: 1e10, ir: 0, radius_km: 50 };
    const images = (speed: number, mti: boolean) =>
    {
        const folded = at(2, 25_000, 2_000, { vel: { x: speed, y: 0 }, rcs: 1e6 });
        const reflected = at(3, 10_000, 200, { vel: { x: 0, y: speed }, rcs: 1e5 });
        return new Set(frames([folded, reflected], open([body]), 10, 20_000, mti)
            .map(look => (look.Plot as RadarPlot | null)?.ghost).filter(Boolean));
    };
    const both = new Set(['fold:2', 'path:3:900']);
    expect(images(0, false)).toEqual(both);
    expect(images(0.02, true)).toEqual(new Set());
    expect(images(0.4, true)).toEqual(both);
});

test('raw false plots come at N_cells · Pfa per scan; the IRST\'s law throws 2π / resolution · Φ(−T) a look', () =>
{
  const t = SENSOR_TUNING.radar;
  const radar = { ...createRadar(0, REFERENCE_RADAR), on: true };
  const log = new LookLog(0);
  const random = createRng(3);
  const hours = 10;
  for (let s = 0; s < hours * 3_600; s++) stepRadar(radar, own, [], open(), 1, 1, random, log);
  const expected = t.cells * t.pfa * hours * 3_600 / t.scan_s;
  const radarFalse = log.Looks.filter((look) => look.Detected && look.Source === null).length;
  expect(Math.abs(radarFalse - expected)).toBeLessThan(4 * Math.sqrt(expected));
  const ir = SENSOR_TUNING.ir;
  expect(irFalseLaw(own).Plots).toBeCloseTo(2 * Math.PI / (ir.resolution_deg * DEG) * irFalseAlarm(ir.detectionSnr), 15);
});

test('Wald\'s walk: the chance a false plot confirms is exact against the walk itself', () =>
{
  expect(GhostReference.Walk(CONFIRM_BOUND, 1, -1, 0, 0)).toBe(1);
  expect(GhostReference.Walk(0, -0.1, -1, 0.5, 0.5)).toBe(0);
  const cases = [{ start: -3, up: 4, down: -0.7, fresh: 0.3, persisting: 0.3 }, { start: 5, up: 2.5, down: -0.7, fresh: 0.2, persisting: 0.6 }];
  for (const { start, up, down, fresh, persisting } of cases)
  {
    const random = createRng(11);
    const runs = 200_000;
    let confirmed = 0;
    for (let n = 0; n < runs; n++)
    {
      let score = start;
      let last = true;
      for (;;)
      {
        last = random() < (last ? persisting : fresh);
        if (last) { score += up; if (score >= CONFIRM_BOUND) { confirmed++; break; } }
        else { score += down; if (score <= DROP_BOUND) break; }
      }
    }
    const p = GhostReference.Walk(start, up, down, fresh, persisting);
    expect(Math.abs(confirmed / runs - p)).toBeLessThan(4 * Math.sqrt(p * (1 - p) / runs) + 1e-6);
  }
});

/** A bearing law with a fixed gate: `plots` false bearings a look, all at bearing 0.5. */
function bearingLaw(plots: number, density: number, persist = 0): FalseLaw
{
  const plot: BearingPlot = { kind: eBearingSensor.Ir, objectId: -1, bearing: 0.5, err: 0.004, radial: 0, origin: { x: 0, y: 0 },
    emitter: 'plume', snr: SENSOR_TUNING.ir.detectionSnr, intensity: SENSOR_TUNING.ir.detectionSnr };
  return { Plots: plots, Typical: plot, Gate: BearingGhostGate(density, plot.err, persist), Draw: () => ({ Plot: plot, Vel: { x: 0, y: 0 } }) };
}

test('a live pass skips the gate on an empty draw and samples false sources on a busy pass', () =>
{
  const empty = bearingLaw(0.02, 1e-3, 0.3);
  const readGate = vi.fn(() => empty.Gate);
  const ghosts = new GhostSource(eObservationChannel.Infrared, 2);
  ghosts.Observe(new LookLog(0), 0, own, [{ ...empty, get Gate() { return readGate(); } }], () => true, () => 0.1);
  expect(readGate).not.toHaveBeenCalled();
  const log = new LookLog(1);
  ghosts.Observe(log, 0, own, [bearingLaw(50, 1e-3, 0.9)], () => true, createRng(7));
  expect(ghosts.Active).toBeGreaterThan(0);
});

test('ghosts are drawn at the law\'s plots times their confirm chance; no false plot is followed', () =>
{
  const law = bearingLaw(0.02, 1e-3, 0.3);
  const chance = GhostReference.ConfirmChance(eTrackSource.Infrared, law);
  expect(chance).toBeGreaterThan(0);
  expect(chance).toBeLessThan(1);
  const ghosts = new GhostSource(eObservationChannel.Infrared, 2);
  const random = createRng(17);
  const passes = 200_000;
  const keys = new Set<number>();
  for (let pass = 0; pass < passes; pass++)
  {
    const log = new LookLog(pass);
    ghosts.Observe(log, 0, own, [law], () => true, random);
    for (const look of log.Looks) if (look.Source !== null) keys.add(look.Source);
  }
  const expected = passes * law.Plots * chance;
  expect(Math.abs(keys.size - expected)).toBeLessThan(4 * Math.sqrt(expected));
});

test('the picture publishes a false bearing and forgets it after the source fades', () =>
{
  // An excursion that persists: one false bearing in a few confirms.
  const law = bearingLaw(1, 1e-3, 0.9);
  expect(GhostReference.ConfirmChance(eTrackSource.Infrared, law)).toBeGreaterThan(0.1);
  const ghosts = new GhostSource(eObservationChannel.Infrared, 2);
  const picture = sightingPicture(18);
  const random = createRng(19);
  let confirmed = false;
  let time = 0;
  for (; time < 600; time++)
  {
    const log = new LookLog(time);
    log.Configure(eObservationChannel.Infrared, irCell());
    // Draw a burst on the first pass. Later looks can only revisit those ghosts.
    ghosts.Observe(log, 0, own, time === 0 ? [{ ...law, Plots: 50 }] : [], () => true, random);
    if (time === 0) expect(ghosts.Active).toBeGreaterThan(0);
    picture.Integrate(log.Looks, time, own, (source) => ghosts.State(source, time));
    if (!confirmed && picture.Records.length)
    {
      const row = picture.Records[0];
      expect(row.key).toBeLessThan(0);
      expect(row.pos).toBeNull();
      expect(Math.abs(row.bearing - 0.5)).toBeLessThan(2 * DEG);
      confirmed = true;
    }
    if (ghosts.Active === 0) break;
  }
  expect(confirmed).toBe(true);
  expect(ghosts.Active).toBe(0);
  picture.Integrate([], time + ContactQueries.MemoryDuration + 1, own, () => undefined);
  expect(picture.Records).toHaveLength(0);
  expect(picture.OccupiedSlots).toBe(0);
});

/** Hours of search frames into the contact picture, ghosts drawn as the radar unit draws them. */
function ghostRun(env: Environment, hours: number, targets: Signature[] = []): { drawn: number; contacts: number; real: Set<number> }
{
  const radar = { ...createRadar(0, REFERENCE_RADAR), on: true, range_km: 20_000 };
  const random = createRng(6);
  const ghostRandom = createRng(7);
  const ghosts = new GhostSource(eObservationChannel.Search, 1);
  const picture = sightingPicture(8);
  const drawn = new Set<number>();
  const real = new Set<number>();
  let contacts = 0;
  for (let time = 0; time < hours * 3_600; time++)
  {
    const log = new LookLog(time);
    log.Configure(eObservationChannel.Search, searchCell(radar));
    stepRadar(radar, own, targets, env, 1, 1, random, log, ghostRandom);
    const sweep = radar.sweep!;
    ghosts.Observe(log, log.Looks.length, own, searchFalseLaws(radar, own, targets, env, 1, ghostRandom),
      (bearing) => inArc(bearing, sweep.from, sweep.swept), ghostRandom);
    for (const look of log.Looks) if (look.Source !== null && look.Source < 0) drawn.add(look.Source);
    picture.Integrate(log.Looks, time, own, (source) => targets.find((target) => target.id === source) ?? ghosts.State(source, time));
    contacts += picture.Contacts.length;
    for (const contact of picture.Contacts) if (contact.Confirmed && contact.Source > 0) real.add(contact.Source);
  }
  return { drawn: drawn.size, contacts: contacts / (hours * 3_600), real };
}

test('in clutter the picture holds only real sources and drawn ghosts: the false plots never enter it', () =>
{
  const field: DebrisField = { center: { x: 5_000, y: 0 }, radius_km: 500, vel: { x: 0, y: 0 }, clutterPerFrame: 25 };
  const ship = at(2, 5_000, 100, { rcs: REFERENCE_RCS });
  const run = ghostRun(open([], [field]), 2, [ship]);
  expect(run.real.has(2)).toBe(true);
  // 25 clutter plots a frame for two hours, and the picture never holds more than the ship and a few drawn ghosts.
  expect(run.contacts).toBeLessThan(1 + run.drawn + 1);
});

test('a folded echo that reads on a real echo is unresolved from it and merges into its contact', () =>
{
  const range = 20_000;
  const radar = { ...createRadar(0, REFERENCE_RADAR), on: true, range_km: range };
  // A bright source beyond RANGE folds onto a nearer ship on the same bearing.
  const far = at(2, 25_000, 0, { rcs: 1e6 });
  const near = at(3, 25_000 - range, 0, { rcs: REFERENCE_RCS });
  const ghosts = new GhostSource(eObservationChannel.Search, 1);
  const picture = sightingPicture(12);
  const random = createRng(13);
  const ghostRandom = createRng(14);
  const folded = new Set<number>();
  let merged = false;
  for (let time = 0; time < 3_600 && !merged; time++)
  {
    const log = new LookLog(time);
    log.Configure(eObservationChannel.Search, searchCell(radar));
    stepRadar(radar, own, [far, near], open(), 1, 1, random, log, ghostRandom);
    const sweep = radar.sweep!;
    ghosts.Observe(log, 0, own, [], (bearing) => inArc(bearing, sweep.from, sweep.swept), ghostRandom);
    for (const look of log.Looks) if (look.Source !== null && look.Source < 0) folded.add(look.Source);
    picture.Integrate(log.Looks, time, own, (source) => (source === 3 ? near : source === 2 ? far : ghosts.State(source, time)));
    // Unresolved sources read as one published row.
    const shared = picture.RecordByKey(3)?.reference;
    merged = shared !== undefined && [...folded].some((source) => picture.RecordByKey(source)?.reference === shared);
  }
  expect(merged).toBe(true);
});

test('an ESM false alarm is one tone in the channel where it fired, at a rate the receiver\'s margin sets', () =>
{
  const esm = SENSOR_TUNING.esm;
  const law = esmFalseLaw(own);
  const pfa = Math.exp(-(10 ** (esm.detectionMargin_dB / 10)));
  expect(law.Plots).toBeCloseTo(ChannelPlan.Channels * 2 * Math.PI / esmCell().Bearing_rad * pfa, 20);
  const random = createRng(20);
  for (let n = 0; n < 100; n++)
  {
    const plot = law.Draw(random)!.Plot as BearingPlot;
    expect(plot.emitter).toBe(eEmitterKind.Equipment);
    expect(plot.params!.prf_kHz).toBe(0);
    expect(ChannelPlan.OnCentre(plot.params!.carrier_GHz)).toBe(true);
  }
});

test('the IRST cell is its detector resolution', () =>
{
  expect(irCell().Bearing_rad).toBeCloseTo(SENSOR_TUNING.ir.resolution_deg * DEG, 12);
});

test('an emitter near a large body is heard a second time off the body, and the second line dies with the geometry', () =>
{
  const body: SpaceObject = { id: 900, kind: eObjectKind.Asteroid, pos: { x: 5_000, y: 0 }, vel: { x: 0, y: 0 }, rcs: 1e10, ir: 0, radius_km: 50 };
  const lines = (y: number) =>
  {
    const log = new LookLog(0);
    esmReflections(own, [at(2, 5_000, y, searching())], 1, createRng(9), log, [body]);
    return log.Looks;
  };
  const near = lines(200);
  expect(near.length).toBeGreaterThan(0);
  for (const look of near)
  {
    // Toward the body, within the direction finder's error on this weak reflection.
    expect(Math.abs(look.Bearing)).toBeLessThan(4 * (look.Plot as BearingPlot).err);
    expect(look.Absorbed).toBe(true);
    expect((look.Plot as BearingPlot).ghost).toMatch(/^path:2:900:/);
  }
  expect(lines(20_000)).toEqual([]);
});

test('an IRST false alarm is an excursion of its averaged noise: it persists as the AR(1) process says, and confirms more often for it', () =>
{
  const rho = 0.82;
  const t = 2;
  const random = createRng(15);
  let x = 0;
  let over = 0;
  let stays = 0;
  const k = Math.sqrt(1 - rho * rho);
  for (let n = 0; n < 2_000_000; n++)
  {
    const next = rho * x + k * gaussian(random);
    if (x > t) { over++; if (next > t) stays++; }
    x = next;
  }
  const p = excursionPersistence(t, rho);
  expect(Math.abs(stays / over - p)).toBeLessThan(4 * Math.sqrt(p * (1 - p) / over));
  expect(irPersistence()).toBeGreaterThan(0.05);
  expect(irPersistence()).toBeLessThan(0.15);
  const law = irFalseLaw(own);
  expect(GhostReference.ConfirmChance(eTrackSource.Infrared, law))
    .toBeGreaterThan(GhostReference.ConfirmChance(eTrackSource.Infrared, { ...law, Gate: { ...law.Gate, Persist: 0 } }));
});

test('a ranged ghost\'s gate narrows once its second plot shows its velocity, as the picture\'s filter does', () =>
{
  const plot: RadarPlot = { kind: eRangeSensor.Radar, objectId: -1, pos: { x: 5_000, y: 0 }, bearing: 0, range: 5_000, radial: 0, errRadial: 0.1,
    errAlong: 0.5, errCross: 20, snr: 9, amplitude: 10, perRcs: 1, accuracy_km: 0.2, refinement: 0.1 };
  const gate = RangedGhostGate(1e-6, plot, 60);
  expect(gate.Stages.length).toBeGreaterThan(2);
  expect(gate.Area).toBe(gate.Stages[0].Area);
  // Velocity unknown across the line before the second plot: a wide gate; a few plots, a narrow one.
  expect(gate.Stages[1].Area).toBeLessThan(gate.Stages[0].Area / 10);
  for (let k = 1; k < gate.Stages.length; k++) expect(gate.Stages[k].Area).toBeLessThanOrEqual(gate.Stages[k - 1].Area);
  // A walk whose first re-hit pays little confirms more often once the later hits pay more.
  expect(GhostReference.Walk(0, [1, 6], -0.7, 0.5, 0.5)).toBeGreaterThan(GhostReference.Walk(0, 1, -0.7, 0.5, 0.5));
});
