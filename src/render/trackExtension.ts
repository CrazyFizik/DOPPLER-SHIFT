import { add, length, normalize, scale, sub, type Vec2 } from '../sim/vec';
import { worldToScreen, type Camera } from './camera';

/** World-space state at the end of the exact track and the waypoints still ahead of it. */
export interface TrackExtension {
  velocity: Vec2;
  waypoints: readonly Vec2[];
  /** Zero for a final stop. A coasting ship supplies its actual velocity. */
  exitVelocity: Vec2;
}

/** Distances along a screen-space ray inside one axis of the viewport. */
function slab(origin: number, direction: number, size: number): { enter: number; leave: number } | null {
  if (direction === 0) {
    if (origin < 0 || origin > size) return null;
    return { enter: -Infinity, leave: Infinity };
  }
  const a = -origin / direction;
  const b = (size - origin) / direction;
  return { enter: Math.min(a, b), leave: Math.max(a, b) };
}

/** Append the visible part of p + t·direction, for 0 ≤ t ≤ limit, in screen coordinates. */
function visibleLine(ctx: CanvasRenderingContext2D, cam: Camera, p: Vec2, direction: Vec2,
  limit: number, cursor: Vec2 | null): Vec2 | null {
  if (direction.x === 0 && direction.y === 0) return cursor;
  const x = slab(p.x, direction.x, cam.widthPx);
  const y = slab(p.y, direction.y, cam.heightPx);
  if (!x || !y) return cursor;
  const enter = Math.max(0, x.enter, y.enter);
  const leave = Math.min(limit, x.leave, y.leave);
  if (leave <= enter) return cursor;
  if (enter > 0 || !cursor || p.x !== cursor.x || p.y !== cursor.y) {
    ctx.moveTo(p.x + enter * direction.x, p.y + enter * direction.y);
  }
  const end = add(p, scale(direction, leave));
  ctx.lineTo(end.x, end.y);
  return end;
}

/** Add the visible portion of one finite world-space route leg to the caller's canvas path. */
export function appendVisibleLeg(ctx: CanvasRenderingContext2D, cam: Camera, from: Vec2, to: Vec2): void {
  const start = worldToScreen(cam, from);
  const end = worldToScreen(cam, to);
  visibleLine(ctx, cam, start, sub(end, start), 1, null);
}

function midpoint(a: Vec2, b: Vec2): Vec2 {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function inside(cam: Camera, p: Vec2): boolean {
  return p.x >= 0 && p.x <= cam.widthPx && p.y >= 0 && p.y <= cam.heightPx;
}

/** A Bézier lies inside its control hull. Discard offscreen halves before Canvas dashes
 * them; a sector-scale leg can measure millions of pixels after a zoom. */
function visibleCurve(ctx: CanvasRenderingContext2D, cam: Camera, cursor: Vec2 | null,
  a: Vec2, b: Vec2, c: Vec2, d: Vec2): Vec2 | null {
  const left = Math.min(a.x, b.x, c.x, d.x);
  const right = Math.max(a.x, b.x, c.x, d.x);
  const top = Math.min(a.y, b.y, c.y, d.y);
  const bottom = Math.max(a.y, b.y, c.y, d.y);
  if (right < 0 || left > cam.widthPx || bottom < 0 || top > cam.heightPx) return cursor;
  if (right - left <= cam.widthPx && bottom - top <= cam.heightPx && (inside(cam, a) || inside(cam, d))) {
    if (!cursor || cursor.x !== a.x || cursor.y !== a.y) ctx.moveTo(a.x, a.y);
    ctx.bezierCurveTo(b.x, b.y, c.x, c.y, d.x, d.y);
    return d;
  }
  // At a corner the control hull alone can overlap the viewport. At subpixel
  // size the chord resolves the crossing to the precision of the display.
  if (right - left <= 1 && bottom - top <= 1) {
    return visibleLine(ctx, cam, a, sub(d, a), 1, cursor);
  }
  // de Casteljau subdivision at t = 1/2 preserves the exact curve and its tangent.
  const ab = midpoint(a, b);
  const bc = midpoint(b, c);
  const cd = midpoint(c, d);
  const abc = midpoint(ab, bc);
  const bcd = midpoint(bc, cd);
  const mid = midpoint(abc, bcd);
  cursor = visibleCurve(ctx, cam, cursor, a, ab, abc, mid);
  return visibleCurve(ctx, cam, cursor, mid, bcd, cd, d);
}

function nextDistinct(points: readonly Vec2[], index: number, previous: Vec2): number {
  while (index < points.length && points[index].x === previous.x && points[index].y === previous.y) {
    index++;
  }
  return index;
}

/** Draw the estimated track and report whether a visible piece was stroked. */
export function drawTrackExtension(ctx: CanvasRenderingContext2D, cam: Camera, start: Vec2, extension: TrackExtension): boolean {
  if (cam.widthPx <= 0 || cam.heightPx <= 0) return false;
  const points = extension.waypoints;
  let from = start;
  let i = nextDistinct(points, 0, from);
  if (i === points.length && extension.exitVelocity.x === 0 && extension.exitVelocity.y === 0) return false;
  let tangent = { x: 0, y: 0 };
  if (i < points.length) tangent = scale(normalize(extension.velocity), length(sub(points[i], from)));

  let cursor: Vec2 | null = null;
  let origin = worldToScreen(cam, from);
  ctx.beginPath();
  while (i < points.length) {
    const to = points[i];
    const leg = sub(to, from);
    const distance = length(leg);
    const next = nextDistinct(points, i + 1, to);
    let arrival: Vec2;
    if (next < points.length) {
      // The turn bisector shrinks to zero at a reversal. Limiting the common tangent
      // to the shorter leg keeps a long approach from overshooting a short exit.
      const outgoing = sub(points[next], to);
      arrival = scale(add(normalize(leg), normalize(outgoing)), Math.min(distance, length(outgoing)) / 2);
    } else {
      arrival = scale(normalize(extension.exitVelocity), distance);
    }
    // Endpoint derivatives of a cubic Bézier are three times its control handles.
    const first = worldToScreen(cam, add(from, scale(tangent, 1 / 3)));
    const second = worldToScreen(cam, sub(to, scale(arrival, 1 / 3)));
    const end = worldToScreen(cam, to);
    cursor = visibleCurve(ctx, cam, cursor, origin, first, second, end);
    origin = end;
    from = to;
    tangent = arrival;
    i = next;
  }
  const exit = normalize(extension.exitVelocity);
  cursor = visibleLine(ctx, cam, origin, { x: exit.x, y: -exit.y }, Infinity, cursor);
  if (!cursor) return false;
  ctx.stroke();
  return true;
}
