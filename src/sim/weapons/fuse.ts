import { add, length, scale, sub, type Vec2 } from '../vec';

/** One physical burst, shared by damage resolution and the bridge's permitted visual effects. */
export interface TorpedoDetonation {
  id: number;
  ownerId: number;
  homing: number | null;
  pos: Vec2;
  time: number;
}

/** Linear position on the actual endpoints of one fixed simulation step. */
export function positionAt(before: Vec2, after: Vec2, fraction: number): Vec2 {
  return add(before, scale(sub(after, before), fraction));
}

/**
 * Relative motion through a sphere. Times are fractions of the step; Infinity means no crossing.
 * `from` clips the active interval, so a pass before arming cannot trip the fuse retrospectively.
 * `exit` is the first instant clear of the launcher, possibly `from` itself. A later crossing
 * still has an interval from `entry` to `insideUntil` with relative travel measured in km.
 */
export function spherePass(start: Vec2, end: Vec2, radius: number, from = 0) {
  const motion = sub(end, start);
  const rate = motion.x * motion.x + motion.y * motion.y;
  const dot = start.x * motion.x + start.y * motion.y;
  const minimum = rate > 0 ? -dot / rate : -Infinity;
  const closest = Math.max(from, Math.min(1, minimum));
  // Count a turn from closing to opening once, including a minimum on the start boundary.
  const passed = minimum >= from && minimum < 1;
  const distance = length(add(start, scale(motion, closest)));
  const atStart = length(add(start, scale(motion, from)));
  let entry = atStart <= radius ? from : Infinity;
  let outward = Infinity;
  if (rate > 0) {
    const c = start.x * start.x + start.y * start.y - radius * radius;
    const discriminant = dot * dot - rate * c;
    if (discriminant >= 0) {
      const root = Math.sqrt(discriminant);
      const enter = (-dot - root) / rate;
      const leave = (-dot + root) / rate;
      if (entry === Infinity && enter >= from && enter <= 1) entry = enter;
      if (leave >= from && leave <= 1) outward = leave;
    }
  }
  const exit = atStart >= radius ? from : outward;
  return { entry, exit, insideUntil: Math.min(1, outward), travelSquared: rate,
    closest, distance, passed, opening: rate > 0 && dot + rate * from >= 0 };
}
