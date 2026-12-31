import { eCaption } from '../game/enums';
import type { IFleetMark } from '../game/FleetPicture';
import { Palette } from '../game/Palette';
import { worldToScreen, type Camera } from './camera';
import type { ChartCaptions } from './ChartCaptions';
import { strokeVisibleCirclePx } from './trackExtension';
import { SYMBOLS } from './tracks';

/** Enemies that only other ships have seen: not a contact but the circle where to look for them. It stands still. */
export class FleetZones
{
    private constructor() {}

    public static Draw(ctx: CanvasRenderingContext2D, cam: Camera, marks: readonly IFleetMark[], time: number, captions: ChartCaptions): void
    {
        ctx.save();
        ctx.strokeStyle = ctx.fillStyle = Palette.Red;
        ctx.lineWidth = 1.2;
        ctx.setLineDash([5, 5]);
        const widest = Math.hypot(cam.widthPx, cam.heightPx);
        for (const mark of marks)
        {
            const at = worldToScreen(cam, mark.At);
            // On a wide chart the circle would be a dot, so it is never smaller than a symbol.
            const radius = Math.max(SYMBOLS.size_px, mark.Radius_km / cam.kmPerPx);
            if (radius < widest)
            {
                ctx.globalAlpha = 0.07;
                ctx.beginPath();
                ctx.arc(at.x, at.y, radius, 0, 2 * Math.PI);
                ctx.fill();
            }
            ctx.globalAlpha = 0.9;
            strokeVisibleCirclePx(ctx, cam, at, radius);
            const text = FleetZones.Label(mark, time);
            // In the middle of the circle once it is wide enough, beside it before.
            const inside = 2 * radius > 7 * text.length + 2 * SYMBOLS.size_px;
            captions.Add(text, at, inside ? -SYMBOLS.size_px : radius, Palette.Red, eCaption.Report);
        }
        ctx.restore();
    }

    /** `F13 ×3 2 MIN`: who called, how many enemies and how old the newest place is. */
    public static Label(mark: IFleetMark, time: number): string
    {
        return `${mark.Callers.join('+')}${mark.Count > 1 ? ' ×' + mark.Count : ''} ${Math.floor((time - mark.Time) / 60)} MIN`;
    }
}
