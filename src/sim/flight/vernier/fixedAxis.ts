import { dot, fromAngle, length, type Vec2 } from '../../vec';
import type { GoalFrame } from '../flightPilot';
import { bangBangForTicks } from '../vector/bangBang';
import { zemProfile } from '../vector/zem';
import type { VernierView } from './pilot';
import { ePilotKind } from '../enums';

/** A hull equipped only with a fixed main engine has forward thrust. The fastest spherical transfer
 * may finish with negative axial acceleration even though a later one-way burn
 * fits. Its first fitting whole tick is at a root of an axial endpoint constraint,
 * or at the lateral drift's unique crossing time. */
export function fixedAxisTicks(k: GoalFrame, view: VernierView, first: number, dt: number, law: ePilotKind): number {
  const axis = fromAngle(view.heading);
  const across = { x: -axis.y, y: axis.x };
  const start = dot(k.w, axis);
  const finish = dot(k.u, axis);
  const offset = dot(k.r, axis);
  const change = finish - start;
  const sum = finish + start;
  const boundaries = new Set<number>([first]);
  function boundary(time: number): void {
    if (!(time > 0)) {
      return;
    }
    const tick = Math.floor(time / dt);
    for (const near of [tick - 1, tick, tick + 1, tick + 2]) {
      if (near >= first && Number.isSafeInteger(near)) {
        boundaries.add(near);
      }
    }
  }
  // Endpoint along the nose: (b*t + c)/(t*(t+dt)). Check its crossings of 0 and A.
  for (const sign of [1, -1]) {
    const b = change - sign * 3 * sum;
    const c = dt * change + sign * 6 * offset;
    if (b !== 0) {
      boundary(-c / b);
    }
    const linear = view.accel * dt - b;
    const discriminant = linear * linear + 4 * view.accel * c;
    if (discriminant < 0) {
      continue;
    }
    let root = Math.sqrt(discriminant);
    if (linear < 0) {
      root = -root;
    }
    const q = -(linear + root) / 2;
    boundary(q / view.accel);
    if (q !== 0) {
      boundary(-c / q);
    }
  }
  const w = dot(k.w, across);
  if (w !== 0) {
    boundary(dot(k.r, across) / w);
  }
  // A unidirectional drive can realize both laws at the uniform-acceleration time.
  if (sum !== 0) {
    boundary(2 * offset / sum);
  }
  // Legacy numerical slack. The factor 16 has no documented operation-count bound.
  // Replace it only after deriving that bound or checking full endpoint residuals;
  // changing this number alone would not certify the degraded-drive search.
  const slack = 16 * Number.EPSILON * (view.accel + (length(k.w) + length(k.u)) / dt);
  let earliest = Infinity;
  for (const tick of boundaries) {
    const ends = zemProfile(k, tick, dt);
    if (law === ePilotKind.BangBang && tick >= 2) {
      const plan = bangBangForTicks(k, axis, tick, dt);
      const burn = plan.axes[0];
      function forward(a: number): boolean {
        return a >= -slack && a <= view.accel + slack;
      }
      if (burn.t1 > 0 && !forward(burn.a1)) {
        continue;
      }
      if (burn.t2 > 0 && !forward(burn.a2)) {
        continue;
      }
      if (burn.switchTick && !forward(burn.switchTick.a)) {
        continue;
      }
      // No transverse control. Its zero-input motion must satisfy both endpoints.
      if (Math.abs(dot(k.r, across) - w * tick * dt) > slack * dt * dt) {
        continue;
      }
      if (Math.abs(dot(k.u, across) - w) > slack * dt) {
        continue;
      }
      earliest = Math.min(tick, earliest);
      continue;
    }
    function fits(a: Vec2): boolean {
      const forward = dot(a, axis);
      return Math.abs(dot(a, across)) <= slack && forward >= -slack && forward <= view.accel + slack;
    }
    if (tick < earliest && fits(ends.first) && fits(ends.last)) {
      earliest = tick;
    }
  }
  return earliest;
}
