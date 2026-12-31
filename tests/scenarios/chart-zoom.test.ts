import { ChartCaptions } from '../../src/render/ChartCaptions';
import { expect, test } from 'vitest';
import { eMissionKind, eMissionStatus } from '../../src/game/enums';
import { generateSectorMap } from '../../src/game/sectorMap';
import { drawGuideLines, drawMissionMarks } from '../../src/render/missionMarks';
import { drawSectorChart } from '../../src/render/sectorChart';
import { strokeVisibleCirclePx } from '../../src/render/trackExtension';
import { vec } from '../../src/sim/vec';

const camera = { widthPx: 800, heightPx: 600, kmPerPx: 1, center: vec(0, 0), followOffset: null };

function capture() {
  let dash: number[] = [];
  let start = vec(0, 0);
  const lines: number[] = [];
  const arcs: { radius: number; from: number; to: number }[] = [];
  const offsets: number[] = [];
  const labels: string[] = [];
  const ctx = new Proxy({
    lineWidth: 1, lineDashOffset: 0,
    setLineDash(pattern: number[]) { dash = pattern; },
    getLineDash() { return dash; },
    moveTo(x: number, y: number) { start = vec(x, y); },
    lineTo(x: number, y: number) { if (dash.length) lines.push(Math.hypot(x - start.x, y - start.y)); },
    arc(_x: number, _y: number, radius: number, from: number, to: number) {
      if (dash.length) arcs.push({ radius, from, to });
    },
    stroke() { if (dash.length) offsets.push(this.lineDashOffset); },
    measureText() { return { width: 60 }; },
    fillText(label: string) { labels.push(label); },
  }, { get: (target, key) => Reflect.get(target, key) ?? (() => {}) }) as unknown as CanvasRenderingContext2D;
  return { ctx, lines, arcs, offsets, labels };
}

test.each([7000, 150, 1.588])('at %s km across, only the visible stretch of a trade lane reaches Canvas', width => {
  const map = generateSectorMap(7);
  const { from, to } = map.lanes[0];
  const a = map.bases[from].pos;
  const b = map.bases[to].pos;
  const center = vec((a.x + b.x) / 2, (a.y + b.y) / 2);
  const cam = { ...camera, center, widthPx: 1588, heightPx: 1314, kmPerPx: width / 1588 };
  const { ctx, lines } = capture();
  drawSectorChart(ctx, cam, map, new ChartCaptions());
  expect(lines.length).toBeGreaterThan(0);
  for (const length of lines) expect(length).toBeLessThanOrEqual(Math.hypot(cam.widthPx, cam.heightPx));
  const away = capture();
  drawSectorChart(away.ctx, { ...cam, center: vec(3 * map.radius_km, 0) }, map, new ChartCaptions());
  expect(away.lines).toEqual([]);
});

test('an offscreen guide still has its edge caption, and invisible route legs advance the dash phase', () => {
  const { ctx, lines, labels, offsets } = capture();
  drawGuideLines(ctx, camera, vec(-2000, 0), [{ pos: vec(-1000, 0), color: 'white', label: 'HOME' }]);
  // Only a stub at the edge of the plot points to it.
  for (const length of lines.splice(0)) expect(length).toBeLessThanOrEqual(60);
  offsets.length = 0;
  expect(labels[0]).toMatch(/^HOME /);
  ctx.lineDashOffset = 2;
  drawMissionMarks(ctx, camera, [{
    id: 1, kind: eMissionKind.Navigate, title: '', detail: '', status: eMissionStatus.Open, reward: 0, posted_s: 0,
    route: [vec(-1000, 11), vec(-1000, 0), vec(1000, 0)],
  }], new ChartCaptions());
  expect(lines).toEqual([800]);
  expect(offsets).toEqual([(2 + 11 + 600) % 18]);
  expect(ctx.lineDashOffset).toBe(2);
});

test('huge rings only submit nearby arcs, keeping the original dash seam at zero', () => {
  const { ctx, arcs, offsets } = capture();
  ctx.setLineDash([6, 8]);
  const r = 1_000_000;
  strokeVisibleCirclePx(ctx, camera, vec(400, 300), r);
  strokeVisibleCirclePx(ctx, camera, vec(400, 2 * r), r);
  expect(arcs).toEqual([]);
  strokeVisibleCirclePx(ctx, camera, vec(400 - r, 300), r);
  expect(arcs).toHaveLength(2);
  expect(arcs[0].to).toBe(2 * Math.PI);
  expect(arcs[1].from).toBe(0);
  for (const arc of arcs) {
    expect((arc.to - arc.from) * arc.radius).toBeGreaterThanOrEqual(camera.heightPx / 2);
    expect((arc.to - arc.from) * arc.radius).toBeLessThan(Math.hypot(camera.widthPx, camera.heightPx));
  }
  expect(offsets).toEqual([arcs[0].from * r % 14, 0]);
  strokeVisibleCirclePx(ctx, camera, vec(400, 300), 10);
  expect(arcs[2]).toEqual({ radius: 10, from: 0, to: 2 * Math.PI });
});
