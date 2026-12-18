import { describe, expect, test } from 'vitest';
import { eExistenceModel, eTrackStatus } from '../../../src/sim/sensors/enums';
import { Existence } from '../../../src/sim/sensors/picture/existence/Existence';
import { ExistenceLaw } from '../../../src/sim/sensors/picture/existence/ExistenceLaw';
import { createRng } from '../../../src/sim/rng';

const MODELS = [eExistenceModel.Sequential, eExistenceModel.Hazard, eExistenceModel.Evidence];
const PFA = 1e-4;

/** The receiver tape is the same for every law. Infinity marks no transition by the limit. */
function looksUntil(model: eExistenceModel, seed: number, pd: (look: number) => number, leave: (status: eTrackStatus) => boolean, limit = 400): number
{
  const random = createRng(seed);
  const existence = Existence.Create(model, pd(0), PFA, createRng(seed + 10_000));
  if (leave(existence.Status)) return 0;
  for (let look = 1; look <= limit; look++)
  {
    const p = pd(look);
    existence.Look(p, PFA, random() < p);
    if (leave(existence.Status)) return look;
  }
  return Infinity;
}

const mean = (values: number[]): number => values.reduce((a, b) => a + b, 0) / values.length;
const seeds = Array.from({ length: 400 }, (_, i) => 1000 + i);

test('Wald bounds follow the two risks', () =>
{
  expect(ExistenceLaw.ConfirmBound).toBeCloseTo(Math.log(0.9 / 1e-6), 9);
  expect(ExistenceLaw.DropBound).toBeCloseTo(Math.log(0.1 / (1 - 1e-6)), 9);
});

test('the miss run from the cap counts the misses to the drop bound', () =>
{
  const step = -Math.log((1 - 0.9) / (1 - PFA));
  expect(ExistenceLaw.MissRun(ExistenceLaw.Cap, 0.9, PFA)).toBe(Math.ceil((ExistenceLaw.Cap - ExistenceLaw.DropBound) / step));
  expect(ExistenceLaw.Expected(0.01)).toBe(0.5);
  expect(ExistenceLaw.Expected(0.8)).toBe(0.8);
});

describe.each(MODELS)('option %s', (model) =>
{
  test('forced misses on a strong channel can only lower its score and eventually drop it', () =>
  {
    const existence = Existence.Create(model, .99, PFA, createRng(122), 30);
    expect(existence.Status).toBe(eTrackStatus.Confirmed);
    for (let look = 0; look < 20 && existence.Status !== eTrackStatus.Lost; look++)
    {
      const before = existence.Score;
      existence.Look(.99, PFA, false, 30);
      expect(existence.Score).toBeLessThan(before);
    }
    expect(existence.Status).toBe(eTrackStatus.Lost);
    existence.Look(.99, PFA, true, 30);
    expect(existence.Status).toBe(eTrackStatus.Lost);
  });

  test('a strong source confirms in about Wald\'s average sample number', () =>
  {
    const n = ExistenceLaw.ConfirmLooks(0.9, PFA);
    const looks = seeds.map((seed) => looksUntil(model, seed, () => 0.9, (s) => s === eTrackStatus.Confirmed));
    expect(looks.every(Number.isFinite)).toBe(true);
    expect(mean(looks) + 1).toBeGreaterThanOrEqual(n * 0.5);
    expect(mean(looks) + 1).toBeLessThanOrEqual(n * 2.5);
  });

  test('a weak source takes longer to confirm than a strong one', () =>
  {
    const strong = mean(seeds.map((seed) => Math.min(400, looksUntil(model, seed, () => 0.9, (s) => s === eTrackStatus.Confirmed))));
    const weak = mean(seeds.map((seed) => Math.min(400, looksUntil(model, seed, () => 0.35, (s) => s === eTrackStatus.Confirmed))));
    expect(weak).toBeGreaterThan(strong);
  });

  test('a confirmed source that leaves is lost after about the miss run from the cap', () =>
  {
    const k = ExistenceLaw.MissRun(ExistenceLaw.Cap, 0.9, PFA);
    const lost = seeds.map((seed) => looksUntil(model, seed, (look) => (look < 40 ? 0.9 : 0), (s) => s === eTrackStatus.Lost) - 40);
    expect(lost.every((n) => Number.isFinite(n) && n > 0)).toBe(true);
    expect(mean(lost)).toBeGreaterThan(k * 0.5);
    expect(mean(lost)).toBeLessThan(k * 2);
  });

  test('a false alarm rarely confirms and is soon dropped', () =>
  {
    const outcomes = seeds.map((seed) => looksUntil(model, seed, () => PFA, (s) => s !== eTrackStatus.Tentative));
    const random = seeds.map((seed) =>
    {
      const r = createRng(seed);
      const e = Existence.Create(model, PFA, PFA, createRng(seed + 10_000));
      for (let i = 0; i < 400 && e.Status === eTrackStatus.Tentative; i++) e.Look(PFA, PFA, r() < PFA);
      return e.Status;
    });
    expect(random.filter((s) => s === eTrackStatus.Confirmed).length / seeds.length).toBeLessThan(0.02);
    expect(mean(outcomes.filter(Number.isFinite))).toBeLessThan(20);
  });
});
