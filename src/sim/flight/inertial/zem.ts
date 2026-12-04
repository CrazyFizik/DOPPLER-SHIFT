import { add, angleOf, dot, length, scale, sub, wrapAngle, type Vec2 } from '../../vec';
import { clampLength, coastArrivalTicks, copyGoal, deadbeat, FLOAT32_EPSILON, goalFrame, onTrack, sameGoal, tolerances, velocityOnly, ZERO, type Goal, type GoalFrame, type LegEstimate, FlightPilot, atGoal, type VectorView, endpointRouteVelocity } from '../flightPilot';
import { attitudeCoastTicks, attitudeTracks, attitudeTurnsIn } from '../attitude';
import { inertialBrakeEstimate, inertialRocketBrake } from './rocketBrake';
import { fitsOneTick } from '../vector/oneTick';
import type { InertialCommand, InertialView } from './dynamics';
import { inertialAlignsAtEntry, inertialAttitudeLimits, inertialCoastTicks } from './actuator';
import { ePilotKind } from '../enums';

function limits(view: InertialView) {
  return inertialAttitudeLimits(view);
}

/** Reuse trapezoidal moment formulas in the exactly equivalent SIE endpoint frame. */
function numericalFrame(view: InertialView, goal: Goal, dt: number): GoalFrame {
  const frame = goalFrame(view, goal);
  return { ...frame, r: sub(frame.r, scale(sub(frame.u, frame.w), dt / 2)) };
}

// ZEM/ZEV guidance (docs/flight/navigation-algorithms.md §2). Turn-aware planner for the axial hulls.
// This controller is matched to semi-implicit Euler. Other selectable numerical methods remain
// experimental with this pilot. The endpoint frame below converts SIE moments to the algebra's
// trapezoidal form, and each burning tick prepares the next tick's force bearing.
// Each tick the pilot asks: "if the drive stays off until the arrival time, how far do we miss the
// point (zero-effort miss, ZEM) and the velocity (zero-effort velocity, ZEV)?" and pushes against
// that miss. In continuous time the least-effort (min ∫|a|² dt) arrival in time t is
//   a = 6·ZEM/t² − 2·ZEV/t,   ZEM = r − w·t,   ZEV = u − w,
// with the push changing linearly in time. The pilot uses its exact discrete form: a constant push
// per tick, linear in the tick index (see `solve`), so a plan re-made on any later tick of itself
// gives back the rest of it and the last ticks never ask for more than planned.
// While an axial nose turns, the drive is dark. Those ticks are a gap in the plan, ending on a
// tick the hull can line up on exactly. A disturbance can require more time. When a burn raises
// F/m or torque/inertia enough to gain an entire tick, M6 tests an earlier arrival with the
// current attitude, thrust and remaining propellant. M5 has constant authority throughout a leg.
// Near arrival the pilot may switch to a steady velocity change once the position is met
// (`velocityOnly`), but only on a tick where the hull can follow the switch.
// The same family as the Apollo lunar descent's polynomial guidance (E-guidance).

/** Ticks the drive stays dark while the nose turns to push along a, spinning at `spin` (the hull's answer). */
function pointing(view: InertialView, a: Vec2, spin: number | undefined, dt: number): number {
  if (length(a) === 0) {
    return 0;
  }
  return inertialCoastTicks(view, angleOf(a), spin, dt);
}

/** The terminal velocity fixes the entire impulse of a single tick. Check its displacement
 * and whether the nose can fire on this tick. The final impulse imposes no tracking spin. */
function oneTickBurn(view: InertialView, frame: GoalFrame, dt: number): Vec2 | null {
  const impulse = sub(frame.u, frame.w);
  const deltaV = length(impulse);
  if (!(view.accel > 0) || deltaV > (view.availableDeltaV ?? Infinity)) {
    return null;
  }
  let budget = view.availableDeltaV ?? Infinity;
  const ve = view.exhaustVelocity;
  if (ve !== undefined) {
    budget = -ve * Math.expm1(-budget / ve);
  }
  if (deltaV > budget || !fitsOneTick(frame, view.accel, dt)) {
    return null;
  }
  if (deltaV > 0 && !inertialAlignsAtEntry(view, angleOf(impulse), undefined, 0, dt)) {
    return null;
  }
  return scale(impulse, 1 / dt);
}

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
interface Profile { c1: Vec2; c2: Vec2; n: number; dt: number; gaps: Gap[] }

/** Σ over m' < m of (m' + ½)ʲ for j = 0, 1, 2: the moments of the last m ticks, in units of dt. */
function tailMoments(m: number): [number, number, number] {
  return [m, m * m / 2, m * m * m / 3 - m / 12];
}

function solve({ r, w, u }: GoalFrame, n: number, dt: number, gaps: Gap[]): Profile | null {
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
function pushAt(p: Profile, k: number): Vec2 {
  return add(p.c1, scale(p.c2, (p.n - k - 0.5) * p.dt));
}

/** Burning tick ranges [from, to): the n ticks without the gaps, in order. */
function arcs(p: Profile): Gap[] {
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
function peak(p: Profile): number {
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
function turnAt(p: Profile, k: number): number {
  return wrapAngle(angleOf(pushAt(p, k + 1)) - angleOf(pushAt(p, k)));
}

/** The tick where the push c₁ + c₂·s is smallest (its direction swings fastest there), within the arc. */
function swingTick(p: Profile, arc: Gap): number {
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
function arcSwing(p: Profile, arc: Gap): { turn: number; step: number } {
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
function tracksArc(view: InertialView, p: Profile, arc: Gap, dt: number): boolean {
  const first = pushAt(p, arc.from);
  const last = pushAt(p, arc.to - 1);
  const along = dot(first, last);
  if (along > 0) {
    const cross = first.x * last.y - first.y * last.x;
    const sweep = Math.atan2(Math.abs(cross), along);
    if (attitudeTracks(sweep, sweep, limits(view), dt)) {
      return true;
    }
  }
  const swing = arcSwing(p, arc);
  return attitudeTracks(swing.turn, swing.step, limits(view), dt);
}

/**
 * Can the hull fly profile p as planned after its first burn? Along every arc the nose must follow
 * the push tick by tick, and across a turn inside the plan it must turn from the last push before
 * the gap to the first one after it in the gap's dark ticks.
 */
function flyable(view: InertialView, p: Profile, dt: number): boolean {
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
    if (!attitudeTurnsIn(angle, spinIn, spinAt(p, g.to), g.to - g.from, limits(view), dt)) {
      return false;
    }
  }
  return true;
}

function inGap(p: Profile, k: number): boolean {
  for (const gap of p.gaps) {
    if (k >= gap.from && k < gap.to) {
      return true;
    }
  }
  return false;
}

/**
 * The turn before the first burn: the first gap whose burn the hull can line up on exactly at its
 * end. The turn depends on the direction, which depends on the turn. The gap only grows, so this
 * ends; each step jumps to the fewest turning ticks the current burn direction needs, or one tick on
 * when that many does not fit exactly (a nose with inertia cannot always arrive later than its
 * fewest ticks: see attitude.ts slewTicks). A turn inside the plan that it reaches joins it.
 */
function turnFirst(view: InertialView, k: GoalFrame, n: number, dt: number, inner: Gap | null): Profile | null {
  let wait = 0;
  while (wait <= n - 2) {
    const p = solve(k, n, dt, gapList(wait, inner));
    if (!p) {
      return null;
    }
    const a = pushAt(p, wait);
    const spin = spinAt(p, wait);
    if (length(a) === 0 || inertialAlignsAtEntry(view, angleOf(a), spin, wait, dt)) {
      return p;
    }
    wait = Math.max(wait + 1, pointing(view, a, spin, dt));
    if (inner && wait >= inner.from) {
      wait = Math.max(wait, inner.to);
      inner = null;
    }
  }
  return null;
}

/**
 * A turn inside the plan around tick `centre`: the shortest dark gap after which the hull can fly
 * the whole profile. The search starts from `guess` ticks and gallops down or up to a failing and a
 * fitting length, then bisects. The least-effort push stays linear on the burning ticks either side,
 * as it does around the first turn.
 */
function turnWithin(view: InertialView, k: GoalFrame, n: number, dt: number, p: Profile, centre: number, guess: number): Gap | null {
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
function plan(view: InertialView, k: GoalFrame, n: number, dt: number): Profile | null {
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
          const angle = angleOf(pushAt(p, arc.to - 1)) - angleOf(pushAt(p, arc.from));
          guess = Math.ceil(Math.abs(wrapAngle(angle)) / (view.turnRate * dt));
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

/** Refit an earlier deadline without searching for a new turn interval. On a
 * straight leg the thrust changes sign once, at its minimum magnitude. Centre
 * a physically timed half-turn there. On a curved leg retain the previous
 * interior turn if one is still needed. Recheck both arcs and both slew ends. */
function refitPlan(view: InertialView, k: GoalFrame, ticks: number, dt: number,
  previous: Profile, flown: number): Profile | null {
  const direct = turnFirst(view, k, ticks, dt, null);
  if (!direct) {
    return null;
  }
  const arc = arcs(direct)[0];
  const first = pushAt(direct, arc.from);
  const last = pushAt(direct, arc.to - 1);
  const along = dot(first, last);
  const cross = first.x * last.y - first.y * last.x;
  const reversalError = Math.atan2(Math.abs(cross), -along);
  let gap: Gap | null = null;
  if (along < 0 && attitudeTracks(reversalError, reversalError, limits(view), dt)) {
    const turn = attitudeCoastTicks(angleOf(first), 0, angleOf(last), 0, limits(view), dt);
    const centre = swingTick(direct, arc);
    const from = Math.max(arc.from + 1, centre - Math.floor(turn / 2));
    gap = { from, to: from + turn };
  } else {
    if (flyable(view, direct, dt)) {
      return direct;
    }
    for (const old of previous.gaps) {
      if (old.from > flown) {
        gap = { from: old.from - flown, to: old.to - flown };
      }
    }
  }
  if (!gap || gap.from <= arc.from || gap.to > ticks - 2) {
    return null;
  }
  const candidate = turnFirst(view, k, ticks, dt, gap);
  if (!candidate || !flyable(view, candidate, dt)) {
    return null;
  }
  return candidate;
}

/**
 * How fast the planned push direction turns at tick k, rad/s: what a nose with angular inertia must
 * already be turning at when it lines up (forward difference to the next tick). Undefined when the
 * next tick does not burn (the end of the plan, or a gap), so no next tick has to line up.
 */
function spinAt(p: Profile, k: number): number | undefined {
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
function commandAt(p: Profile, j: number): InertialCommand {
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
function onPlan(view: InertialView, goal: Goal, { r, w, u }: GoalFrame, p: Profile, j: number, dt: number): boolean {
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

function fits(view: InertialView, k: GoalFrame, ticks: number, dt: number, limit: number): boolean {
  const p = plan(view, k, ticks, dt);
  return p !== null && peak(p) <= limit;
}

/**
 * The time for which the profile is a constant push all the way (a(0) = a(T), i.e. 2·ZEM = ZEV·t_burn):
 * a straight STOP or a straight speed change. It is often the fastest arrival and an isolated one,
 * which the search below could step over, so it is tried as well.
 */
function constantPushTicks(view: InertialView, { r, w, u }: GoalFrame, dt: number): number {
  // 2(r − w·T) = (u − w)·(T − wait), solved along u + w.
  const along = add(u, w);
  const size = dot(along, along);
  if (size === 0) {
    return NaN;
  }
  const wait = pointing(view, sub(u, w), 0, dt) * dt;
  return (2 * dot(r, along) + dot(sub(u, w), along) * wait) / size / dt;
}

/**
 * A fast pass can have a short arrival window before a long, physically
 * unreachable interval. For a bounded acceleration A and T = n*dt,
 * |r - (w+u)*T/2| <= A*T²/4 (integrate (T/2-t)*a(t)). Projecting onto
 * the mean velocity gives |x-v*T| <= A*T²/4. With v²>A*x>0 the first
 * window lies between the two near quadratic roots. Inspect that window
 * in tick order so a later bracket cannot hide a short feasible pass.
 */
function earlyPass(view: InertialView, frame: GoalFrame, from: number, dt: number): number {
  const mean = scale(add(frame.w, frame.u), 0.5);
  const speed = length(mean);
  if (speed === 0) {
    return Infinity;
  }
  const distance = dot(frame.r, mean) / speed;
  const work = view.accel * distance;
  if (work <= 0 || work >= speed * speed) {
    return Infinity;
  }
  const first = Math.max(from, Math.floor(2 * distance / (speed + Math.sqrt(speed * speed + work)) / dt));
  const last = Math.ceil(2 * distance / (speed + Math.sqrt(speed * speed - work)) / dt);
  if (!Number.isSafeInteger(last)) {
    return Infinity;
  }
  // A powered acceleration is affine over the span S between the first and
  // last burn samples. In any chosen direction its two endpoints are in
  // [-A,A]. Coasting can remove unfavourable contributions to the centred
  // moment. For an upper bound integrate max(0, (T/2-t)*a(t)) on S.
  // This is convex in the endpoints, hence maximised by a pair of +-A.
  // One favourable side of the midpoint contributes at most A*T²/8.
  // If both sides contribute, let L,R be their span lengths on either side
  // of T/2. The integral is A*(S²/6 + |L-R|³/(24*S)), S=L+R. Since
  // |L-R| <= min(S,T-S), this is at most A*T²/6. To bound the discrete
  // sum, add dt times the total variation (<= A*S + A*T), plus the last
  // sample (<= A*T*dt/2). This makes the useful interval much narrower
  // than the bound for arbitrary thrust, especially on long fast passes.
  const nearest = distance / speed;
  function search(low: number, high: number): number {
    if (low > high) {
      return Infinity;
    }
    const lo = low * dt;
    const hi = high * dt;
    const time = Math.max(lo, Math.min(hi, nearest));
    const miss = length(sub(frame.r, scale(mean, time)));
    const physical = view.accel * hi * hi / 4;
    const affine = view.accel * hi * (hi / 6 + (2 + 0.5) * dt);
    const bound = Math.min(physical, affine);
    const roundoff = FLOAT32_EPSILON * (length(frame.r) + speed * hi + bound);
    if (miss > bound + roundoff) {
      return Infinity;
    }
    if (low === high) {
      if (fits(view, frame, low, dt, view.accel)) {
        return low;
      }
      return Infinity;
    }
    const mid = low + Math.floor((high - low) / 2);
    const early = search(low, mid);
    if (Number.isFinite(early)) {
      return early;
    }
    return search(mid + 1, high);
  }
  return search(first, last);
}

/**
 * A time candidate for the inertial ship (M5/M6). A finite answer always passed the hull tests.
 * After the separate early pass window, the pilot refines a feasible bracket. It does not
 * claim the global minimum across every possible attitude plan.
 */
export function arrivalTicks(view: InertialView, k: GoalFrame, from: number, dt: number): number {
  const limit = view.accel;
  if (limit <= 0) {
    return Infinity;
  }

  // A bounded acceleration must supply the velocity difference. Starting with speed v, at
  // most v*T + A*T^2/2 of displacement is possible. Apply this both forwards and backwards.
  const distance = length(k.r);
  const change = length(sub(k.u, k.w));
  const travel = Math.sqrt(2 * limit * distance);
  let minTime = change / limit;
  if (distance > 0) {
    const speed = Math.min(length(k.w), length(k.u));
    minTime = Math.max(minTime, 2 * distance / (speed + Math.hypot(speed, travel)));
  }
  // Rounding the physical lower bound down keeps an exact whole-tick arrival in the search.
  const first = Math.max(2, from, Math.floor(minTime / dt));
  if (!Number.isSafeInteger(first)) {
    return Infinity;
  }
  if (fits(view, k, first, dt, limit)) {
    return first;
  }
  const pass = earlyPass(view, k, first + 1, dt);
  if (Number.isFinite(pass)) {
    return pass;
  }
  const constant = constantPushTicks(view, k, dt);
  let high = Infinity;
  for (const tick of [Math.floor(constant), Math.ceil(constant)]) {
    if (Number.isSafeInteger(tick) && tick > first && fits(view, k, tick, dt, limit)) {
      high = tick;
      break;
    }
  }
  if (!Number.isFinite(high)) {
    // For an uninterrupted affine burn the endpoint acceleration is bounded by
    // (|u-w| + 3|w+u|)/T + 6|r|/T². This time fits that relaxed model. The M5
    // attitude checks decide whether it actually fits the ship, including its turns.
    const affineTime = (change + 3 * length(add(k.w, k.u))) / limit + Math.sqrt(6 * distance / limit);
    high = Math.max(first + 1, Math.ceil(affineTime / dt));
    while (Number.isSafeInteger(high) && !fits(view, k, high, dt, limit)) {
      // Double the width of the bracketing interval until a verified upper endpoint exists.
      high += high - first;
    }
    if (!Number.isSafeInteger(high)) {
      return Infinity;
    }
  }
  let low = first;
  while (high - low > 1) {
    const middle = low + Math.floor((high - low) / 2);
    if (fits(view, k, middle, dt, limit)) {
      high = middle;
    } else {
      low = middle;
    }
  }
  return high;
}

/** Integrate |a| over the affine burn in its midpoint cells for the route's Δv
 * estimate. Along and perpendicular to its slope the integrand is sqrt(x²+h²). */
function arcDeltaV(p: Profile, arc: Gap, dt: number): number {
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

/**
 * Guides M5/M6 to the requested position and terminal velocity with affine acceleration on the
 * powered ticks. For a fixed deadline and selected slew gaps the profile minimizes squared
 * acceleration. The outer search checks candidate gaps, thrust and attitude limits. A disturbance
 * can move the deadline later; increased thrust and torque authority on M6 can move it earlier.
 */
export class InertialZemPilot extends FlightPilot<InertialView, InertialCommand> {
  readonly kind = ePilotKind.Zem;
  readonly schedulesArrival = true;
  routeVelocity(incoming: Vec2, outgoing: Vec2 | undefined, accel: number): Vec2 {
    return endpointRouteVelocity(incoming, outgoing, accel);
  }
  goal: Goal | null = null;
  arrived = false;
  ticksLeft = 0;
  /** Times the arrival was moved later because the drive could not follow. */
  retimes = 0;
  /** Position met: only the velocity is still flown (velocityOnly). */
  private settled = false;
  /**
   * The last executable plan and its start tick. The pilot keeps its directions until a new
   * arrival is feasible or the hull leaves the profile. Solving the same arrival from rounded
   * world coordinates every tick can jitter its direction beyond the RCS tracking limit.
   */
  private flying: { p: Profile; from: number } | null = null;
  private elapsed = 0;
  private checkedAccel = 0;
  private checkedAngularAccel = 0;
  private brakeWait?: number;
  private brakeTicks = 0;

  /**
   * The largest full-thrust acceleration measured on this ship. Arrival tolerances scale with the
   * acceleration in play (A·dt, A·dt²); once the last powered tick empties the tank the available
   * acceleration reads zero, but that tick's scale still applies. The ship only gets lighter, so
   * the largest measured value is the last powered one.
   */
  private authority = 0;

  override hasArrived(view: VectorView, goal: Goal, dt: number): boolean {
    return atGoal({ ...view, accel: Math.max(view.accel, this.authority) }, goal, dt);
  }

  steer(view: InertialView, goal: Goal, dt: number): InertialCommand {
    this.authority = Math.max(this.authority, view.accel);
    const k = numericalFrame(view, goal, dt);
    const newGoal = !this.goal || !sameGoal(this.goal, goal, this.elapsed * dt);
    if (newGoal) {
      this.goal = copyGoal(goal);
      this.elapsed = 0;
      this.retimes = 0;
      this.settled = false;
      this.flying = null;
      this.checkedAccel = view.accel;
      this.checkedAngularAccel = view.angularAccel;
      this.brakeWait = undefined;
      this.brakeTicks = 0;
      this.ticksLeft = 0;
    }
    this.arrived = this.hasArrived(view, goal, dt);
    this.elapsed++;
    if (this.arrived) {
      this.ticksLeft = 0;
      return { accel: ZERO, dampRotation: true };
    }
    if (newGoal) {
      const burn = oneTickBurn(view, k, dt);
      if (burn) {
        return { accel: burn };
      }
    }
    if (newGoal || this.brakeWait !== undefined) {
      const brake = inertialRocketBrake(view, goal, dt, this.brakeWait, this.brakeTicks);
      if (brake) {
        this.brakeWait = Math.max(0, brake.ticksBeforeBurn - 1);
        this.brakeTicks = brake.ticks - 1;
        this.ticksLeft = 0;
        if (Number.isFinite(inertialBrakeEstimate(view, goal, dt, brake).ticks)) {
          this.ticksLeft = this.brakeTicks;
        }
        return { accel: brake.accel, spin: 0, ticks: brake.ticksBeforeBurn };
      }
      this.brakeWait = undefined;
      this.ticksLeft = arrivalTicks(view, k, 2, dt);
    }
    if (!(view.accel > 0)) {
      this.flying = null;
      const coast = coastArrivalTicks(view, goal, dt);
      this.ticksLeft = 0;
      if (coast !== null && coast > 0) {
        this.ticksLeft = coast - 1;
      }
      return { accel: ZERO, dampRotation: true };
    }
    if (this.ticksLeft === 0) {
      this.retime(view, k, 2, dt);
    }
    if (!Number.isFinite(this.ticksLeft)) {
      return { accel: ZERO, dampRotation: true };
    }
    this.useAvailableAcceleration(view, k, dt);
    let cmd = this.command(view, goal, k, dt);
    if (length(cmd.accel) > view.accel) {
      this.retime(view, k, this.ticksLeft + 1, dt);
      if (!Number.isFinite(this.ticksLeft)) {
        return { accel: ZERO, dampRotation: true };
      }
      cmd = this.command(view, goal, k, dt);
      cmd = { ...cmd, accel: clampLength(cmd.accel, view.accel) };
    }
    this.ticksLeft--;
    return cmd;
  }

  private useAvailableAcceleration(view: InertialView, k: GoalFrame, dt: number): void {
    if (view.accel <= this.checkedAccel && view.angularAccel <= this.checkedAngularAccel) {
      return;
    }
    // At fixed linear or angular impulse, time scales inversely with the available
    // acceleration. Budget the remaining powered and slewing ticks separately.
    // This estimates a candidate tick; the complete attitude and thrust checks below
    // decide if both endpoint conditions can still be met at that earlier time.
    let turning = 0;
    if (this.flying && !this.settled) {
      const tick = this.elapsed - this.flying.from;
      for (const gap of this.flying.p.gaps) {
        turning += Math.max(0, gap.to - Math.max(gap.from, tick));
      }
    }
    const powered = this.ticksLeft - turning;
    const gain = Math.floor(powered * (1 - this.checkedAccel / view.accel) +
      turning * (1 - this.checkedAngularAccel / view.angularAccel));
    if (gain < 1) {
      return;
    }
    this.checkedAccel = view.accel;
    this.checkedAngularAccel = view.angularAccel;
    let ticks = Math.max(2, this.ticksLeft - gain);
    if (ticks >= this.ticksLeft) {
      return;
    }
    let candidate = this.earlierPlan(view, k, ticks, dt);
    if (!candidate && ticks < this.ticksLeft - 1) {
      // The fixed-impulse estimate can overstate the saving when a burn changes direction.
      ticks = this.ticksLeft - 1;
      candidate = this.earlierPlan(view, k, ticks, dt);
    }
    if (candidate) {
      this.ticksLeft = ticks;
      this.settled = false;
      this.flying = { p: candidate, from: this.elapsed };
    }
  }

  private earlierPlan(view: InertialView, k: GoalFrame, ticks: number, dt: number): Profile | null {
    const held = this.flying;
    if (!held) {
      return null;
    }
    const candidate = refitPlan(view, k, ticks, dt, held.p, this.elapsed - held.from);
    if (!candidate || peak(candidate) > view.accel) {
      return null;
    }
    if (view.availableDeltaV !== undefined && view.accel * ticks * dt > view.availableDeltaV) {
      let required = 0;
      for (const arc of arcs(candidate)) {
        required += arcDeltaV(candidate, arc, dt);
      }
      if (required > view.availableDeltaV) {
        return null;
      }
    }
    return candidate;
  }

  private command(view: InertialView, goal: Goal, k: GoalFrame, dt: number): InertialCommand {
    const steady = velocityOnly(view, goal, k, this.ticksLeft, dt, this.settled);
    // Switch only when the hull can follow the switch this tick: within full thrust, and lined up
    // along the steady push this very tick (a skipped burn tick cannot be made up at full thrust).
    const canSwitch = steady !== null && length(steady) <= view.accel &&
      (length(steady) === 0 || pointing(view, steady, 0, dt) === 0);
    this.settled = this.settled || canSwitch;
    if (this.settled && steady) {
      return { accel: steady, spin: 0 };
    }
    const held = this.flying;
    if (held) {
      const j = this.elapsed - held.from;
      if (held.p.n - j === this.ticksLeft && onPlan(view, goal, k, held.p, j, dt)) {
        return commandAt(held.p, j);
      }
    }
    if (this.ticksLeft > 1) {
      const p = plan(view, k, this.ticksLeft, dt);
      if (p) {
        this.flying = { p, from: this.elapsed };
        return commandAt(p, 0);
      }
      this.retime(view, k, this.ticksLeft + 1, dt);
      if (Number.isFinite(this.ticksLeft)) {
        return this.command(view, goal, k, dt);
      }
      return { accel: ZERO, dampRotation: true };
    }
    this.flying = null;
    return { accel: deadbeat(k, 1, dt) };
  }

  /** The drive cannot follow, or the arrival tick passed off the goal: a new, later arrival. */
  private retime(view: InertialView, k: GoalFrame, from: number, dt: number): void {
    this.ticksLeft = arrivalTicks(view, k, from, dt);
    this.checkedAccel = view.accel;
    this.checkedAngularAccel = view.angularAccel;
    this.retimes++;
    this.settled = false;
    this.flying = null;
  }

  estimate(view: InertialView, goal: Goal, dt: number): LegEstimate {
    if (this.hasArrived(view, goal, dt)) {
      return { ticks: 0, deltaV: 0 };
    }
    const k = numericalFrame(view, goal, dt);
    const single = oneTickBurn(view, k, dt);
    if (single) {
      return { ticks: 1, deltaV: length(single) * dt };
    }
    if (this.brakeWait !== undefined && this.goal && sameGoal(this.goal, goal, this.elapsed * dt)) {
      const active = inertialRocketBrake(view, goal, dt, this.brakeWait, this.brakeTicks);
      if (active) {
        return inertialBrakeEstimate(view, goal, dt, active);
      }
    }
    const brake = inertialRocketBrake(view, goal, dt);
    if (brake) {
      return inertialBrakeEstimate(view, goal, dt, brake);
    }
    if (!(view.accel > 0)) {
      const coast = coastArrivalTicks(view, goal, dt);
      if (coast === null) {
        return { ticks: 0, deltaV: Infinity };
      }
      return { ticks: coast, deltaV: 0 };
    }
    const ticks = arrivalTicks(view, k, 2, dt);
    if (!Number.isFinite(ticks)) {
      return { ticks, deltaV: Infinity };
    }
    const p = plan(view, k, ticks, dt);
    if (!p) {
      return { ticks, deltaV: Infinity };
    }
    let deltaV = 0;
    for (const arc of arcs(p)) {
      deltaV += arcDeltaV(p, arc, dt);
    }
    return { ticks, deltaV };
  }

  clone(): InertialZemPilot {
    const copy = Object.assign(new InertialZemPilot(), this);
    if (this.goal) {
      copy.goal = copyGoal(this.goal);
    }
    return copy;
  }
}
