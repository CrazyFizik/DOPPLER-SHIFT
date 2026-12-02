import { add, vec, type Vec2 } from '../sim/vec';

// From a metre per pixel on the hull to a thousand kilometres per pixel on the sector plot.
export const MIN_KM_PER_PX = 0.001;
export const MAX_KM_PER_PX = 1000;
export type ZoomDirection = 'in' | 'out';

/**
 * Plot camera in CSS pixels (screen y grows downward, world y is north).
 * Device pixel ratio is applied only by the canvas transform, never here.
 */
export interface Camera {
  center: Vec2;
  kmPerPx: number;
  widthPx: number;
  heightPx: number;
  /** World-space offset from the followed ship to the centre; null while panning freely. */
  followOffset: Vec2 | null;
  /** The widest view allowed, km across the longer side: the plot shows no farther than its radar. */
  maxSpanKm?: number;
}

/** The coarsest scale this camera may zoom out to. */
export function maxKmPerPx(c: Camera): number {
  if (!c.maxSpanKm) return MAX_KM_PER_PX;
  return Math.min(MAX_KM_PER_PX, c.maxSpanKm / Math.max(1, c.widthPx, c.heightPx));
}

export function followShip(c: Camera, ship: Vec2): Camera {
  return c.followOffset ? { ...c, center: add(ship, c.followOffset) } : c;
}

export function recenterOnShip(c: Camera, ship: Vec2): Camera {
  return { ...c, center: { ...ship }, followOffset: vec(0, 0) };
}

export const worldToScreen = (c: Camera, p: Vec2): Vec2 => ({
  x: (p.x - c.center.x) / c.kmPerPx + c.widthPx / 2,
  y: c.heightPx / 2 - (p.y - c.center.y) / c.kmPerPx,
});

export const screenToWorld = (c: Camera, s: Vec2): Vec2 => ({
  x: (s.x - c.widthPx / 2) * c.kmPerPx + c.center.x,
  y: (c.heightPx / 2 - s.y) * c.kmPerPx + c.center.y,
});

/** Zooms by factor (< 1 zooms in) keeping the world point under screenPt fixed. */
export function zoomAt(c: Camera, screenPt: Vec2, factor: number): Camera {
  const kmPerPx = Math.min(maxKmPerPx(c), Math.max(MIN_KM_PER_PX, c.kmPerPx * factor));
  if (kmPerPx === c.kmPerPx) return c;
  const change = c.kmPerPx - kmPerPx;
  const shift = vec((screenPt.x - c.widthPx / 2) * change, (c.heightPx / 2 - screenPt.y) * change);
  return {
    ...c,
    kmPerPx,
    center: add(c.center, shift),
    followOffset: c.followOffset && add(c.followOffset, shift),
  };
}

/**
 * One map zoom step: the plot width halves or doubles, rounded to whole kilometres (to metres below
 * one kilometre) so WIDTH reads cleanly. Anchored at the plot centre unless the pointer supplies one.
 */
export function zoomStep(c: Camera, direction: ZoomDirection, screenPt = vec(c.widthPx / 2, c.heightPx / 2)): Camera {
  const widthKm = Math.max(1, c.widthPx) * c.kmPerPx;
  const raw = direction === 'in' ? widthKm / 2 : widthKm * 2;
  const next = raw >= 1 ? Math.round(raw) : Math.round(raw * 1000) / 1000;
  return zoomAt(c, screenPt, next / widthKm);
}
