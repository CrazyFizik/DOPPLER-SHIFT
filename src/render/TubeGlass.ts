import { ePowerState } from '../sim/ship/enums';
import { Palette } from '../game/Palette';
import { drawPowerLoss } from './powerLoss';

/**
 * The glass of the two displays, shared by the NAV plot and the WPN scope. A hit on our ship tears the
 * picture for a moment. Without electricity the tube goes out: the picture falls into a line, then into a
 * dot, and the power loss word appears. With power the raster opens again. Everything runs on the wall
 * clock and changes only a finished picture.
 */
export class TubeGlass
{
    private static readonly Tear_ms = 420;
    private static readonly Fold_ms = 130;
    private static readonly Dot_ms = 320;
    private static readonly Word_ms = 480;
    private static readonly Open_ms = 380;
    private static readonly Settle_ms = 520;

    /** The torn picture (SETTINGS). */
    public Tears = true;
    /** The tube going out and coming on (SETTINGS). Off: the word and the plot replace each other at once. */
    public Folds = true;

    private _struck = -Infinity;
    private _power = ePowerState.On;
    private _changed = -Infinity;
    /** The last picture, kept while the tube works on it. */
    private _still: HTMLCanvasElement | null = null;
    private _stillOf: HTMLCanvasElement | null = null;

    public get Dark(): boolean { return this._power !== ePowerState.On; }

    /** A hit on our ship. */
    public Strike(now: number): void
    {
        this._struck = now;
    }

    /** Follow the ship's electricity. Call every frame, also with both displays closed. */
    public Observe(power: ePowerState, now: number): void
    {
        if (power === this._power) return;
        // A SCRAM may give way to POWER DOWN and back. The glass is dark either way.
        const wasDark = this.Dark;
        this._power = power;
        if (this.Dark === wasDark) return;
        this._changed = now;
        this._stillOf = null;
    }

    /** The dark tube. Call it in place of the plot, before anything clears the canvas. */
    public DrawDark(ctx: CanvasRenderingContext2D, width: number, height: number, now: number): void
    {
        if (this._power === ePowerState.On) return;
        const age = now - this._changed;
        if (!this.Folds || age >= TubeGlass.Word_ms)
        {
            this._still = this._stillOf = null;
            drawPowerLoss(ctx, width, height, this._power, now);
            return;
        }
        if (this._stillOf !== ctx.canvas) this.Keep(ctx);
        this.Clear(ctx, width, height);
        if (age >= TubeGlass.Dot_ms) return;
        const tall = Math.max(0.004, 1 - age / TubeGlass.Fold_ms);
        const wide = age < TubeGlass.Fold_ms ? 1 : 1 - (age - TubeGlass.Fold_ms) / (TubeGlass.Dot_ms - TubeGlass.Fold_ms);
        this.Project(ctx, width, height, wide, tall, 1 - tall);
    }

    /** Work on the finished picture: the opening raster or the torn sync of a hit. */
    public Finish(ctx: CanvasRenderingContext2D, width: number, height: number, now: number): void
    {
        if (this.Dark) return;
        const age = now - this._changed;
        if (this.Folds && age < TubeGlass.Settle_ms)
        {
            this.Keep(ctx);
            this.Clear(ctx, width, height);
            const tall = Math.min(1, 0.004 + (age / TubeGlass.Open_ms) ** 2);
            this.Project(ctx, width, height, 1, tall, 0.6 * (1 - age / TubeGlass.Settle_ms));
            return;
        }
        const torn = 1 - (now - this._struck) / TubeGlass.Tear_ms;
        if (this.Tears && torn > 0) this.Tear(ctx, width, height, torn);
        else this._still = null;
    }

    private Keep(ctx: CanvasRenderingContext2D): void
    {
        this._still ??= document.createElement('canvas');
        // Setting the size also clears it.
        this._still.width = Math.max(1, ctx.canvas.width);
        this._still.height = Math.max(1, ctx.canvas.height);
        this._still.getContext('2d')!.drawImage(ctx.canvas, 0, 0);
        this._stillOf = ctx.canvas;
    }

    private Clear(ctx: CanvasRenderingContext2D, width: number, height: number): void
    {
        ctx.fillStyle = Palette.Ground;
        ctx.fillRect(0, 0, width, height);
    }

    /** Draw the kept picture squeezed about the middle, washed out by `light`. */
    private Project(ctx: CanvasRenderingContext2D, width: number, height: number, wide: number, tall: number, light: number): void
    {
        if (!this._still || wide <= 0) return;
        const w = Math.max(3, width * wide), h = Math.max(2, height * tall);
        const x = (width - w) / 2, y = (height - h) / 2;
        ctx.drawImage(this._still, x, y, w, h);
        ctx.fillStyle = Palette.Fade(Palette.White, light);
        ctx.fillRect(x, y, w, h);
    }

    /** Bands of the picture lose their line sync and slide, with static between them. */
    private Tear(ctx: CanvasRenderingContext2D, width: number, height: number, torn: number): void
    {
        this.Keep(ctx);
        const still = this._still!;
        const scale = still.height / height;
        for (let y = 0; y < height;)
        {
            const band = Math.min(height - y, 4 + 25 * Math.random());
            const shift = (Math.random() - 0.5) * 95 * torn * torn;
            ctx.drawImage(still, 0, y * scale, still.width, band * scale, shift, y, width, band);
            y += band;
        }
        for (let i = 0; i < 700 * torn; i++)
        {
            ctx.fillStyle = Palette.Fade(Math.random() < 0.5 ? Palette.White : Palette.Echo, 0.6 * Math.random() * torn);
            ctx.fillRect(width * Math.random(), height * Math.random(), 1 + 8 * Math.random(), 1);
        }
    }
}
