import { expect, it } from 'vitest';
import { Astrogation } from '../src/game/ceres/Astrogation';
import { Passage } from '../src/game/ceres/Passage';
import { eCeresPort, eCeresRequest } from '../src/game/ceres/enums';
import { createCeresRun, stepSectorRun } from '../src/game/sector';
import { CeresChart } from '../src/game/ceres/CeresChart';

const a = { x: 32_000, y: 5_000 };
const b = { x: 111_000, y: -25_000 };
const c = { x: 150_000, y: -24_000 };

it('prices the next MAP leg with the capped pass speed at a long straight waypoint', () => {
  const run = createCeresRun(undefined, 7);
  const chart = new Astrogation(run);
  const ceiling = Passage.Ceiling(run.duel.player.blueprint);
  const { x, y } = run.duel.player.helm.s.pos;
  for (const distance of [30_000, 60_000]) {
    chart.SelectPoint({ x: x + distance, y });
    chart.Plot(true);
  }
  const [first, second] = chart.Plotted!.Points;
  expect(first.DeltaV).toBeCloseTo(2 * ceiling, 8);
  expect(second.DeltaV - first.DeltaV).toBeCloseTo(ceiling, 8);
});

it('keeps selection separate from a plotted route, including Shift append, undo, clear and replace', () => {
  const run = createCeresRun(undefined, 2);
  const h = new Astrogation(run);
  h.SelectPoint(a);
  expect(h.Plotted).toBeNull();
  expect(h.Plot(false)).toBe(true);
  expect(h.Plot(true)).toBe(false);
  h.SelectPoint(b);
  expect(h.Plotted?.Points.map(m => m.Point)).toEqual([a]);
  expect(h.Plot(true)).toBe(true);
  h.SelectPoint(c);
  h.Plot(true);
  expect(h.Plotted?.Points.map(m => m.Point)).toEqual([a,b,c]);
  h.Remove(1);
  expect(h.Plotted?.Points.map(m => m.Point)).toEqual([a,c]);
  h.Undo();
  expect(h.Plotted?.Points.map(m => m.Point)).toEqual([a]);
  h.Plot(false);
  expect(h.Plotted?.Points.map(m => m.Point)).toEqual([c]);
  h.Clear();
  expect(h.Plotted).toBeNull();
  expect(h.Pending).toBeNull();
  expect(run.duel.playerHelm.orders()).toEqual([]);
});

it('hands off a copy of all legs to NAV, replacing the live route exactly once on confirmation', () => {
  const run = createCeresRun(undefined, 7);
  const h = new Astrogation(run);
  const helm = run.duel.player.helm;
  helm.keepCourse = true;
  run.duel.playerHelm.push({ kind: 'goTo', point: { ...c } });
  stepSectorRun(run);
  h.SelectPoint(a);
  h.Plot(true);
  h.SelectPoint(b);
  h.Plot(true);
  h.SelectPoint(c);
  h.Transfer();
  h.Clear();
  expect(h.Pending?.Points.map(p => p.Point)).toEqual([a, b]);
  expect(h.Pending?.Distance).toBeCloseTo(Math.hypot(a.x, a.y) + Math.hypot(b.x - a.x, b.y - a.y), 1);
  expect(helm.route?.points).toEqual([c]);
  expect(h.Confirm()).toBe(true);
  expect(h.Confirm()).toBe(false);
  expect(helm.route?.points).toEqual([c]);
  stepSectorRun(run);
  expect(helm.route?.points).toEqual([a, b]);
  expect(helm.keepCourse).toBe(false);
  expect(Math.hypot(helm.s.pos.x, helm.s.pos.y)).toBeLessThan(1);
});

it('cancels the NAV preview independently of the live course and leaves the MAP plan editable', () => {
  const run = createCeresRun(undefined, 2);
  const h = new Astrogation(run);
  h.SelectPoint(a);
  h.Plot(false);
  h.SelectPoint(b);
  h.Plot(true);
  h.Transfer();
  h.Cancel();
  expect(h.Pending).toBeNull();
  expect(h.Plotted?.Points.map(p => p.Point)).toEqual([a, b]);
  expect(h.Confirm()).toBe(false);
  stepSectorRun(run);
  expect(run.duel.player.helm.orderKind).toBe('coast');
});

it('rejects the whole transfer on one superseded waypoint or a disabled computer', () => {
  const run = createCeresRun(undefined, 7);
  const h = new Astrogation(run);
  h.SelectOrder();
  h.Plot(false);
  h.SelectPoint(b);
  h.Plot(true);
  h.Transfer();
  run.ceres.Request(eCeresRequest.Retask);
  stepSectorRun(run);
  expect(h.Pending?.Stale).toBe(true);
  expect(h.Confirm()).toBe(false);
  h.Remove(0);
  h.Transfer();
  expect(h.CanConfirm).toBe(true);
  run.duel.player.units.flight.computer.ApplyFault(60);
  expect(h.Confirm()).toBe(false);
  expect(run.duel.playerHelm.orders()).toEqual([]);
});

it('leads a moving berth at the cumulative arrival time and accounts for the route reserve', () => {
  const run = createCeresRun(undefined, 7);
  // A low tank: two capped legs exceed the reserve.
  run.duel.player.helm.s.propellant *= 0.05;
  const h = new Astrogation(run);
  h.SelectPoint({ x: -325_000, y: 0 });
  h.Plot(false);
  h.SelectPort(eCeresPort.Occator);
  const direct = h.Selected;
  h.Plot(true);
  h.Transfer();
  const route = h.Pending!;
  expect(route.Points[1].Lead).toBe(true);
  expect(route.Seconds).toBeGreaterThan(direct.Seconds);
  expect(route.DeltaV).toBeGreaterThan(direct.DeltaV);
  expect(route.Short).toBe(true);
  const other = new CeresChart(7);
  other.Update(route.Seconds);
  expect(route.Point.x).toBeCloseTo(other.Map.bases[eCeresPort.Occator].pos.x, 0);
  expect(route.Point.y).toBeCloseTo(other.Map.bases[eCeresPort.Occator].pos.y, 0);
});
