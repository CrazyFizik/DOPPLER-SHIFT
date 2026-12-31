// SOS beacons on the NAV plot: a distress call carries the caller's position, so it is drawn where
// it was sent from, pulsing while the beacon transmits, with a line from our ship to it (the
// ESM bearing to the transmitter). International orange keeps the distress call distinct
// from the contact symbols, routes and mission markers.
import { Typeface } from './Typeface';
import { Palette } from '../game/Palette';
import type { Vec2 } from '../sim/vec';
import { worldToScreen, type Camera } from './camera';
import { strokeVisibleSegmentPx } from './trackExtension';


/** One pulse of the marker, ms of real time. */
const PULSE_MS = 900;

export function drawDistress(ctx: CanvasRenderingContext2D, cam: Camera, own: Vec2,
  beacons: readonly { pos: Vec2; label: string }[], nowMs: number): void {
  if (beacons.length === 0) return;
  const from = worldToScreen(cam, own);
  const pulse = 0.5 + 0.5 * Math.sin(2 * Math.PI * nowMs / PULSE_MS);
  ctx.save();
  ctx.strokeStyle = Palette.Amber;
  ctx.fillStyle = Palette.Amber;
  ctx.font = Typeface.Of(11, true);
  for (const beacon of beacons) {
    const at = worldToScreen(cam, beacon.pos);
    // The bearing: dash-dot, unlike every sensor and warning line.
    ctx.globalAlpha = 0.7;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([12, 4, 2, 4]);
    strokeVisibleSegmentPx(ctx, cam, from, at);
    // The beacon: a ring that pulses while it transmits, and its call sign.
    ctx.setLineDash([]);
    ctx.lineWidth = 2;
    ctx.globalAlpha = 0.4 + 0.6 * pulse;
    ctx.shadowColor = Palette.Amber;
    ctx.shadowBlur = 4 + 8 * pulse;
    ctx.beginPath();
    ctx.arc(at.x, at.y, 7 + 5 * pulse, 0, Math.PI * 2);
    ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.globalAlpha = 1;
    ctx.fillText(`SOS ${beacon.label}`, at.x + 14, at.y - 10);
  }
  ctx.restore();
}
