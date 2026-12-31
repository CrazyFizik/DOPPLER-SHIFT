import { Typeface } from './Typeface';
import type { Vec2 } from '../sim/vec';
import type { ContactLabelLayout } from './ContactLabelLayout';

interface ICaption
{
    readonly Text: string;
    readonly At: Vec2;
    /** Half-height of the mark that the caption stands clear of, px. */
    readonly Clear: number;
    readonly Color: string;
    readonly Rank: number;
}

/**
 * Names of charted places, tasks and services. They are written after the captions of contacts, in the room that is
 * left, and a name without room waits for a closer view.
 */
export class ChartCaptions
{
    private readonly _captions: ICaption[] = [];

    /** A lower `rank` is written first. */
    public Add(text: string, at: Vec2, clear: number, color: string, rank: number): void
    {
        this._captions.push({ Text: text, At: at, Clear: clear, Color: color, Rank: rank });
    }

    public Draw(ctx: CanvasRenderingContext2D, layout: ContactLabelLayout): void
    {
        ctx.save();
        ctx.font = Typeface.Of(11, true);
        ctx.textAlign = 'left';
        ctx.textBaseline = 'alphabetic';
        ctx.globalAlpha = 0.85;
        for (const caption of [...this._captions].sort((a, b) => a.Rank - b.Rank))
        {
            const width = Math.ceil(ctx.measureText?.(caption.Text)?.width ?? caption.Text.length * 6.6);
            const box = layout.PlaceName(caption.At, caption.Clear, width);
            if (!box) continue;
            ctx.fillStyle = caption.Color;
            ctx.fillText(caption.Text, box.x, box.y + box.h - 3);
        }
        ctx.restore();
    }
}
