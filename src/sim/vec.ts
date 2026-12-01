// 2D vector helpers. World frame: x = east, y = north, units km.
// Internal angles: radians counter-clockwise from east (+x).
// Displayed bearings: degrees clockwise from north, [0, 360).

export interface Vec2 {
  x: number;
  y: number;
}

export const vec = (x: number, y: number): Vec2 => ({ x, y });

export const add = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x + b.x, y: a.y + b.y });

export const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });

export const scale = (a: Vec2, k: number): Vec2 => ({ x: a.x * k, y: a.y * k });

export const dot = (a: Vec2, b: Vec2): number => a.x * b.x + a.y * b.y;

export const length = (a: Vec2): number => Math.hypot(a.x, a.y);

export function normalize(a: Vec2): Vec2 {
  const len = length(a);
  return len > 0 ? { x: a.x / len, y: a.y / len } : { x: 0, y: 0 };
}

export const fromAngle = (rad: number, len = 1): Vec2 => ({ x: Math.cos(rad) * len, y: Math.sin(rad) * len });

export const angleOf = (a: Vec2): number => Math.atan2(a.y, a.x);

/** Wraps an angle into (-π, π]. */
export function wrapAngle(rad: number): number {
  const twoPi = 2 * Math.PI;
  let r = rad % twoPi;
  if (r <= -Math.PI) r += twoPi;
  else if (r > Math.PI) r -= twoPi;
  return r;
}

/** Internal angle (CCW from east) → nautical bearing in degrees (CW from north), [0, 360). */
export function toBearingDeg(rad: number): number {
  const b = 90 - (rad * 180) / Math.PI;
  return ((b % 360) + 360) % 360;
}

export const deg = (d: number): number => (d * Math.PI) / 180;
