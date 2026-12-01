import { add, angleOf, dot, length, scale, sub, type Vec2 } from '../../vec';
import type { GoalFrame } from '../flightPilot';
import { rateLimitedCoastTicks, type RateLimitedView } from './dynamics';

export interface BurnArc {
  readonly first: number;
  readonly end: number;
  readonly initial: Readonly<Vec2>;
  readonly increment: Readonly<Vec2>;
}

/** Powered intervals are [first,end). In the gaps the nose turns with the engine off. */
export interface BurnPlan {
  readonly ticks: number;
  readonly arcs: readonly BurnArc[];
}

export function accelerationAt(arc: BurnArc, tick: number): Vec2 {
  return add(arc.initial, scale(arc.increment, tick - arc.first));
}

/** Discrete least-effort ZEM/ZEV solution on the specified active ticks. The centred
 * moments avoid subtracting nearly identical large numbers after a long initial coast. */
function solve(frame: GoalFrame, ticks: number, dt: number, wait: number, gapStart: number, gapEnd: number): BurnPlan | null {
  const left = gapStart - wait;
  const right = ticks - gapEnd;
  const count = left + right;
  if (left < 0 || right < 0 || count < 2) {
    return null;
  }
  const leftCentre = (wait + gapStart - 1) / 2;
  const rightCentre = (gapEnd + ticks - 1) / 2;
  const centre = (left * leftCentre + right * rightCentre) / count;
  // Sum (k - centre)^2 within both arcs and between their two centres.
  const spread = (left * (left * left - 1) + right * (right * right - 1)) / 12
    + left * right / count * (rightCentre - leftCentre) ** 2;
  const change = sub(frame.u, frame.w);
  const mean = scale(change, 1 / (count * dt));
  const miss = sub(frame.r, scale(frame.w, ticks * dt));
  const residual = sub(miss, scale(change, (ticks - centre - 0.5) * dt));
  const increment = scale(residual, -1 / (dt * dt * spread));
  const arcs: BurnArc[] = [];
  if (left > 0) {
    arcs.push({ first: wait, end: gapStart, initial: add(mean, scale(increment, wait - centre)), increment });
  }
  if (right > 0) {
    arcs.push({ first: gapEnd, end: ticks, initial: add(mean, scale(increment, gapEnd - centre)), increment });
  }
  return { ticks, arcs };
}

/** Advance ignition if solving the moments changes the direction of the initial burn.
 * The wait grows only while necessary; a half-turn can reach any heading. */
function solveFirstTurn(frame: GoalFrame, ticks: number, dt: number, heading: number, rate: number,
  gapStart: number, gapEnd: number): BurnPlan | null {
  let wait = 0;
  while (wait < gapStart) {
    const plan = solve(frame, ticks, dt, wait, gapStart, gapEnd);
    if (!plan) {
      return null;
    }
    const first = plan.arcs[0];
    if (length(first.initial) === 0) {
      return plan;
    }
    const required = rateLimitedCoastTicks(rate, angleOf(first.initial) - heading, dt);
    if (wait >= required) {
      return plan;
    }
    wait = required;
  }
  return null;
}

/** The fastest angle change along a line occurs on the segment with midpoint closest to
 * the projection of the origin. Check its adjacent whole ticks, including an exact zero. */
function untrackableTurn(arc: BurnArc, rate: number, dt: number): number | null {
  if (rate * dt >= Math.PI) {
    return null;
  }
  const slopeSquared = dot(arc.increment, arc.increment);
  if (arc.end - arc.first < 2 || slopeSquared === 0) {
    return null;
  }
  const closest = arc.first - dot(arc.initial, arc.increment) / slopeSquared;
  const centre = Math.max(arc.first, Math.min(arc.end - 1, closest));
  const first = Math.max(arc.first, Math.floor(centre - 0.5));
  const last = Math.min(arc.end - 2, Math.ceil(centre - 0.5));
  for (let k = first; k <= last; k++) {
    const a = accelerationAt(arc, k);
    const b = accelerationAt(arc, k + 1);
    if (length(a) === 0 || length(b) === 0 || rateLimitedCoastTicks(rate, angleOf(b) - angleOf(a), dt) > 1) {
      return Math.round(centre);
    }
  }
  return null;
}

function flyable(plan: BurnPlan, rate: number, dt: number, limit: number): boolean {
  for (const arc of plan.arcs) {
    if (length(arc.initial) > limit || length(accelerationAt(arc, arc.end - 1)) > limit) {
      return false;
    }
    if (untrackableTurn(arc, rate, dt) !== null) {
      return false;
    }
  }
  return true;
}

/** Price one earlier arrival from the measured state without searching for a new
 * transfer. Keep the remaining coasts, including the braking slew. A change of
 * one tick is the smallest change the ship can actually execute. */
export function advanceBurnPlan(plan: BurnPlan, remaining: number, view: RateLimitedView,
  frame: GoalFrame, dt: number): BurnPlan | null {
  const now = plan.ticks - remaining;
  const last = plan.arcs[plan.arcs.length - 1];
  if (!last) {
    return null;
  }
  const tail = plan.ticks - last.end;
  const end = remaining - tail - 1;
  if (end < 2) {
    return null;
  }
  let poweredGoal = frame;
  if (tail > 0) {
    poweredGoal = { ...frame, r: sub(frame.r, scale(frame.u, tail * dt)) };
  }
  const first = plan.arcs[0];
  let wait = Math.max(0, last.first - now);
  let pivot = end;
  let gap = 0;
  if (first !== last && first.end > now) {
    wait = Math.max(0, first.first - now);
    pivot = first.end - now;
    gap = last.first - first.end;
  }
  // Try trimming the last burn, then the first. Both choices satisfy the
  // same two endpoint conditions; their directions and peak thrust differ.
  for (let cut = 0; cut <= 1; cut++) {
    const split = pivot - cut;
    if (split < wait || split + gap > end || (cut > 0 && gap === 0)) {
      continue;
    }
    const candidate = solve(poweredGoal, end, dt, wait, split, split + gap);
    if (!candidate || !flyable(candidate, view.turnRate, dt, view.accel)) {
      continue;
    }
    let heading = view.heading;
    let previousEnd = 0;
    let canTurn = true;
    for (const arc of candidate.arcs) {
      const turn = rateLimitedCoastTicks(view.turnRate, angleOf(arc.initial) - heading, dt);
      if (length(arc.initial) > 0 && turn > arc.first - previousEnd) {
        canTurn = false;
        break;
      }
      previousEnd = arc.end;
      heading = angleOf(accelerationAt(arc, arc.end - 1));
    }
    if (canTurn) {
      return { ticks: end + tail, arcs: candidate.arcs };
    }
  }
  return null;
}

/**
 * Construct a finite, executable upper time for the general waypoint search. Use two
 * equally long powered arcs and solve the same affine moment equations over both.
 * Increase the intervening coast until the thrust directions vary slowly enough.
 *
 * With a long coast C the middle velocity tends to zero, since the total displacement
 * is fixed. Adding another coast C before ignition or after cutoff changes that limit
 * to -w or -u respectively. Pick the option keeping both limiting impulses away from
 * zero, so each burn direction is well-defined even on a start from rest or a stop.
 */
export function coastTransfer(frame: GoalFrame, dt: number, rate: number, limit: number, earliest = 1): BurnPlan | null {
  const turn = rateLimitedCoastTicks(rate, Math.PI, dt);
  if (!Number.isSafeInteger(turn) || !(limit > 0)) {
    return null;
  }
  const choices = [
    { extra: 'none', cruise: { x: 0, y: 0 } },
    { extra: 'before', cruise: scale(frame.w, -1) },
    { extra: 'after', cruise: scale(frame.u, -1) },
  ];
  let extra = 'none';
  let smallerImpulse = 0;
  let totalImpulse = 0;
  for (const choice of choices) {
    const initial = length(sub(choice.cruise, frame.w));
    const terminal = length(sub(frame.u, choice.cruise));
    const smaller = Math.min(initial, terminal);
    if (smaller > smallerImpulse) {
      smallerImpulse = smaller;
      totalImpulse = initial + terminal;
      extra = choice.extra;
    }
  }
  if (smallerImpulse === 0) {
    return null; // Both endpoints at rest are handled by the symmetric transfer.
  }
  // Give each arc the time to deliver the sum of both limiting impulses. Each then has
  // strictly spare thrust as C grows, and the slope across either arc tends to zero.
  // For a long displacement also give the burns the acceleration timescale sqrt(d/A).
  // A tiny endpoint velocity then does not force a long trip into single-tick impulses.
  const duration = Math.max(totalImpulse / limit, Math.sqrt(length(frame.r) / limit));
  const burn = Math.max(1, Math.ceil(duration / dt));
  let coast = Math.max(1, turn);
  for (;;) {
    let wait = turn;
    let tail = 0;
    if (extra === 'before') {
      wait += coast;
    } else if (extra === 'after') {
      tail = coast;
    }
    const gap = wait + burn;
    const cutoff = gap + coast + burn;
    const ticks = cutoff + tail;
    if (!Number.isSafeInteger(ticks)) {
      return null;
    }
    if (ticks >= earliest) {
      const target = sub(frame.r, scale(frame.u, tail * dt));
      const plan = solve({ ...frame, r: target }, cutoff, dt, wait, gap, gap + coast);
      if (plan && flyable(plan, rate, dt, limit)) {
        // The initial and internal coasts each allow a full half-turn, from any heading.
        return { ticks, arcs: plan.arcs };
      }
    }
    coast *= 2;
  }
}

/** Straight rest-to-rest transfers have fixed turn directions. Reserve the starting slew
 * and a half-turn at the midpoint, with the two burn lengths differing by at most one.
 * For each parity the peak strictly decreases as we add a tick to each end. In midpoint
 * coordinates let d be the outer sample, B the active count and S their centred sum of
 * squares. Peak is proportional to (d + |mean|)/S. For even B the mean is zero; for odd
 * B its magnitude is gap/(2B). Adding the symmetric pair at ±(d+1) grows the numerator
 * by at most one and S by at least 2(d+1)². Since S <= B*d² and B <= 2d+1, the ratio falls. */
export function restToRestProfile(frame: GoalFrame, dt: number, heading: number, rate: number,
  limit: number, from: number): BurnPlan | null {
  const wait = rateLimitedCoastTicks(rate, angleOf(frame.r) - heading, dt);
  const gap = rateLimitedCoastTicks(rate, Math.PI, dt);
  const coast = wait + gap;
  function fit(burn: number): BurnPlan | null {
    const pivot = wait + Math.floor(burn / 2);
    const plan = solve(frame, coast + burn, dt, wait, pivot, pivot + gap);
    if (!plan) {
      return null;
    }
    for (const arc of plan.arcs) {
      if (length(arc.initial) > limit || length(accelerationAt(arc, arc.end - 1)) > limit) {
        return null;
      }
    }
    return plan;
  }
  const minimum = Math.max(2, from - coast);
  let best: BurnPlan | null = null;
  for (const burn of [minimum, minimum + 1]) {
    let lower = -1;
    let upper = 0;
    let plan = fit(burn);
    while (!plan) {
      lower = upper;
      upper = 2 * upper + 1;
      const ticks = burn + 2 * upper;
      if (!Number.isSafeInteger(ticks + coast)) {
        break;
      }
      plan = fit(ticks);
    }
    if (!plan) {
      continue;
    }
    while (upper - lower > 1) {
      const middle = lower + Math.floor((upper - lower) / 2);
      const candidate = fit(burn + 2 * middle);
      if (candidate) {
        upper = middle;
        plan = candidate;
      } else {
        lower = middle;
      }
    }
    if (!best || plan.ticks < best.ticks) {
      best = plan;
    }
  }
  return best;
}

/** At the front edge the gap starts just after the first powered tick. Moving this gap
 * changes the first thrust direction and hence the initial coast too. Solve the two
 * together; the wait remains bounded by the dark ticks of a half-turn. */
function frontEdgeProfile(frame: GoalFrame, ticks: number, dt: number, heading: number, rate: number,
  duration: number): BurnPlan | null {
  let wait = 0;
  while (wait + 1 + duration < ticks) {
    const from = wait + 1;
    const plan = solve(frame, ticks, dt, wait, from, from + duration);
    if (!plan) {
      return null;
    }
    const required = rateLimitedCoastTicks(rate, angleOf(plan.arcs[0].initial) - heading, dt);
    if (wait >= required) {
      return plan;
    }
    wait = required;
  }
  return null;
}

/** Try the no-gap arc, then place an interior gap at its fastest turn when needed.
 * Its candidate lengths are the slew across that arc, a half-turn and the actual slew
 * required across each newly solved gap. Distinct integer gap lengths form a finite set.
 * Other placements of an interior coast are outside this guidance family's search. */
export function waypointProfile(frame: GoalFrame, ticks: number, dt: number, heading: number,
  rate: number, limit: number): BurnPlan | null {
  const direct = solveFirstTurn(frame, ticks, dt, heading, rate, ticks, ticks);
  if (!direct) {
    return null;
  }
  const arc = direct.arcs[0];
  const pivot = untrackableTurn(arc, rate, dt);
  if (pivot === null) {
    if (length(arc.initial) <= limit && length(accelerationAt(arc, ticks - 1)) <= limit) {
      return direct;
    }
    return null;
  }
  const halfTurn = rateLimitedCoastTicks(rate, Math.PI, dt);
  const sweep = angleOf(accelerationAt(arc, ticks - 1)) - angleOf(arc.initial);
  const firstLength = Math.max(1, rateLimitedCoastTicks(rate, sweep, dt));
  const lengths = new Set([firstLength, halfTurn]);
  for (const duration of lengths) {
    // Near an endpoint the turnaround can take longer than the unmodified arc that
    // follows it. Keep at least one burn tick on each side, then solve its actual moments.
    const centreStart = pivot - Math.floor(duration / 2);
    let plan: BurnPlan | null;
    if (centreStart <= arc.first + 1) {
      plan = frontEdgeProfile(frame, ticks, dt, heading, rate, duration);
    } else {
      const from = Math.min(ticks - duration - 1, centreStart);
      if (from <= arc.first) {
        continue;
      }
      plan = solveFirstTurn(frame, ticks, dt, heading, rate, from, from + duration);
    }
    if (!plan || plan.arcs.length !== 2) {
      continue;
    }
    const before = plan.arcs[0];
    const after = plan.arcs[1];
    const angle = angleOf(after.initial) - angleOf(accelerationAt(before, before.end - 1));
    const required = rateLimitedCoastTicks(rate, angle, dt);
    if (duration >= required && flyable(plan, rate, dt, limit)) {
      return plan;
    }
    if (required > 0) {
      lengths.add(required);
    }
  }
  return null;
}
