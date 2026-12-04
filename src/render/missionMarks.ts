// Task markers on the NAV plot: where COMM sends Kestrel. A hunting zone or a group's goal is a
// dashed circle with its name; a convoy's reported route is a dashed line with an arrow at its
// end. They show intelligence, not contacts: nothing here is a sensor return.
import type { Mission } from '../game/sector';
import type { Vec2 } from '../sim/vec';
import { worldToScreen, type Camera } from './camera';
import { eMissionStatus } from '../game/enums';

/** Task colour: sea green, apart from every contact colour (allies are blue), our torpedoes and the sensor bearings. */
export const MISSION_COLOR = '#20d0b8';

/** One place a guide line points to: a task mark or a service point, in its own colour. */
export interface GuideMark {
  pos: Vec2;
  label: string;
  color: string;
}

/**
 * Guide lines (MARKS [O]): a thin line from our ship to each mark, with its name, true bearing and
 * range near our ship, so the player always knows the way to the tasks and to the base. These are
 * directions to known places, not sensor bearings: dotted, faint and in the mark's colour.
 */
export function drawGuideLines(ctx: CanvasRenderingContext2D, cam: Camera, own: Vec2, marks: readonly GuideMark[]): void {
  const from = worldToScreen(cam, own);
  ctx.save();
  ctx.font = '10px monospace';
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
    ctx.globalAlpha = 0.5;
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();
    // The caption sits a fixed screen distance out along the line, so it stays readable when the
    // mark itself is off the plot.
    const length = Math.hypot(to.x - from.x, to.y - from.y);
    const out = Math.min(length / 2, 90);
    const at = { x: from.x + (to.x - from.x) / length * out, y: from.y + (to.y - from.y) / length * out };
    const bearing = ((90 - Math.atan2(dy, dx) * 180 / Math.PI) % 360 + 360) % 360;
    ctx.globalAlpha = 0.85;
    ctx.fillText(`${mark.label} ${String(Math.round(bearing) % 360).padStart(3, '0')}° ${Math.round(range).toLocaleString('en-US')} km`, at.x + 4, at.y - 4);
  }
  ctx.restore();
}

export function drawMissionMarks(ctx: CanvasRenderingContext2D, cam: Camera, missions: readonly Mission[]): void {
  ctx.save();
  ctx.strokeStyle = MISSION_COLOR;
  ctx.fillStyle = MISSION_COLOR;
  ctx.lineWidth = 1.5;
  ctx.font = 'bold 11px monospace';
  for (const mission of missions) {
    if (mission.status !== eMissionStatus.Open) continue;
    if (mission.route && mission.route.length >= 2) {
      const points = mission.route.map((point) => worldToScreen(cam, point));
      ctx.globalAlpha = 0.55;
      ctx.setLineDash([10, 8]);
      ctx.beginPath();
      points.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
      ctx.stroke();
      ctx.setLineDash([]);
      const [a, b] = points.slice(-2);
      const heading = Math.atan2(b.y - a.y, b.x - a.x);
      ctx.beginPath();
      ctx.moveTo(b.x, b.y);
      ctx.lineTo(b.x - 12 * Math.cos(heading - 0.4), b.y - 12 * Math.sin(heading - 0.4));
      ctx.moveTo(b.x, b.y);
      ctx.lineTo(b.x - 12 * Math.cos(heading + 0.4), b.y - 12 * Math.sin(heading + 0.4));
      ctx.stroke();
      ctx.globalAlpha = 0.85;
      if (mission.marker) ctx.fillText(mission.marker, points[0].x + 8, points[0].y - 8);
    }
    if (mission.point && mission.radius_km) {
      const c = worldToScreen(cam, mission.point);
      const r = Math.max(6, mission.radius_km / cam.kmPerPx);
      ctx.globalAlpha = 0.5;
      ctx.setLineDash([6, 6]);
      ctx.beginPath();
      ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 0.85;
      if (mission.marker) ctx.fillText(mission.marker, c.x - ctx.measureText(mission.marker).width / 2, c.y - r - 6);
    }
  }
  ctx.restore();
}
