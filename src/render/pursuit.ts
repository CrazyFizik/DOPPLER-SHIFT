import { Typeface } from './Typeface';
import { Palette } from '../game/Palette';
import type { Vec2 } from '../sim/vec';
import { worldToScreen, type Camera } from './camera';
import { strokeVisibleCirclePx } from './trackExtension';

const RangeFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 3 });

/** The ring follows the measured contact. The reticle marks the commanded approach point. */
export function drawPursuit(ctx: CanvasRenderingContext2D, cam: Camera, target: Vec2,
    point: Vec2, range_km: number, draft: boolean): void
{
    if (!(cam.kmPerPx > 0 && cam.widthPx > 0 && cam.heightPx > 0 && range_km >= 0)) return;
    const center = worldToScreen(cam, target);
    const mark = worldToScreen(cam, point);
    const radius = range_km / cam.kmPerPx;
    if (!Number.isFinite(radius * 2 * Math.PI) || !Number.isFinite(center.x) || !Number.isFinite(center.y)) return;

    ctx.save();
    ctx.strokeStyle = ctx.fillStyle = draft ? Palette.Amber : Palette.White;
    ctx.lineWidth = 1;
    ctx.globalAlpha = 0.55;
    ctx.setLineDash([4, 6]);
    if (radius >= 1) strokeVisibleCirclePx(ctx, cam, center, radius);

    // Only the ring can cross a viewport edge. Never pin a hidden waypoint to that edge.
    if (mark.x >= 0 && mark.x <= cam.widthPx && mark.y >= 0 && mark.y <= cam.heightPx)
    {
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        const size = Math.hypot(mark.x - center.x, mark.y - center.y) < 8 ? 14 : 6;
        ctx.arc(mark.x, mark.y, size, 0, Math.PI * 2);
        for (const side of [-1, 1])
        {
            ctx.moveTo(mark.x + side * (size + 2), mark.y);
            ctx.lineTo(mark.x + side * (size + 6), mark.y);
            ctx.moveTo(mark.x, mark.y + side * (size + 2));
            ctx.lineTo(mark.x, mark.y + side * (size + 6));
        }
        ctx.stroke();
        DrawCaption(ctx, cam, center, mark, `${draft ? 'SET' : 'HOLD'} ${RangeFormat.format(range_km)} km`);
    }
    ctx.restore();
}

function DrawCaption(ctx: CanvasRenderingContext2D, cam: Camera, center: Vec2, mark: Vec2, label: string): void
{
    ctx.font = Typeface.Of(11, true);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const margin = ctx.measureText(label).width / 2 + 4;
    if (2 * margin > cam.widthPx) return;
    const x = Math.max(margin, Math.min(cam.widthPx - margin, mark.x));
    // Leave room above and below the selected contact for its caption, even at sector scale.
    const near = Math.abs(x - center.x) < margin + 130;
    const preferred = mark.y < center.y ? -1 : 1;
    for (const side of [preferred, -preferred])
    {
        let y = mark.y + side * 22;
        if (near && Math.abs(y - center.y) < 48) y = center.y + side * 48;
        if (y < 10 || y > cam.heightPx - 10) continue;
        ctx.fillText(label, x, y);
        break;
    }
}
