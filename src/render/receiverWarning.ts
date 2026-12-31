import { Typeface } from './Typeface';
import { Palette } from '../game/Palette';
import { roundInbound, warningText } from '../game/bridgeWarnings';
import type { ShipView } from '../sim/ship/view';
import type { Vec2 } from '../sim/vec';
import type { ContactLabelLayout } from './ContactLabelLayout';

/** RWR colours: yellow for a radar LOCK, red for a launch or a torpedo's own radar. */
export const RWR_COLORS = {
  get lock(): string { return Palette.Amber; },
  get seeker(): string { return Palette.Red; },
};

export function receiverWarningColor(view: Pick<ShipView, 'rwr' | 'inbound'>): string {
  return roundInbound(view) ? RWR_COLORS.seeker : RWR_COLORS.lock;
}

const WarningFont = Typeface.Of(14, true);
const WarningHeight = 22;

function WarningBox(ctx: CanvasRenderingContext2D, text: string, right?: number): { left: number; width: number }
{
    ctx.font = WarningFont;
    const width = ctx.measureText(text).width + 16;
    return { left: right === undefined ? 7 : right - 7 - width, width };
}

/** Reserve exactly the visible annunciator. The rest of this row stays usable for labels. */
export function ReserveReceiverWarning(ctx: CanvasRenderingContext2D, layout: ContactLabelLayout, view: ShipView,
    right: number | undefined, top: number): void
{
    const text = warningText(view);
    if (!text) return;
    ctx.save();
    const box = WarningBox(ctx, text, right);
    ctx.restore();
    layout.ReserveBox(box.left, top, box.width, WarningHeight);
}

/**
 * Keep receiver warnings in sight even when the player pans away from their ship. NAV shows the
 * box top left, under its plot keys (`top`); the WPN scope top right, under its range keys
 * (`right` gives the canvas width).
 */
export function drawReceiverWarning(ctx: CanvasRenderingContext2D, view: ShipView, right?: number, top = 7): void {
  const text = warningText(view);
  if (!text) return;
  ctx.save();
  const { left, width } = WarningBox(ctx, text, right);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = Palette.Ground;
  ctx.fillRect(left, top, width, WarningHeight);
  ctx.fillStyle = receiverWarningColor(view);
  ctx.fillText(text, left + 8, top + WarningHeight / 2);
  ctx.restore();
}

/** How fast the dashes run towards our ship, px/s: a launch is the louder warning. */
const RUN_PX_S = { lock: 28, seeker: 70 } as const;

/**
 * RWR bearing lines from our ship: the receiver gives a direction but no range, so each threat is
 * a line to the edge of the display. Yellow for a radar LOCK, red for a torpedo seeker. With `now`,
 * the wall clock in ms, the dashes run from the emitter towards us.
 */
export function drawRwrBearings(ctx: CanvasRenderingContext2D, origin: Vec2, view: ShipView, length: number, now?: number): void {
  const lines: [number, string][] = [
    ...view.rwr.lockBearings.map(bearing => [bearing, RWR_COLORS.lock] as [number, string]),
    // An illuminating radar is drawn as a seeker: a round is on its way along that bearing.
    ...view.rwr.launchBearings.map(bearing => [bearing, RWR_COLORS.seeker] as [number, string]),
    ...view.rwr.seekerBearings.map(bearing => [bearing, RWR_COLORS.seeker] as [number, string]),
  ];
  if (lines.length === 0) return;
  ctx.save();
  for (const [bearing, color] of lines) {
    // A torpedo seeker homing on us is the louder warning: thicker, longer dashes, a stronger glow.
    const seeker = color === RWR_COLORS.seeker;
    ctx.lineWidth = seeker ? 3.5 : 2;
    const dash = seeker ? [16, 5] : [10, 6];
    ctx.setLineDash(dash);
    // The line is drawn outwards from our ship. A growing offset slides its pattern back to the start.
    if (now !== undefined) ctx.lineDashOffset = now / 1000 * (seeker ? RUN_PX_S.seeker : RUN_PX_S.lock) % (dash[0] + dash[1]);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = color;
    ctx.shadowColor = color;
    ctx.shadowBlur = seeker ? 12 : 6;
    ctx.beginPath();
    ctx.moveTo(origin.x + 14 * Math.cos(bearing), origin.y - 14 * Math.sin(bearing));
    ctx.lineTo(origin.x + length * Math.cos(bearing), origin.y - length * Math.sin(bearing));
    ctx.stroke();
  }
  ctx.restore();
}
