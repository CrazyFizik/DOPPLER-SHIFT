import { warningText } from '../game/bridgeWarnings';
import type { ShipView } from '../sim/ship/view';
import type { Vec2 } from '../sim/vec';

/** RWR colours: yellow for a radar LOCK, red for a torpedo seeker. */
export const RWR_COLORS = { lock: '#ffd36a', seeker: '#ff5a4a' } as const;

export function receiverWarningColor({ rwr }: Pick<ShipView, 'rwr'>): string {
  return rwr.seeker ? RWR_COLORS.seeker : RWR_COLORS.lock;
}

/**
 * Keep receiver warnings in sight even when the player pans away from their ship. NAV shows the
 * box top left; the WPN scope top right, under its range keys (`right` gives the canvas width).
 */
export function drawReceiverWarning(ctx: CanvasRenderingContext2D, view: ShipView, right?: number, top = 7): void {
  const text = warningText(view);
  if (!text) return;
  ctx.save();
  ctx.font = 'bold 14px Consolas, monospace';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  const boxWidth = ctx.measureText(text).width + 16;
  const left = right === undefined ? 7 : right - 7 - boxWidth;
  ctx.fillStyle = '#0b100e';
  ctx.fillRect(left, top, boxWidth, 22);
  ctx.fillStyle = receiverWarningColor(view);
  ctx.fillText(text, left + 8, top + 11);
  ctx.restore();
}

/**
 * RWR bearing lines from our ship: the receiver gives a direction but no range, so each threat is
 * a line to the edge of the display. Yellow for a radar LOCK, red for a torpedo seeker.
 */
export function drawRwrBearings(ctx: CanvasRenderingContext2D, origin: Vec2, view: ShipView, length: number): void {
  const lines: [number, string][] = [
    ...view.rwr.lockBearings.map(bearing => [bearing, RWR_COLORS.lock] as [number, string]),
    ...view.rwr.seekerBearings.map(bearing => [bearing, RWR_COLORS.seeker] as [number, string]),
  ];
  if (lines.length === 0) return;
  ctx.save();
  ctx.lineWidth = 2;
  ctx.setLineDash([10, 6]);
  for (const [bearing, color] of lines) {
    ctx.strokeStyle = color;
    ctx.shadowColor = color;
    ctx.shadowBlur = 6;
    ctx.beginPath();
    ctx.moveTo(origin.x + 14 * Math.cos(bearing), origin.y - 14 * Math.sin(bearing));
    ctx.lineTo(origin.x + length * Math.cos(bearing), origin.y - length * Math.sin(bearing));
    ctx.stroke();
  }
  ctx.restore();
}
