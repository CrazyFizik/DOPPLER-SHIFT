// Task markers on the NAV plot: where COMM sends Kestrel. A hunting zone or a group's goal is a
// dashed circle with its name; a convoy's reported route is a dashed line with an arrow at its
// end. They show intelligence, not contacts: nothing here is a sensor return.
import type { Mission } from '../game/sector';
import { worldToScreen, type Camera } from './camera';

/** Task colour: distinct from every contact colour and from our torpedoes. */
export const MISSION_COLOR = '#6ad7e8';

export function drawMissionMarks(ctx: CanvasRenderingContext2D, cam: Camera, missions: readonly Mission[]): void {
  ctx.save();
  ctx.strokeStyle = MISSION_COLOR;
  ctx.fillStyle = MISSION_COLOR;
  ctx.lineWidth = 1.5;
  ctx.font = 'bold 11px monospace';
  for (const mission of missions) {
    if (mission.status !== 'open') continue;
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
