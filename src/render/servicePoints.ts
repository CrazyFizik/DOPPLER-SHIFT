import { eStandardIdentity } from '../sim/sensors/enums';
// Fleet service points on the NAV plot: the anchorage and any tender's rendezvous. Each is the
// dock circle (hold inside it, slow, to be served) with a station mark at its centre, in our own
// side's colour: these are places, not sensor contacts.
import type { Vec2 } from '../sim/vec';
import { worldToScreen, type Camera } from './camera';
import type { ChartCaptions } from './ChartCaptions';
import { eCaption } from '../game/enums';
import { strokeVisibleCirclePx } from './trackExtension';
import { CONTACT_COLORS, drawSelectionBrackets, drawSymbol, SYMBOLS } from './tracks';

export interface ServicePoint {
  pos: Vec2;
  radius_km: number;
  label: string;
}

export function drawServicePoints(ctx: CanvasRenderingContext2D, cam: Camera, points: readonly ServicePoint[], captions: ChartCaptions): void {
  ctx.save();
  ctx.strokeStyle = CONTACT_COLORS[eStandardIdentity.Friend];
  ctx.fillStyle = CONTACT_COLORS[eStandardIdentity.Friend];
  ctx.lineWidth = 1.5;
  for (const point of points) {
    const c = worldToScreen(cam, point.pos);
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
    captions.Add(point.label, c, r, CONTACT_COLORS[eStandardIdentity.Friend], eCaption.Service);
  }
  ctx.restore();
}

/**
 * The tug: a ship of ours, so it carries the friendly ship symbol (not a station mark), with what
 * it is doing beside it. Fleet Command reports where it is; no sensor of ours needs to hold it.
 */
export function drawTug(ctx: CanvasRenderingContext2D, cam: Camera, tug: { pos: Vec2; label: string } | null, captions: ChartCaptions, selected = false): void {
  if (!tug) return;
  const c = worldToScreen(cam, tug.pos);
  ctx.save();
  ctx.strokeStyle = CONTACT_COLORS[eStandardIdentity.Friend];
  ctx.fillStyle = CONTACT_COLORS[eStandardIdentity.Friend];
  ctx.lineWidth = 1.5;
  drawSymbol(ctx, c, eStandardIdentity.Friend, SYMBOLS.size_px);
  captions.Add(tug.label, c, SYMBOLS.size_px, CONTACT_COLORS[eStandardIdentity.Friend], eCaption.Service);
  if (selected) drawSelectionBrackets(ctx, c, CONTACT_COLORS[eStandardIdentity.Friend]);
  ctx.restore();
}
