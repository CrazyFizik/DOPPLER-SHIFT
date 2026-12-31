import type { Vec2 } from '../sim/vec';
import type { Camera } from './camera';

interface ILabelBox
{
    readonly x: number;
    readonly y: number;
    readonly w: number;
    readonly h: number;
    readonly leader?: boolean;
}

interface ISymbolSpace
{
    readonly at: Vec2;
    readonly radius: number;
    readonly rival: boolean;
}

/** Screen-space reservations for a single chart frame. Positions and hit areas stay untouched. */
export class ContactLabelLayout
{
    private static readonly Margin = 2;
    private static readonly Height = 15;
    private static readonly Gap = 3;
    private readonly _symbols: ISymbolSpace[] = [];
    private readonly _placed: ILabelBox[] = [];
    private readonly _labelled: Vec2[] = [];
    private readonly _width: number;
    private readonly _height: number;
    private readonly _top: number;
    private readonly _radius: number;

    public constructor(camera: Camera, top_px = 0, radius_px = 0)
    {
        this._width = camera.widthPx;
        this._height = camera.heightPx;
        this._top = top_px;
        this._radius = radius_px;
    }

    public Reserve(at: Vec2, radius: number, rival = true): void
    {
        if (at.x >= -radius && at.x <= this._width + radius && at.y >= -radius && at.y <= this._height + radius)
        {
            this._symbols.push({ at, radius, rival });
        }
    }

    /** Opaque legends and instrument readouts take priority over the map underneath. */
    public ReserveBox(x: number, y: number, w: number, h: number): void
    {
        this._placed.push({ x, y, w, h });
    }

    /** The heading tick extends beyond the own-ship circle. Protect the short segment too. */
    public ReserveHeading(at: Vec2, heading: number, length: number): void
    {
        const x = length * Math.cos(heading);
        const y = -length * Math.sin(heading);
        this.ReserveBox(at.x + Math.min(0, x), at.y + Math.min(0, y), Math.abs(x), Math.abs(y));
    }

    public Visible(at: Vec2): boolean
    {
        if (at.x < 0 || at.x > this._width || at.y < 0 || at.y > this._height) return false;
        if (!this._radius) return true;
        const x = at.x - this._width / 2;
        const y = at.y - this._height / 2;
        return x * x + y * y <= this._radius * this._radius;
    }

    /** Try all corners. If every free corner is ambiguous, only the bracketed selection gets a label. */
    public Place(at: Vec2, radius: number, width: number, selected: boolean): ILabelBox | null
    {
        // When outlines coincide to within a stroke, the first (highest priority) caption wins.
        for (const other of this._labelled)
        {
            if (Math.abs(at.x - other.x) <= 3 && Math.abs(at.y - other.y) <= 3) return null;
        }
        const h = ContactLabelLayout.Height;
        let chosen: ILabelBox | null = null;
        // The second ring gives an inspected mark a way out of a tight cluster. A short
        // line connects the displaced caption to its bracket so it cannot pass for a neighbour.
        const corners = selected ? 8 : 4;
        for (let i = 0; i < corners; i++)
        {
            if (i === 4 && chosen) break;
            const extra = i < 4 ? 0 : 2 * radius;
            const offset = radius + ContactLabelLayout.Gap + extra;
            const x = i % 2 === 0 ? at.x + offset : at.x - offset - width;
            // Leave room for descenders below the baseline without increasing the distance
            // to the top edge of an isolated symbol. The horizontal gap protects its stroke.
            const y = i % 4 < 2 ? at.y - radius + 1 - h - extra : at.y + radius - 1 + extra;
            const box = { x, y, w: width, h };
            if (!this.Free(box)) continue;
            if (i < 4 && this.Nearest(at, box))
            {
                chosen = box;
                break;
            }
            if (selected && !chosen) chosen = { ...box, leader: true };
            if (i >= 4) break;
        }
        // A narrow arc at the rim may only fit text centred on one of the bracket's sides.
        if (!chosen && selected)
        {
            const offset = radius + ContactLabelLayout.Gap;
            const centredX = at.x - width / 2;
            const centredY = at.y - h / 2;
            for (const [x, y] of [[centredX, at.y - offset - h], [centredX, at.y + offset],
                [at.x + offset, centredY], [at.x - offset - width, centredY]])
            {
                const box = { x, y, w: width, h };
                if (!this.Free(box) || !this.Nearest(at, box)) continue;
                chosen = box;
                break;
            }
        }
        if (chosen)
        {
            this._placed.push(chosen);
            this._labelled.push(at);
        }
        return chosen;
    }

    public PlaceBearing(at: Vec2, width: number): ILabelBox | null
    {
        const h = ContactLabelLayout.Height;
        for (const dy of [0, -h, h])
        {
            for (const dx of [6, -width - 6])
            {
                const x = Math.max(3, Math.min(at.x + dx, this._width - width - 3));
                const y = Math.max(this._top + 3, Math.min(at.y - 3 + dy, this._height - 3) - h);
                const box = { x, y, w: width, h };
                if (!this.Free(box)) continue;
                this._placed.push(box);
                return box;
            }
        }
        return null;
    }

    /** The name of a place: under its mark, over it, or beside it. */
    public PlaceName(at: Vec2, clear: number, width: number): ILabelBox | null
    {
        if (!this.Visible(at)) return null;
        const h = ContactLabelLayout.Height, gap = clear + ContactLabelLayout.Gap;
        for (const [x, y] of [[at.x - width / 2, at.y + gap], [at.x - width / 2, at.y - gap - h], [at.x + gap, at.y - h / 2], [at.x - gap - width, at.y - h / 2]])
        {
            const box = { x, y, w: width, h };
            if (!this.Free(box)) continue;
            this._placed.push(box);
            return box;
        }
        return null;
    }

    /** Take the first of these upper left corners where the text has room. */
    public PlaceFirst(corners: readonly Vec2[], width: number): ILabelBox | null
    {
        for (const { x, y } of corners)
        {
            const box = { x, y, w: width, h: ContactLabelLayout.Height };
            if (!this.Free(box)) continue;
            this._placed.push(box);
            return box;
        }
        return null;
    }

    /** Clock text may change side, but must stay next to the dot it describes. */
    public PlaceTime(at: Vec2, width: number): ILabelBox | null
    {
        const h = ContactLabelLayout.Height;
        for (const y of [at.y - h - 1, at.y + 3])
        {
            for (const x of [at.x + 5, at.x - 5 - width])
            {
                const box = { x, y, w: width, h };
                if (!this.Free(box)) continue;
                this._placed.push(box);
                return box;
            }
        }
        return null;
    }

    private Free(box: ILabelBox): boolean
    {
        const margin = ContactLabelLayout.Margin;
        const right = box.x + box.w;
        const bottom = box.y + box.h;
        if (box.x < margin || box.y < this._top + margin || right > this._width - margin || bottom > this._height - margin) return false;
        if (this._radius)
        {
            // The farthest corner must also fit inside the circular clipping path.
            const dx = Math.max(this._width / 2 - box.x, right - this._width / 2);
            const dy = Math.max(this._height / 2 - box.y, bottom - this._height / 2);
            if (dx * dx + dy * dy > (this._radius - margin) ** 2) return false;
        }
        for (const other of this._placed)
        {
            if (box.x < other.x + other.w + margin && right + margin > other.x
                && box.y < other.y + other.h + margin && bottom + margin > other.y) return false;
        }
        for (const symbol of this._symbols)
        {
            const r = symbol.radius + margin;
            if (box.x < symbol.at.x + r && right > symbol.at.x - r
                && box.y < symbol.at.y + r && bottom > symbol.at.y - r) return false;
        }
        return true;
    }

    private Nearest(at: Vec2, box: ILabelBox): boolean
    {
        const own = ContactLabelLayout.DistanceSquared(at, box);
        for (const symbol of this._symbols)
        {
            if (!symbol.rival || symbol.at === at) continue;
            if (ContactLabelLayout.DistanceSquared(symbol.at, box) <= own) return false;
        }
        return true;
    }

    private static DistanceSquared(at: Vec2, box: ILabelBox): number
    {
        const dx = Math.max(box.x - at.x, 0, at.x - box.x - box.w);
        const dy = Math.max(box.y - at.y, 0, at.y - box.y - box.h);
        return dx * dx + dy * dy;
    }
}
