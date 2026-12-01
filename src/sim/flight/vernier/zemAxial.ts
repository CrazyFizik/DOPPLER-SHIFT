import { add, angleOf, dot, length, scale, sub, wrapAngle, type Vec2 } from '../../vec';
import { onTrack, roundingBound, tolerances, type Goal, type GoalFrame } from '../flightPilot';
import { attitudeCoastTicks, attitudeTracks, attitudeTurnsIn } from '../attitude';
import { zemArrivalTicks } from '../vector/zem';
import { directionalAcceleration, vernierAlignsAtEntry, vernierAttitudeLimits, vernierCoastTicks } from './actuator';
import type { VernierCommand } from './dynamics';
import type { VernierView } from './pilot';

/**
 * Main-engine ZEM candidate for M7/M8. The actuator follows the force bearing
 * on each powered tick and turns with translation off in the planned gaps.
 * At a fixed deadline and gap placement, the discrete moment solve minimizes
 * squared acceleration and satisfies the requested position and velocity.
 * This family owns its control law; the matching M5/M6 phase mathematics is
 * reproduced here without borrowing another model's controller or state.
 *
 * The outer search compares a small set of physical phase candidates and
 * logarithmic deadline brackets. It returns a verified feasible candidate,
 * not a proof of the global minimum over every possible turn placement.
 * Only main-engine authority is budgeted: RCS translation remains available
 * to the actuator for tracking error. Inputs use the exact SIE endpoint frame
 * from vernierControlFrame; other numerical integrators are experimental.
 */

/** Ticks [from, to) from now in which the drive is dark while the nose turns. */
interface Gap { from: number; to: number }

/**
 * Least-effort profile over n whole ticks, with a constant push on each tick and the drive dark in
 * the gaps. The push of tick k moves the ship aₖ·dt²·(n − k − ½) by the end, so minimising Σ|aₖ|²
 * (Pontryagin, discrete form) gives a push linear in k on the burning ticks:
 *   aₖ = c₁ + c₂·sₖ,   sₖ = (n − k − ½)·dt,
 * with c₁, c₂ from the burn-tick moments Mⱼ = Σ sₖʲ·dt:
 *   M₀·c₁ + M₁·c₂ = ZEV,   M₁·c₁ + M₂·c₂ = ZEM(n·dt).
 * Over all n ticks M₀ = n·dt, M₁ = n²dt²/2, M₂ = dt³(n³/3 − n/12): the continuous law plus the
 * tick's own spread, so re-planning from any tick of the plan gives back the rest of it and the
 * last ticks never ask for more than planned. For n = 2 it is exactly the two-tick finish.
 */
export interface AxialZemProfile { c1: Vec2; c2: Vec2; n: number; dt: number; gaps: Gap[] }

/** Σ over m' < m of (m' + ½)ʲ for j = 0, 1, 2: the moments of the last m ticks, in units of dt. */
function tailMoments(m: number): [number, number, number] {
  return [m, m * m / 2, m * m * m / 3 - m / 12];
}

function solve({ r, w, u }: GoalFrame, n: number, dt: number, gaps: Gap[]): AxialZemProfile | null {
  let [m0, m1, m2] = tailMoments(n);
  for (const g of gaps) {
    const [a0, a1, a2] = tailMoments(n - g.from);
    const [b0, b1, b2] = tailMoments(n - g.to);
    m0 -= a0 - b0;
    m1 -= a1 - b1;
    m2 -= a2 - b2;
  }
  m0 *= dt;
  m1 *= dt * dt;
  m2 *= dt * dt * dt;
  const det = m0 * m2 - m1 * m1;
  if (!(det > 0)) {
    return null;
  }
  const zem = sub(r, scale(w, n * dt));
  const zev = sub(u, w);
  return {
    c1: scale(sub(scale(zev, m2), scale(zem, m1)), 1 / det),
    c2: scale(sub(scale(zem, m0), scale(zev, m1)), 1 / det),
    n, dt, gaps,
  };
}

/** The push planned for tick k. */
function pushAt(p: AxialZemProfile, k: number): Vec2 {
  return add(p.c1, scale(p.c2, (p.n - k - 0.5) * p.dt));
}

/** Burning tick ranges [from, to): the n ticks without the gaps, in order. */
function arcs(p: AxialZemProfile): Gap[] {
  const out: Gap[] = [];
  let start = 0;
  for (const g of p.gaps) {
    if (g.from > start) {
      out.push({ from: start, to: g.from });
    }
    start = Math.max(start, g.to);
  }
  if (p.n > start) {
    out.push({ from: start, to: p.n });
  }
  return out;
}

/** |aₖ| is convex along each arc, so its largest value is at an arc end. */
function peak(p: AxialZemProfile): number {
  let max = 0;
  for (const arc of arcs(p)) {
    max = Math.max(max, length(pushAt(p, arc.from)), length(pushAt(p, arc.to - 1)));
  }
  return max;
}

/** The gaps of a plan in order: the turn before the first burn, and one turn inside the plan. */
function gapList(wait: number, inner: Gap | null): Gap[] {
  const gaps: Gap[] = [];
  if (wait > 0) {
    gaps.push({ from: 0, to: wait });
  }
  if (inner) {
    gaps.push(inner);
  }
  return gaps;
}

/** How far the planned push turns from tick k to tick k + 1, rad. */
function turnAt(p: AxialZemProfile, k: number): number {
  return wrapAngle(angleOf(pushAt(p, k + 1)) - angleOf(pushAt(p, k)));
}

/** The tick where the push c₁ + c₂·s is smallest (its direction swings fastest there), within the arc. */
function swingTick(p: AxialZemProfile, arc: Gap): number {
  const b2 = dot(p.c2, p.c2);
  let s = 0;
  if (b2 > 0) {
    s = -dot(p.c1, p.c2) / b2;
  }
  return Math.min(arc.to - 1, Math.max(arc.from, Math.round(p.n - 0.5 - s / p.dt)));
}

/**
 * The fastest swing of the push direction along a burning arc: the largest per-tick turn, and the
 * largest change of that turn between ticks. Along c₁ + c₂·s the direction turns at
 * |c₁×c₂| / |c₁ + c₂·s|², which peaks where the push is smallest, s* = −c₁·c₂/|c₂|²; its rate of
 * change peaks at s* ± m/(√3·|c₂|), m = |c₁ + c₂·s*|. Both are single-peaked about those points,
 * so the ticks next to them (clamped to the arc) hold the largest values.
 */
function arcSwing(p: AxialZemProfile, arc: Gap): { turn: number; step: number } {
  const b2 = dot(p.c2, p.c2);
  if (arc.to - arc.from < 2 || b2 === 0) {
    return { turn: 0, step: 0 };
  }
  const sStar = -dot(p.c1, p.c2) / b2;
  const off = length(add(p.c1, scale(p.c2, sStar))) / Math.sqrt(3 * b2);
  let turn = 0;
  let step = 0;
  for (const s of [sStar, sStar - off, sStar + off]) {
    // Clamped first: a nearly constant push puts s* far beyond the arc (and beyond 2⁵³ ticks, where
    // a tick counter stops counting).
    const tick = Math.floor(p.n - 0.5 - s / p.dt);
    let centre = arc.from;
    if (Number.isFinite(tick)) {
      centre = Math.min(arc.to, Math.max(arc.from - 2, tick));
    }
    for (let i = centre - 2; i <= centre + 2; i++) {
      const t = Math.min(arc.to - 2, Math.max(arc.from, i));
      const here = turnAt(p, t);
      turn = Math.max(turn, Math.abs(here));
      if (t + 1 <= arc.to - 2) {
        step = Math.max(step, Math.abs(turnAt(p, t + 1) - here));
      }
    }
  }
  return { turn, step };
}

/** On an affine segment that misses zero the thrust direction turns monotonically.
 * Its total sweep therefore bounds both a one-tick turn and the change between
 * two such turns. Nearly straight burns certify immediately, including off-axis ones. */
function tracksArc(view: VernierView, p: AxialZemProfile, arc: Gap, dt: number): boolean {
  const first = pushAt(p, arc.from);
  const last = pushAt(p, arc.to - 1);
  const along = dot(first, last);
  if (along > 0) {
    const cross = first.x * last.y - first.y * last.x;
    const sweep = Math.atan2(Math.abs(cross), along);
    if (attitudeTracks(sweep, sweep, vernierAttitudeLimits(view), dt)) {
      return true;
    }
  }
  const swing = arcSwing(p, arc);
  return attitudeTracks(swing.turn, swing.step, vernierAttitudeLimits(view), dt);
}

/**
 * Can the hull fly profile p as planned after its first burn? Along every arc the nose must follow
 * the push tick by tick, and across a turn inside the plan it must turn from the last push before
 * the gap to the first one after it in the gap's dark ticks.
 */
function flyable(view: VernierView, p: AxialZemProfile, dt: number): boolean {
  for (const arc of arcs(p)) {
    if (!tracksArc(view, p, arc, dt)) {
      return false;
    }
  }
  for (const g of p.gaps) {
    if (g.from === 0) {
      continue;
    }
    const last = g.from - 1;
    let spinIn = 0;
    if (last >= 1 && !inGap(p, last - 1)) {
      spinIn = turnAt(p, last - 1) / p.dt;
    }
    const angle = angleOf(pushAt(p, g.to)) - angleOf(pushAt(p, last));
    if (!attitudeTurnsIn(angle, spinIn, spinAt(p, g.to), g.to - g.from, vernierAttitudeLimits(view), dt)) {
      return false;
    }
  }
  return true;
}

function inGap(p: AxialZemProfile, k: number): boolean {
  for (const gap of p.gaps) {
    if (k >= gap.from && k < gap.to) {
      return true;
    }
  }
  return false;
}

/** Fit the initial dark phase from the analytic attitude solve. Changing its
 * duration changes the first force bearing, so recompute that bearing after
 * each phase-time jump. A non-growing or repeated fit is rejected; it must not
 * become a tick-by-tick scan for a lucky deadline. */
function turnFirst(view: VernierView, frame: GoalFrame, n: number, dt: number,
  inner: Gap | null): AxialZemProfile | null {
  const direct = initialGap(view, frame, n, dt, inner, 0);
  if (direct) {
    return direct;
  }
  // A constant-push solution can begin after a slew even when the ungapped
  // affine solution starts in the opposite direction. Its exact impulse
  // bearing supplies the second physical phase seed for that narrow window.
  const impulse = sub(frame.u, frame.w);
  if (length(impulse) === 0) {
    return null;
  }
  const wait = vernierCoastTicks(view, angleOf(impulse), 0, dt);
  return initialGap(view, frame, n, dt, inner, wait);
}

function initialGap(view: VernierView, frame: GoalFrame, n: number, dt: number,
  inner: Gap | null, wait: number): AxialZemProfile | null {
  while (wait <= n - 2) {
    const profile = solve(frame, n, dt, gapList(wait, inner));
    if (!profile) {
      return null;
    }
    const acceleration = pushAt(profile, wait);
    const spin = spinAt(profile, wait);
    if (length(acceleration) === 0
      || vernierAlignsAtEntry(view, angleOf(acceleration), spin, wait, dt)) {
      return profile;
    }
    const required = vernierCoastTicks(view, angleOf(acceleration), spin, dt);
    if (!Number.isSafeInteger(required) || required <= wait) {
      return null;
    }
    wait = required;
    if (inner && wait >= inner.from) {
      wait = Math.max(wait, inner.to);
      inner = null;
    }
  }
  return null;
}

/**
 * A verified turn inside the plan around tick `centre`. Search from the physical
 * slew duration, bracket a fitting length logarithmically and refine it. The
 * least-effort push stays linear on the burning ticks on either side. Changing
 * the gap also changes that push; this is not a global shortest-gap proof.
 */
function turnWithin(view: VernierView, k: GoalFrame, n: number, dt: number, p: AxialZemProfile, centre: number, guess: number): Gap | null {
  let wait = 0;
  if (p.gaps.length > 0 && p.gaps[0].from === 0) {
    wait = p.gaps[0].to;
  }
  function gapOf(len: number): Gap {
    const from = Math.max(wait + 1, centre - Math.floor(len / 2));
    return { from, to: from + len };
  }
  function ok(len: number): boolean {
    const g = gapOf(len);
    if (g.to > n - 2) {
      return false;
    }
    const q = solve(k, n, dt, gapList(wait, g));
    return q !== null && flyable(view, q, dt);
  }
  const longest = Math.min(n - 3 - wait, 2 * (n - 2 - centre));
  if (longest < 1) {
    return null;
  }
  let lo: number;
  let hi = Math.min(longest, Math.max(1, guess));
  if (ok(hi)) {
    for (let step = 1; ; step *= 2) {
      lo = Math.max(0, hi - step);
      if (lo === 0 || !ok(lo)) {
        break;
      }
      hi = lo;
    }
  } else {
    lo = hi;
    for (let step = 1; ; step *= 2) {
      if (lo >= longest) {
        return null;
      }
      hi = Math.min(longest, lo + step);
      if (ok(hi)) {
        break;
      }
      lo = hi;
    }
  }
  while (hi - lo > 1) {
    const mid = lo + Math.floor((hi - lo) / 2);
    if (ok(mid)) {
      hi = mid;
    } else {
      lo = mid;
    }
  }
  return gapOf(hi);
}

/**
 * The profile an axial hull can fly. Turning is coasting: the drive is dark while the nose turns,
 * before the first burn and wherever the planned push swings faster than the nose can follow (a
 * thrust reversal in the middle of a flight to a stop is a whole flip). Both turns are gaps in the
 * plan, so the arrival time is chosen with them in. At least the two final ticks keep their burn.
 * Null when no such plan fits n ticks.
 */
function plan(view: VernierView, k: GoalFrame, n: number, dt: number): AxialZemProfile | null {
  let inner: Gap | null = null;
  const tried = new Set<string>();
  for (;;) {
    const p = turnFirst(view, k, n, dt, inner);
    if (!p) {
      return null;
    }
    if (flyable(view, p, dt)) {
      return p;
    }
    // Re-solving the initial turn can move the inner flip. A repeated placement
    // gives exactly the same profile, so no further iteration could change it.
    let centre = 0;
    let guess = 0;
    for (const gap of p.gaps) {
      if (gap.from > 0) {
        centre = Math.floor((gap.from + gap.to) / 2);
        guess = gap.to - gap.from;
      }
    }
    for (const arc of arcs(p)) {
      if (!tracksArc(view, p, arc, dt)) {
        centre = swingTick(p, arc);
        if (guess === 0) {
          const first = angleOf(pushAt(p, arc.from));
          const last = angleOf(pushAt(p, arc.to - 1));
          guess = attitudeCoastTicks(first, 0, last, 0, vernierAttitudeLimits(view), dt);
        }
        break;
      }
    }
    inner = turnWithin(view, k, n, dt, p, centre, guess);
    if (!inner) {
      return null;
    }
    const placement = inner.from + ',' + inner.to;
    if (tried.has(placement)) {
      return null;
    }
    tried.add(placement);
  }
}

/**
 * How fast the planned push direction turns at tick k, rad/s: what a nose with angular inertia must
 * already be turning at when it lines up (forward difference to the next tick). Undefined when the
 * next tick does not burn (the end of the plan, or a gap), so no next tick has to line up.
 */
function spinAt(p: AxialZemProfile, k: number): number | undefined {
  if (k + 1 >= p.n || inGap(p, k + 1)) {
    return undefined;
  }
  const a = pushAt(p, k);
  const b = pushAt(p, k + 1);
  if (length(a) === 0 || length(b) === 0) {
    return 0;
  }
  return wrapAngle(angleOf(b) - angleOf(a)) / p.dt;
}

/**
 * The command on tick j of a profile: the next burn from j on, its spin, and the dark ticks before
 * it (the nose turns toward it in a gap).
 */
export function axialZemCommand(p: AxialZemProfile, j: number): VernierCommand {
  let burn = j;
  for (const gap of p.gaps) {
    if (burn >= gap.from && burn < gap.to) {
      burn = gap.to;
    }
  }
  if (burn > j) {
    return { accel: pushAt(p, burn), spin: spinAt(p, burn), ticks: burn - j };
  }
  let next = Math.min(j + 1, p.n - 1);
  for (const gap of p.gaps) {
    if (next >= gap.from && next < gap.to) {
      next = gap.to;
    }
  }
  return {
    accel: pushAt(p, j), targetHeading: angleOf(pushAt(p, next)), spin: spinAt(p, next),
    pointingTicks: Math.max(1, next - j),
  };
}

/**
 * Does the rest of profile p, from its tick j, still land within half the tolerances from this
 * state? The burning ticks from j on move the ship by c₁·M₁ + c₂·M₂ and change its velocity by
 * c₁·M₀ + c₂·M₁ (their moments, as in `solve`); the miss is what is left of ZEM and ZEV. Half, as in
 * velocityOnly: the other half is what storing the final state in float32 could add.
 */
export function axialZemOnPlan(view: VernierView, goal: Goal, { r, w, u }: GoalFrame, p: AxialZemProfile, j: number, dt: number): boolean {
  const command = axialZemCommand(p, j);
  if (command.ticks !== undefined && command.ticks > 0) {
    if (!vernierAlignsAtEntry(view, angleOf(command.accel), command.spin, command.ticks, dt)) {
      return false;
    }
  } else {
    // Translation alone cannot detect a rotated or spinning hull. Check the
    // current capsule and the next scheduled bearing before retaining its ETA.
    const requested = length(command.accel);
    const available = directionalAcceleration(command.accel, view.heading, view.accel, view.rcsAccel);
    if (requested - available > roundingBound(12) * requested) {
      return false;
    }
    // The final impulse has no subsequent force bearing. Its current force
    // must fit, but stopping the residual spin belongs to post-arrival damping.
    if (j + 1 < p.n && command.targetHeading !== undefined && command.pointingTicks !== undefined
      && !vernierAlignsAtEntry(view, command.targetHeading, command.spin, command.pointingTicks, dt)) {
      return false;
    }
  }
  const left = p.n - j;
  let [m0, m1, m2] = tailMoments(left);
  for (const g of p.gaps) {
    const from = Math.max(g.from, j);
    const to = g.to;
    if (to <= from) {
      continue;
    }
    const [a0, a1, a2] = tailMoments(p.n - from);
    const [b0, b1, b2] = tailMoments(p.n - to);
    m0 -= a0 - b0;
    m1 -= a1 - b1;
    m2 -= a2 - b2;
  }
  m0 *= dt;
  m1 *= dt * dt;
  m2 *= dt * dt * dt;
  const zem = sub(r, scale(w, left * dt));
  const zev = sub(u, w);
  const missPos = sub(zem, add(scale(p.c1, m1), scale(p.c2, m2)));
  const missVel = sub(zev, add(scale(p.c1, m0), scale(p.c2, m1)));
  const tol = tolerances(view, goal, dt);
  return onTrack(length(missPos), length(missVel), tol);
}

/** A constant push has 2(r-wT)=(u-w)(T-wait). Projecting on
 * u+w gives its only possible deadline. Checking its neighboring integer
 * ticks preserves narrow braking-only windows that a broad bracket can skip. */
function constantPushTicks(view: VernierView, frame: GoalFrame, dt: number): number {
  const along = add(frame.u, frame.w);
  const size = dot(along, along);
  if (size === 0) {
    return NaN;
  }
  const impulse = sub(frame.u, frame.w);
  let wait = 0;
  if (length(impulse) > 0) {
    wait = vernierCoastTicks(view, angleOf(impulse), 0, dt) * dt;
  }
  return (2 * dot(frame.r, along) + dot(impulse, along) * wait) / size / dt;
}

/** A collinear closing STOP must not finish by returning backwards through its target.
 * Because u=0, positive final acceleration along r implies negative velocity
 * immediately before arrival. Reject that late-return branch explicitly;
 * increasing the deadline can otherwise find a different, much later pass. */
function returnsThroughTarget(frame: GoalFrame, profile: AxialZemProfile): boolean {
  if (length(frame.u) !== 0 || dot(frame.w, frame.r) <= 0) {
    return false;
  }
  const firstProduct = frame.w.x * frame.r.y;
  const secondProduct = frame.w.y * frame.r.x;
  // Three floating-point operations form this cross product. This only treats
  // numerical collinearity as straight travel; lateral approaches are unrestricted.
  const crossError = roundingBound(3) * (Math.abs(firstProduct) + Math.abs(secondProduct));
  if (Math.abs(firstProduct - secondProduct) > crossError) {
    return false;
  }
  return dot(pushAt(profile, profile.n - 1), frame.r) > 0;
}

/** Choose a verified axial candidate faster than the supplied RCS deadline.
 * The exact free-direction affine horizon seeds the search. Initial pointing
 * and one reversal supply physical phase allowances, not safety factors.
 * All search probes solve whole phase moments; none advances future ticks. */
export function planAxialZem(view: VernierView, frame: GoalFrame, dt: number,
  maximumTicks: number): AxialZemProfile | null {
  // Rotation is supplied by the vernier bank. A nominal torque rating alone
  // cannot slew a hull whose installed jet bank has no propellant flow.
  if (!(view.accel > 0) || !(view.rcsAccel > 0) || !(view.angularAccel > 0) || !(view.turnRate > 0) || !(dt > 0)) {
    return null;
  }
  const maximum = Math.min(Number.MAX_SAFE_INTEGER, Math.ceil(maximumTicks) - 1);
  const first = zemArrivalTicks(frame, 2, dt, view.accel);
  if (!Number.isSafeInteger(first) || first > maximum) {
    return null;
  }
  const candidates = new Set<number>([first]);
  const constant = constantPushTicks(view, frame, dt);
  if (Number.isFinite(constant)) {
    candidates.add(Math.floor(constant));
    candidates.add(Math.ceil(constant));
  }
  const free = solve(frame, first, dt, []);
  if (!free) {
    return null;
  }
  const initial = vernierCoastTicks(view, angleOf(pushAt(free, 0)), spinAt(free, 0), dt);
  const reversal = attitudeCoastTicks(0, 0, Math.PI, 0, vernierAttitudeLimits(view), dt);
  if (!Number.isSafeInteger(initial) || !Number.isSafeInteger(reversal)) {
    return null;
  }
  candidates.add(first + initial);
  candidates.add(first + initial + reversal);
  const checked = new Map<number, AxialZemProfile | null>();
  function candidate(ticks: number): AxialZemProfile | null {
    if (ticks < 2 || ticks > maximum || !Number.isSafeInteger(ticks)) {
      return null;
    }
    if (checked.has(ticks)) {
      return checked.get(ticks) ?? null;
    }
    let profile = plan(view, frame, ticks, dt);
    if (profile && (peak(profile) > view.accel || returnsThroughTarget(frame, profile))) {
      profile = null;
    }
    checked.set(ticks, profile);
    return profile;
  }
  let best: AxialZemProfile | null = null;
  for (const ticks of Array.from(candidates).sort((a, b) => a - b)) {
    const profile = candidate(ticks);
    if (profile) {
      best = profile;
      break;
    }
  }
  let low = first - 1;
  if (!best) {
    let width = Math.max(1, initial + reversal);
    while (low < maximum) {
      const high = Math.min(maximum, first + width);
      best = candidate(high);
      if (best || high === maximum) {
        break;
      }
      low = high;
      width *= 2;
    }
  }
  if (!best) {
    return null;
  }
  // Search only inside a bracket containing an explicitly verified profile.
  // Nonmonotone phase feasibility can hide another window, so this is a local
  // refinement of the selected candidate, never a global-optimality claim.
  while (best.n - low > 1) {
    const middle = low + Math.floor((best.n - low) / 2);
    const profile = candidate(middle);
    if (profile) {
      best = profile;
    } else {
      low = middle;
    }
  }
  return best;
}

/** Integrate |a| over the affine burn in its midpoint cells for the route's Δv
 * estimate. Along and perpendicular to its slope the integrand is sqrt(x²+h²). */
function arcDeltaV(p: AxialZemProfile, arc: Gap, dt: number): number {
  const count = arc.to - arc.from;
  const initial = pushAt(p, arc.from);
  const increment = scale(p.c2, -dt);
  const slope = length(increment);
  const time = count * dt;
  if (count === 1 || slope === 0) {
    return time * length(initial);
  }
  const axis = scale(increment, 1 / slope);
  const h = Math.abs(initial.x * axis.y - initial.y * axis.x);
  const x = dot(initial, axis) - slope / 2;
  const width = slope * count;
  const y = x + width;
  const left = Math.hypot(x, h);
  const right = Math.hypot(y, h);
  const chord = left + right;
  let mean = (right + x * ((x + y) / chord)) / 2;
  if (h > 0) {
    const ratio = width / chord;
    let delta;
    if (ratio < 1) {
      delta = 2 * Math.atanh(ratio);
    } else {
      delta = Math.asinh(y / h) - Math.asinh(x / h);
    }
    mean += h * (h * delta / width) / 2;
  }
  return time * mean;
}

/** Translational impulse estimate integrated analytically per affine burn arc.
 * Rotation propellant is accounted for by the model, not by this integral. */
export function axialZemDeltaV(profile: AxialZemProfile, dt: number, from = 0): number {
  let deltaV = 0;
  for (const arc of arcs(profile)) {
    const start = Math.max(arc.from, from);
    if (start < arc.to) {
      deltaV += arcDeltaV(profile, { from: start, to: arc.to }, dt);
    }
  }
  return deltaV;
}
