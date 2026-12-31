// Task markers on the NAV plot: where COM sends Kestrel. A hunting zone or a group's goal is a
// dashed circle with its name; a convoy's reported route is a dashed line with an arrow at its
// end. They show intelligence, not contacts: nothing here is a sensor return.
import { Typeface } from './Typeface';
import { Palette } from '../game/Palette';
import type { Mission } from '../game/sector';
import type { Vec2 } from '../sim/vec';
import { worldToScreen, type Camera } from './camera';
import type { ChartCaptions } from './ChartCaptions';
import { strokeVisibleCirclePx, strokeVisibleSegmentPx } from './trackExtension';
import { eCaption, eMissionStatus } from '../game/enums';

/** Task colour: sea green, apart from every contact colour (allies are blue), our torpedoes and the sensor bearings. */

/** Length of a guide line at the edge of the plot, px. */
const GuideLength_px = 60;

/** One place a guide line points to: a task mark or a service point, in its own colour. */
export interface GuideMark {
  pos: Vec2;
  label: string;
  color: string;
}

/**
 * Guides (MARKS [O]): the way to the tasks and to the base. A mark on the plot shows itself and needs
 * no line. One off the plot gets its name, true bearing and range at the plot's edge, with a short
 * dotted line in its colour pointing on. These are directions to known places, not sensor bearings.
 */
export function drawGuideLines(ctx: CanvasRenderingContext2D, cam: Camera, own: Vec2, marks: readonly GuideMark[]): void {
  const from = worldToScreen(cam, own);
  const margin = 8;
  const box = { left: margin, top: margin, right: cam.widthPx - margin, bottom: cam.heightPx - margin };
  const inside = (p: Vec2) => p.x >= box.left && p.x <= box.right && p.y >= box.top && p.y <= box.bottom;
  ctx.save();
  ctx.font = Typeface.Of(10);
  ctx.lineWidth = 1;
  ctx.setLineDash([2, 6]);
  for (const mark of marks) {
    const dx = mark.pos.x - own.x;
    const dy = mark.pos.y - own.y;
    const range = Math.hypot(dx, dy);
    if (range === 0) continue;
    const to = worldToScreen(cam, mark.pos);
    ctx.strokeStyle = mark.color;
    ctx.fillStyle = mark.color;
    if (inside(to)) continue;
    const edge = edgePoint(inside(from) ? from : { x: cam.widthPx / 2, y: cam.heightPx / 2 }, to, box);
    const bearing = ((90 - Math.atan2(dy, dx) * 180 / Math.PI) % 360 + 360) % 360;
    const text = `${mark.label} ${String(Math.round(bearing) % 360).padStart(3, '0')}° ${Math.round(range).toLocaleString('en-US')} km`;
    // The caption hangs inward from the edge it sits on.
    ctx.textAlign = edge.x >= box.right - 1 ? 'right' : edge.x <= box.left + 1 ? 'left' : 'center';
    ctx.textBaseline = edge.y >= box.bottom - 1 ? 'bottom' : edge.y <= box.top + 1 ? 'top' : 'middle';
    const width = ctx.measureText(text).width;
    const x = ctx.textAlign === 'center' ? Math.min(box.right - width / 2, Math.max(box.left + width / 2, edge.x)) : edge.x;
    ctx.globalAlpha = 0.5;
    const back = Math.min(1, GuideLength_px / Math.max(1, Math.hypot(edge.x - from.x, edge.y - from.y)));
    strokeVisibleSegmentPx(ctx, cam, { x: edge.x + (from.x - edge.x) * back, y: edge.y + (from.y - edge.y) * back }, edge);
    ctx.globalAlpha = 0.85;
    ctx.fillText(text, x, edge.y);
  }
  ctx.restore();
}

/** Where the line from `from` (inside the box) to `to` (outside it) crosses the box's edge. */
function edgePoint(from: Vec2, to: Vec2, box: { left: number; top: number; right: number; bottom: number }): Vec2 {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  let t = 1;
  if (dx > 0) t = Math.min(t, (box.right - from.x) / dx);
  if (dx < 0) t = Math.min(t, (box.left - from.x) / dx);
  if (dy > 0) t = Math.min(t, (box.bottom - from.y) / dy);
  if (dy < 0) t = Math.min(t, (box.top - from.y) / dy);
  return { x: from.x + dx * Math.max(0, t), y: from.y + dy * Math.max(0, t) };
}

export function drawMissionMarks(ctx: CanvasRenderingContext2D, cam: Camera, missions: readonly Mission[], captions: ChartCaptions): void {
  ctx.save();
  ctx.strokeStyle = Palette.Teal;
  ctx.fillStyle = Palette.Teal;
  ctx.lineWidth = 1.5;
  for (const mission of missions) {
    if (mission.status !== eMissionStatus.Open) continue;
    if (mission.route && mission.route.length >= 2) {
      const points = mission.route.map((point) => worldToScreen(cam, point));
      ctx.globalAlpha = 0.55;
      ctx.setLineDash([10, 8]);
      let distance = 0;
      for (let i = 1; i < points.length; i++) {
        distance = strokeVisibleSegmentPx(ctx, cam, points[i - 1], points[i], distance);
      }
      ctx.setLineDash([]);
      const [a, b] = points.slice(-2);
      const heading = Math.atan2(b.y - a.y, b.x - a.x);
      ctx.beginPath();
      ctx.moveTo(b.x, b.y);
      ctx.lineTo(b.x - 12 * Math.cos(heading - 0.4), b.y - 12 * Math.sin(heading - 0.4));
      ctx.moveTo(b.x, b.y);
      ctx.lineTo(b.x - 12 * Math.cos(heading + 0.4), b.y - 12 * Math.sin(heading + 0.4));
      ctx.stroke();
      if (mission.marker) captions.Add(mission.marker, points[0], 4, Palette.Teal, eCaption.Task);
    }
    if (mission.point && mission.radius_km) {
      const c = worldToScreen(cam, mission.point);
      const r = Math.max(6, mission.radius_km / cam.kmPerPx);
      ctx.globalAlpha = 0.5;
      ctx.setLineDash([6, 6]);
      strokeVisibleCirclePx(ctx, cam, c, r);
      ctx.setLineDash([]);
      if (mission.marker) captions.Add(mission.marker, c, r, Palette.Teal, eCaption.Task);
    }
  }
  ctx.restore();
}
