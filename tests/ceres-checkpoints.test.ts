import { expect, it } from 'vitest';
import { createCeresRun } from '../src/game/sector';
import { Astrogation } from '../src/game/ceres/Astrogation';
import { CERES } from '../src/game/ceres/tuning';
import type { Vec2 } from '../src/sim/vec';

const range = (p: Vec2, q: Vec2) => Math.hypot(p.x - q.x, p.y - q.y);

function deepRoad() {
  const run = createCeresRun(undefined, 9);
  const c = run.ceres;
  const s = run.duel.player.helm.s;
  const gate = c.Current.Offer.Point;
  s.pos = { ...gate };
  s.vel = { x: gate.x / 2000, y: gate.y / 2000 };
  c.Update(1800);
  return { run, c, order: c.Current, from: { ...gate } };
}

it('splits a deep order for F11 into checkpoints no farther apart than the far tier', () => {
  const { run, order, from } = deepRoad();
  const via = order.Offer.Via!;
  expect(order.RangeAtIssue).toBeGreaterThan(CERES.far[1]);
  expect(via.length).toBe(Math.ceil(order.RangeAtIssue / CERES.far[1]) - 1);
  const stops = [from, ...via, order.Offer.Point];
  for (let i = 1; i < stops.length; i++) expect(range(stops[i - 1], stops[i])).toBeLessThanOrEqual(CERES.far[1] + 1e-6);
  // Other groups fly their own passages without a chain.
  for (const o of [...run.ceres.Republic.Orders, ...run.ceres.Empire.Orders]) {
    if (o !== order) expect(o.Offer.Via).toBeUndefined();
  }
});

it('stages the remaining checkpoints on NAV and calls each one as F11 passes it', () => {
  const { run, c, order } = deepRoad();
  const nav = new Astrogation(run);
  nav.TransferOrder();
  const via = order.Offer.Via!;
  expect(nav.Pending!.Points.map(p => p.Point)).toEqual([...via, order.Offer.Point]);
  run.duel.player.helm.s.pos = { x: via[0].x + CERES.checkpointRadius / 2, y: via[0].y };
  c.Update(1801);
  expect(order.Passed).toBe(1);
  expect(run.bulletins.some(b => b.text.includes('CHECKPOINT 1 OF ' + via.length))).toBe(true);
  expect(c.Current).toBe(order);
  expect(order.CanComplete).toBe(false);
  nav.TransferOrder();
  expect(nav.Pending!.Points.map(p => p.Point)).toEqual([...via.slice(1), order.Offer.Point]);
  c.Update(1802);
  expect(run.bulletins.filter(b => b.text.includes('CHECKPOINT 1 OF')).length).toBe(1);
});
