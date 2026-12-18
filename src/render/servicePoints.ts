// Fleet service points on the NAV plot: the anchorage and any tender's rendezvous. Each is the
// dock circle (hold inside it, slow, to be served) with a station mark at its centre, in our own
// side's colour: these are places, not sensor contacts.
import type { Vec2 } from '../sim/vec';
import { worldToScreen, type Camera } from './camera';
import { strokeVisibleCirclePx } from './trackExtension';
import { CONTACT_COLORS, drawSelectionBrackets, drawSymbol, SYMBOLS } from './tracks';
import { eRelation } from '../sim/ship/enums';

export interface ServicePoint {
  pos: Vec2;
  radius_km: number;
  label: string;
}

export function drawServicePoints(ctx: CanvasRenderingContext2D, cam: Camera, points: readonly ServicePoint[]): void {
  ctx.save();
  ctx.strokeStyle = CONTACT_COLORS.friendly;
  ctx.fillStyle = CONTACT_COLORS.friendly;
  ctx.lineWidth = 1.5;
  ctx.font = 'bold 11px monospace';
  // Points at one place (a rendezvous at the anchorage) stack their labels, one line apart.
  const placed: Vec2[] = [];
  for (const point of points) {
    const c = worldToScreen(cam, point.pos);
    const line = placed.filter((p) => Math.abs(p.x - c.x) < 1 && Math.abs(p.y - c.y) < 1).length;
    placed.push(c);
    const r = Math.max(8, point.radius_km / cam.kmPerPx);
    ctx.globalAlpha = 0.45;
    ctx.setLineDash([3, 5]);
    strokeVisibleCirclePx(ctx, cam, c, r);
    ctx.setLineDash([]);
    // The station mark: a square with a cross, unlike every contact symbol.
    ctx.globalAlpha = 0.9;
    const size = 5;
    ctx.strokeRect(c.x - size, c.y - size, 2 * size, 2 * size);
    ctx.beginPath();
    ctx.moveTo(c.x - size, c.y - size);
    ctx.lineTo(c.x + size, c.y + size);
    ctx.moveTo(c.x + size, c.y - size);
    ctx.lineTo(c.x - size, c.y + size);
    ctx.stroke();
    ctx.fillText(point.label, c.x - ctx.measureText(point.label).width / 2, c.y - r - 6 - 14 * line);
  }
  ctx.restore();
}

/**
 * The tug: a ship of ours, so it carries the friendly ship symbol (not a station mark), with what
 * it is doing beside it. Fleet Command reports where it is; no sensor of ours needs to hold it.
 */
export function drawTug(ctx: CanvasRenderingContext2D, cam: Camera, tug: { pos: Vec2; label: string } | null, selected = false): void {
  if (!tug) return;
  const c = worldToScreen(cam, tug.pos);
  ctx.save();
  ctx.strokeStyle = CONTACT_COLORS.friendly;
  ctx.fillStyle = CONTACT_COLORS.friendly;
  ctx.lineWidth = 1.5;
  ctx.font = 'bold 11px monospace';
  drawSymbol(ctx, c, eRelation.Friendly, SYMBOLS.size_px);
  // Leave the usual upper caption free for a local contact on the same ship.
  ctx.fillText(tug.label, c.x + SYMBOLS.size_px + 4, c.y + SYMBOLS.size_px + 12);
  if (selected) drawSelectionBrackets(ctx, c, CONTACT_COLORS.friendly);
  ctx.restore();
}
