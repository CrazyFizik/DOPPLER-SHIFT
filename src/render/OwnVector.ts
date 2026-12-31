import { Palette } from '../game/Palette';
import { length, type Vec2 } from '../sim/vec';

/** What the autopilot was told, for the WPN scope. */
export interface IOwnMotion
{
    /** The ordered course: of a course order, else toward the ordered point. An angle as in `angleOf`, null without an order. */
    readonly ordered: number | null;
    /** TV: the velocity the autopilot is taking the ship to, km/s. Null when it steers for none. */
    readonly target: Vec2 | null;
    /** The cruise speed of the ship, km/s: the scale of both vectors. */
    readonly cruise: number;
    /** Main-engine Δv left, km/s. */
    readonly deltaV: number;
}

/** The ends of the velocity and of TV, screen pixels from our ship. */
export interface IVectorTips
{
    readonly now: Vec2;
    /** Null without a target velocity and once it is reached. */
    readonly target: Vec2 | null;
    /** The two lines point apart, so the way from the one end to the other is worth a line. */
    readonly apart: boolean;
}

/**
 * Our motion on the WPN scope: two vectors from our ship. They are a speed gauge, not a distance: the cruise
 * speed reaches half the radius on every RANGE, so the middle ring is the cruise speed.
 *  - The velocity: solid, with a tick across its tip.
 *  - TV: dashed, in the colour of an order, on the ordered course. Its length is the ordered speed.
 *  - The closing line: dotted, from the one end to the other. It is the change of velocity still to make and
 *    shrinks as the drive works. Along one course the longer vector shows the difference by itself.
 * The velocity turns and grows until it covers TV. A click sets TV on the same scale (`Pick`).
 */
export class OwnVector
{
    /** The cruise speed on the scope, as a share of its radius. */
    private static readonly CruiseShare = 0.5;
    /** Slower than this the ship lies still: its velocity has no direction worth showing, km/s. */
    private static readonly Still_kms = 0.001;
    private static readonly Tick_px = 6;
    /** A click on our own symbol is a stop, not a crawl. */
    private static readonly Stop_px = 9;
    /** Closer than this two marks are one. */
    private static readonly Reached_px = 3;

    /** The direction of travel, or null when the ship lies still. */
    public static Course(velocity: Vec2): number | null
    {
        return length(velocity) > OwnVector.Still_kms ? Math.atan2(velocity.y, velocity.x) : null;
    }

    /** The direction to an ordered point, or null when the ship is on it. */
    public static Toward(from: Vec2, point: Vec2): number | null
    {
        const x = point.x - from.x;
        const y = point.y - from.y;
        return Math.hypot(x, y) > 1 ? Math.atan2(y, x) : null;
    }

    /**
     * The velocity whose vector would end at this offset from our ship, screen pixels, in cruise speeds. The
     * middle ring and everything beyond is the cruise speed: no order is faster.
     */
    public static Pick(x: number, y: number, radius: number): Vec2
    {
        const reach = Math.hypot(x, y);
        if (reach <= OwnVector.Stop_px) return { x: 0, y: 0 };
        const share = Math.min(1, reach / (OwnVector.CruiseShare * radius)) / reach;
        return { x: x * share, y: -y * share };
    }

    /**
     * TV takes its length from the flown preview and keeps the ordered course, as the pointer on the rim
     * does. Without an order it keeps the direction of the preview.
     * `pxPerKms`: the length of one km/s.
     */
    public static Tips(velocity: Vec2, target: Vec2 | null, ordered: number | null, pxPerKms: number): IVectorTips
    {
        const now = OwnVector.Tip(velocity, pxPerKms);
        if (!target) return { now, target: null, apart: false };
        const speed = length(target);
        const goal = OwnVector.Tip(ordered === null ? target : { x: speed * Math.cos(ordered), y: speed * Math.sin(ordered) }, pxPerKms);
        if (Math.hypot(goal.x - now.x, goal.y - now.y) < OwnVector.Reached_px) return { now, target: null, apart: false };
        const beside = Math.abs(now.x * goal.y - now.y * goal.x) / Math.max(1, length(goal));
        return { now, target: goal, apart: beside >= OwnVector.Reached_px };
    }

    /** Draw inside the clip of the scope: above twice the cruise speed a vector leaves the picture. */
    public static Draw(ctx: CanvasRenderingContext2D, center: Vec2, radius: number,
        own: { readonly vel: Vec2 }, motion: IOwnMotion): void
    {
        const { now, target, apart } = OwnVector.Tips(own.vel, motion.target, motion.ordered, OwnVector.CruiseShare * radius / motion.cruise);
        const ship = { x: 0, y: 0 };
        ctx.save();
        ctx.translate(center.x, center.y);
        ctx.lineWidth = 1.5;
        if (target)
        {
            ctx.strokeStyle = Palette.Teal;
            ctx.setLineDash([8, 5]);
            OwnVector.Line(ctx, ship, target);
        }
        ctx.strokeStyle = Palette.Bright;
        if (target && apart)
        {
            ctx.setLineDash([2, 3]);
            OwnVector.Line(ctx, now, target);
        }
        const size = length(now);
        if (size > 2)
        {
            const across = { x: -OwnVector.Tick_px * now.y / size, y: OwnVector.Tick_px * now.x / size };
            ctx.setLineDash([]);
            ctx.lineWidth = 2;
            OwnVector.Line(ctx, ship, now);
            OwnVector.Line(ctx, { x: now.x - across.x, y: now.y - across.y }, { x: now.x + across.x, y: now.y + across.y });
        }
        ctx.restore();
    }

    private static Tip(velocity: Vec2, pxPerKms: number): Vec2
    {
        return { x: velocity.x * pxPerKms, y: -velocity.y * pxPerKms };
    }

    private static Line(ctx: CanvasRenderingContext2D, from: Vec2, to: Vec2): void
    {
        ctx.beginPath();
        ctx.moveTo(from.x, from.y);
        ctx.lineTo(to.x, to.y);
        ctx.stroke();
    }
}
