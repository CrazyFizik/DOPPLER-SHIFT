import { FuelReserve } from '../game/FuelReserve';
import { Palette } from '../game/Palette';
import type { ShipView } from '../sim/ship/view';
import { length, toBearingDeg, type Vec2 } from '../sim/vec';
import { OwnVector, type IOwnMotion } from './OwnVector';
import { Typeface } from './Typeface';

interface IBox
{
    /** The middle of the box, pixels from the middle of the scope. */
    readonly x: number;
    readonly y: number;
    readonly w: number;
    readonly h: number;
}

/** A course on the rim. The box holds its number. A mark without one keeps the pointer alone. */
export interface ICourseMark
{
    readonly bearing: number;
    readonly ordered: boolean;
    readonly box: IBox | null;
}

/**
 * The frame of the WPN scope: angles on the rim, numbers in the two lower corners.
 *
 * A filled pointer with its number is the course the ship flies. An open one, in the colour of an order, is
 * the ordered course. On course the open pointer goes out, so a turn shows without reading.
 * The numbers stand in the row of the printed bearings and take the place of those they would cover.
 */
export class ScopeBezel
{
    /** The sizes of the pointers, courses and readouts belong to a scope of this radius. A bigger scope gets bigger ones. */
    private static readonly DesignRadius_px = 315;
    private static readonly Pointer_px = { half: 7, long: 11 };
    private static readonly Gap_px = 2;
    /** The printed scale keeps the size of the captions on the scope. */
    private static readonly Printed_px = 11;
    /** A printed bearing this close to a course number reads as part of it. */
    private static readonly Clear_px = 6;
    private static readonly Course_px = 13;
    /** Distance of the corner readouts from the left and right edges: in line with the keys above. */
    private static readonly Edge_px = 10;

    private readonly _center: Vec2;
    private readonly _radius: number;
    private readonly _scale: number;

    public constructor(center: Vec2, radius: number)
    {
        this._center = center;
        this._radius = radius;
        this._scale = Math.max(1, Math.min(1.5, radius / ScopeBezel.DesignRadius_px));
    }

    /** `width_px`: the width of a three-digit number in the course face. */
    public Marks(course: number | null, ordered: number | null, width_px: number): ICourseMark[]
    {
        const marks: ICourseMark[] = [];
        const w = width_px + 8 * this._scale;
        const h = (ScopeBezel.Course_px + 4) * this._scale;
        if (course !== null) marks.push({ bearing: course, ordered: false, box: this.Outside(course, w, h) });
        if (ordered === null) return marks;
        const box = this.Outside(ordered, w, h);
        if (course === null) return [{ bearing: ordered, ordered: true, box }];
        const apart = Math.abs((ordered - course + 540) % 360 - 180) * Math.PI / 180 * this._radius;
        if (apart <= 2 * ScopeBezel.Pointer_px.half * this._scale) return marks;
        marks.push({ bearing: ordered, ordered: true, box: ScopeBezel.Overlap(box, marks[0].box!) ? null : box });
        return marks;
    }

    /** The printed bearings that stay readable beside the marks. */
    public Printed(marks: readonly ICourseMark[], width_px: number): { bearing: number; box: IBox }[]
    {
        const printed: { bearing: number; box: IBox }[] = [];
        for (let bearing = 0; bearing < 360; bearing += 30)
        {
            const box = this.Outside(bearing, width_px, ScopeBezel.Printed_px);
            if (!marks.some(mark => mark.box && ScopeBezel.Overlap(mark.box, box, ScopeBezel.Clear_px))) printed.push({ bearing, box });
        }
        return printed;
    }

    public Draw(ctx: CanvasRenderingContext2D, view: ShipView, motion: IOwnMotion, width: number, height: number): void
    {
        const course = OwnVector.Course(view.own.vel);
        ctx.save();
        ctx.translate(this._center.x, this._center.y);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = Typeface.Of(ScopeBezel.Course_px * this._scale, true);
        const marks = this.Marks(course === null ? null : toBearingDeg(course), motion.ordered === null ? null : toBearingDeg(motion.ordered),
            ctx.measureText('000').width);
        for (const mark of marks) this.DrawMark(ctx, mark);
        ctx.font = Typeface.Of(ScopeBezel.Printed_px);
        ctx.fillStyle = Palette.Text;
        for (const { bearing, box } of this.Printed(marks, ctx.measureText('000').width))
        {
            ctx.fillText(ScopeBezel.Number(bearing), box.x, box.y);
        }
        ctx.restore();

        ctx.save();
        this.DrawReadout(ctx, 'left', ScopeBezel.Edge_px, height, 'SPD KM/S', length(view.own.vel).toFixed(3), Palette.Bright);
        this.DrawReadout(ctx, 'right', width - ScopeBezel.Edge_px, height, 'ΔV KM/S', motion.deltaV.toFixed(1),
            FuelReserve.Empty(view) ? Palette.Red : FuelReserve.Low(view) ? Palette.Amber : Palette.Bright);
        ctx.restore();
    }

    private static Number(bearing: number): string
    {
        return String(Math.round(bearing) % 360).padStart(3, '0');
    }

    /** `room`: how close the boxes may come before they count as one on the other, px. */
    private static Overlap(a: IBox, b: IBox, room = 0): boolean
    {
        return Math.abs(a.x - b.x) < (a.w + b.w) / 2 + room && Math.abs(a.y - b.y) < (a.h + b.h) / 2 + room;
    }

    /** The nearest place outside the rim for a box centred on this bearing. */
    private Outside(bearing: number, w: number, h: number): IBox
    {
        const angle = bearing * Math.PI / 180;
        const x = Math.sin(angle);
        const y = -Math.cos(angle);
        const reach = this._radius + ScopeBezel.Gap_px;
        const across = Math.abs(x);
        const up = Math.abs(y);
        // The corner that faces the middle meets the circle, unless the box straddles an axis: then its edge does.
        const inward = (across * w + up * h) / 2;
        let distance = inward + Math.sqrt(inward * inward - (w * w + h * h) / 4 + reach * reach);
        if (distance * across < w / 2) distance = (reach + h / 2) / up;
        else if (distance * up < h / 2) distance = (reach + w / 2) / across;
        return { x: distance * x, y: distance * y, w, h };
    }

    private DrawMark(ctx: CanvasRenderingContext2D, { bearing, ordered, box }: ICourseMark): void
    {
        const half = ScopeBezel.Pointer_px.half * this._scale;
        const long = ScopeBezel.Pointer_px.long * this._scale;
        const ink = ordered ? Palette.Teal : Palette.Bright;
        ctx.save();
        ctx.rotate(bearing * Math.PI / 180);
        ctx.beginPath();
        ctx.moveTo(0, -this._radius);
        ctx.lineTo(-half, long - this._radius);
        ctx.lineTo(half, long - this._radius);
        ctx.closePath();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = ink;
        ctx.fillStyle = ordered ? Palette.Ground : ink;
        ctx.fill();
        ctx.stroke();
        ctx.restore();
        if (!box) return;
        ctx.fillStyle = ink;
        if (!ordered)
        {
            ctx.fillRect(box.x - box.w / 2, box.y - box.h / 2, box.w, box.h);
            ctx.fillStyle = Palette.Ground;
        }
        ctx.fillText(ScopeBezel.Number(bearing), box.x, box.y + 1);
    }

    private DrawReadout(ctx: CanvasRenderingContext2D, side: 'left' | 'right', x: number, height: number, name: string, value: string, color: string): void
    {
        ctx.textAlign = side;
        ctx.textBaseline = 'alphabetic';
        ctx.font = Typeface.Of(12 * this._scale);
        ctx.fillStyle = Palette.Dim;
        ctx.fillText(name, x, height - 4 - 21 * this._scale);
        ctx.font = Typeface.Of(18 * this._scale, true);
        ctx.fillStyle = color;
        ctx.fillText(value, x, height - 4);
    }
}
