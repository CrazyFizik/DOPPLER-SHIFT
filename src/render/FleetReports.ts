import { Palette } from '../game/Palette';
import type { Observation } from '../game/ceres/CeresCommand';
import { eCaption } from '../game/enums';
import { eStandardIdentity } from '../sim/sensors/enums';
import { worldToScreen, type Camera } from './camera';
import type { ChartCaptions } from './ChartCaptions';
import { drawSymbol } from './tracks';

/** Enemies that other ships report over the net. The mark stands where the report put them and does not move. */
export class FleetReports
{
    /** Half-size of the mark, px: smaller than a contact of our own, which a sensor holds now. */
    private static readonly Size = 6;

    private constructor() {}

    /** The caller, its number for the contact and the age of the report: `F13/6 −12M`. The radio names the same two. */
    public static Label(report: Observation, time: number): string
    {
        const who = report.Call ? report.Call + '/' + report.Track : 'FIX';
        return who + (report.Lost ? ' LOST' : '') + ' −' + Math.floor((time - report.Time) / 60) + 'M';
    }

    public static Draw(ctx: CanvasRenderingContext2D, cam: Camera, reports: readonly Observation[], time: number, captions: ChartCaptions): void
    {
        ctx.save();
        ctx.strokeStyle = Palette.Red;
        ctx.lineWidth = 1.5;
        for (const report of reports)
        {
            const at = worldToScreen(cam, report.Point);
            // The ground under it keeps the mark apart from the echoes.
            ctx.fillStyle = Palette.Ground;
            ctx.setLineDash(report.Lost ? [3, 2] : []);
            drawSymbol(ctx, at, eStandardIdentity.Hostile, FleetReports.Size);
            ctx.fill();
            ctx.stroke();
            captions.Add(FleetReports.Label(report, time), at, FleetReports.Size, Palette.Red, eCaption.Report);
        }
        ctx.restore();
    }
}
