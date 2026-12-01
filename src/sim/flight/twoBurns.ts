import { add, angleOf, dot, length, scale, sub, type Vec2 } from '../vec';
import { goalFrame, onTrack, tolerances, type Goal, type GoalFrame, type VectorView } from './flightPilot';

interface AxialView extends VectorView { heading: number }

/** Coast requirements for two fixed thrust directions, supplied by the hull's guidance. */
export interface BurnTurns {
  initial(target: number, scheduled?: number): number;
  between(from: number, to: number): number;
  longestInitial(): number;
  halfTurn(): number;
}

interface Burn {
  readonly first: number;
  readonly end: number;
  readonly accel: Readonly<Vec2>;
}

export interface TwoBurnPlan {
  readonly ticks: number;
  readonly burns: readonly Burn[];
}

export function totalImpulse(plan: TwoBurnPlan, dt: number): number {
  let impulse = 0;
  for (const burn of plan.burns) {
    impulse += length(burn.accel) * (burn.end - burn.first) * dt;
  }
  return impulse;
}

export function onBurnPlan(view: VectorView, goal: Goal, dt: number, plan: TwoBurnPlan, ticksLeft: number): boolean {
  const frame = goalFrame(view, goal);
  const tick = plan.ticks - ticksLeft;
  const time = ticksLeft * dt;
  let rx = frame.r.x - frame.w.x * time;
  let ry = frame.r.y - frame.w.y * time;
  let ux = frame.u.x - frame.w.x;
  let uy = frame.u.y - frame.w.y;
  for (const burn of plan.burns) {
    const start = Math.max(tick, burn.first);
    if (start >= burn.end) {
      continue;
    }
    const duration = (burn.end - start) * dt;
    const arm = (plan.ticks - (start + burn.end) / 2) * dt;
    ux -= burn.accel.x * duration;
    uy -= burn.accel.y * duration;
    rx -= burn.accel.x * duration * arm;
    ry -= burn.accel.y * duration * arm;
  }
  const tol = tolerances(view, goal, dt);
  return onTrack(Math.hypot(rx, ry), Math.hypot(ux, uy), tol);
}

/** Exact endpoints for two equal-duration constant accelerations. In the target frame the
 * displacement is w*(wait+b/2) + v*(b+gap) + u*b/2. Solve for switching velocity v. */
function twoBurns(frame: GoalFrame, dt: number, burn: number, wait: number, gap: number): TwoBurnPlan {
  const b = burn * dt;
  const drift = add(scale(frame.w, wait * dt + b / 2), scale(frame.u, b / 2));
  const velocity = scale(sub(frame.r, drift), 1 / (b + gap * dt));
  const ticks = wait + gap + 2 * burn;
  return {
    ticks, burns: [
      { first: wait, end: wait + burn, accel: scale(sub(velocity, frame.w), 1 / b) },
      { first: ticks - burn, end: ticks, accel: scale(sub(frame.u, velocity), 1 / b) },
    ]
  };
}

function peak(plan: TwoBurnPlan): number {
  return Math.max(length(plan.burns[0].accel), length(plan.burns[1].accel));
}

/** Solve the two velocity impulses from their different time arms. Starting
 * partway through a transfer usually leaves unequal durations for the burns. */
function remainingBurns(frame: GoalFrame, dt: number, wait: number, first: number, gap: number, last: number): TwoBurnPlan {
  const ticks = wait + first + gap + last;
  const time = ticks * dt;
  const lever = ((first + last) / 2 + gap) * dt;
  const dv = sub(frame.u, frame.w);
  const miss = sub(frame.r, scale(frame.w, time));
  const firstImpulse = scale(sub(miss, scale(dv, last * dt / 2)), 1 / lever);
  return {
    ticks, burns: [
      { first: wait, end: wait + first, accel: scale(firstImpulse, 1 / (first * dt)) },
      { first: ticks - last, end: ticks, accel: scale(sub(dv, firstImpulse), 1 / (last * dt)) },
    ]
  };
}

/** When the rocket lightens, test one earlier arrival against the current
 * thrust cap and both slew times. This uses at most two closed-form solves. */
export function advanceTwoBurns(plan: TwoBurnPlan, remaining: number, view: AxialView, goal: Goal, dt: number, turns: BurnTurns): TwoBurnPlan | null {
  const now = plan.ticks - remaining;
  const last = plan.burns[plan.burns.length - 1];
  if (!last || last.end !== plan.ticks || remaining < 3) {
    return null;
  }
  const first = plan.burns[0];
  let wait = Math.max(0, last.first - now);
  let gap = 0;
  let firstCount = Math.floor((remaining - wait) / 2);
  if (first !== last && first.end > now) {
    wait = Math.max(0, first.first - now);
    firstCount = first.end - Math.max(first.first, now);
    gap = last.first - first.end;
  }
  const secondCount = remaining - wait - gap - firstCount;
  const frame = goalFrame(view, goal);
  for (let cut = 0; cut <= 1; cut++) {
    const left = firstCount - cut;
    const right = secondCount - (1 - cut);
    if (left <= 0 || right <= 0) {
      continue;
    }
    const candidate = remainingBurns(frame, dt, wait, left, gap, right);
    if (peak(candidate) > view.accel) {
      continue;
    }
    const a = candidate.burns[0].accel;
    const b = candidate.burns[1].accel;
    let heading = view.heading;
    if (length(a) > 0) {
      if (turns.initial(angleOf(a), wait) > wait) {
        continue;
      }
      heading = angleOf(a);
    }
    if (length(b) > 0 && turns.between(heading, angleOf(b)) > gap) {
      continue;
    }
    return candidate;
  }
  return null;
}

/** Increasing either coast changes both requested thrust directions. Resolve them after
 * every change. The hull supplies a finite upper bound for each slew. */
function alignBurns(frame: GoalFrame, view: AxialView, burn: number, dt: number, turns: BurnTurns): TwoBurnPlan {
  let wait = 0;
  let gap = 0;
  for (; ;) {
    const plan = twoBurns(frame, dt, burn, wait, gap);
    const first = plan.burns[0].accel;
    const last = plan.burns[1].accel;
    let heading = view.heading;
    let requiredWait = 0;
    if (length(first) > 0) {
      heading = angleOf(first);
      requiredWait = turns.initial(heading, wait);
    }
    let requiredGap = 0;
    if (length(last) > 0) {
      requiredGap = turns.between(heading, angleOf(last));
    }
    if (wait >= requiredWait && gap >= requiredGap) {
      return plan;
    }
    wait = Math.max(wait, requiredWait);
    gap = Math.max(gap, requiredGap);
  }
}

/** With no relative motion at either endpoint, d = A*b*(b+g). Both burns use the
 * same magnitude. Rounding b up to a whole tick requires a small throttle trim. */
function restToRest(frame: GoalFrame, view: AxialView, dt: number, slew: number, turns: BurnTurns): TwoBurnPlan | null {
  const wait = turns.initial(angleOf(frame.r));
  const gapTime = slew * dt;
  const distanceOverAccel = length(frame.r) / view.accel;
  const duration = distanceOverAccel / (Math.hypot(gapTime / 2, Math.sqrt(distanceOverAccel)) + gapTime / 2);
  let burn = Math.max(1, Math.ceil(duration / dt));
  while (Number.isSafeInteger(wait + slew + 2 * burn)) {
    const plan = twoBurns(frame, dt, burn, wait, slew);
    if (peak(plan) <= view.accel) {
      return plan;
    }
    burn++;
  }
  return null;
}

/** A ballistic pass and a single straight brake are exact degeneracies of the two burns.
 * For a constant burn the average velocity is (w+u)/2. Check both endpoints after
 * rounding its duration to the nearest tick, including any initial turn. */
function directFlight(frame: GoalFrame, view: AxialView, goal: Goal, dt: number, turns: BurnTurns): TwoBurnPlan | null {
  const change = sub(frame.u, frame.w);
  const dv = length(change);
  const tol = tolerances(view, goal, dt);
  if (onTrack(0, dv, tol)) {
    const speedSquared = dot(frame.w, frame.w);
    if (speedSquared > 0) {
      const ticks = Math.round(dot(frame.r, frame.w) / (speedSquared * dt));
      if (Number.isSafeInteger(ticks) && ticks > 0 && onTrack(length(sub(frame.r, scale(frame.w, ticks * dt))), dv, tol)) {
        return { ticks, burns: [] };
      }
    }
  }
  if (dv === 0 || view.accel <= 0) {
    return null;
  }
  const wait = turns.initial(angleOf(change));
  if (!Number.isSafeInteger(wait)) {
    return null;
  }
  const average = scale(add(frame.w, frame.u), 0.5);
  const residual = sub(frame.r, scale(frame.w, wait * dt));
  let count = Math.ceil(dv / (view.accel * dt));
  if (dot(average, average) > 0) {
    count = Math.round(dot(residual, average) / (dot(average, average) * dt));
  }
  if (!Number.isSafeInteger(count + wait) || count < 1) {
    return null;
  }
  const duration = count * dt;
  let accel = scale(change, 1 / duration);
  if (length(accel) > view.accel) {
    accel = scale(change, view.accel / dv);
  }
  const impulse = scale(accel, duration);
  const position = scale(add(frame.w, scale(impulse, 0.5)), duration);
  if (!onTrack(length(sub(residual, position)), length(sub(impulse, change)), tol)) {
    return null;
  }
  return { ticks: wait + count, burns: [{ first: wait, end: wait + count, accel }] };
}

export function planTwoBurns(view: AxialView, goal: Goal, dt: number, turns: BurnTurns): TwoBurnPlan | null {
  const frame = goalFrame(view, goal);
  const direct = directFlight(frame, view, goal, dt, turns);
  const slew = turns.halfTurn();
  if (view.accel <= 0 || !Number.isFinite(slew)) {
    return direct;
  }
  if (length(frame.w) === 0 && length(frame.u) === 0) {
    return restToRest(frame, view, dt, slew, turns);
  }

  const initial = turns.longestInitial();
  // The original two-burn construction reserves a half-turn at both ends of the first
  // burn. Each acceleration is bounded by |r|/b² + (2|w| + 3|u-w|/2)/b. Solve the
  // positive quadratic root to get a guaranteed feasible starting plan.
  const change = length(sub(frame.u, frame.w));
  const half = (2 * length(frame.w) + 1.5 * change) / (2 * view.accel);
  const bound = half + Math.hypot(half, Math.sqrt(length(frame.r) / view.accel));
  let high = Math.max(1, Math.ceil(bound / dt));
  if (!Number.isSafeInteger(2 * high + initial + slew)) {
    return direct;
  }
  let best = twoBurns(frame, dt, high, initial, slew);
  while (peak(best) > view.accel) {
    high++;
    if (!Number.isSafeInteger(2 * high + initial + slew)) {
      return direct;
    }
    best = twoBurns(frame, dt, high, initial, slew);
  }
  if (direct && direct.ticks <= best.ticks) {
    best = direct;
  }

  function candidate(burn: number): boolean {
    let plan = alignBurns(frame, view, burn, dt, turns);
    if (peak(plan) > view.accel) {
      plan = twoBurns(frame, dt, burn, initial, slew);
      if (peak(plan) > view.accel) {
        return false;
      }
    }
    if (plan.ticks < best.ticks) {
      best = plan;
    }
    return true;
  }
  candidate(high);
  // A fast flyby may have an early window close to the unpowered arrival. Use the mean
  // endpoint velocity to propose durations both with and without coasting half-turns.
  const sum = add(frame.w, frame.u);
  if (dot(sum, sum) > 0) {
    for (const wait of [0, initial]) {
      for (const gap of [0, slew]) {
        const coast = add(scale(frame.w, wait * dt), scale(sum, gap * dt / 2));
        const duration = dot(sub(frame.r, coast), sum) / (dot(sum, sum) * dt);
        for (const burn of [Math.floor(duration), Math.ceil(duration)]) {
          if (burn >= 1 && burn < high && candidate(burn)) {
            high = burn;
          }
        }
      }
    }
  }
  // |u-w| <= 2*A*b. Bisection refines a feasible profile; different switch times and
  // unequal burn durations could admit a faster transfer on a general two-dimensional leg.
  let low = Math.max(0, Math.ceil(change / (2 * view.accel * dt)) - 1);
  while (high - low > 1) {
    const middle = low + Math.floor((high - low) / 2);
    if (candidate(middle)) {
      high = middle;
    } else {
      low = middle;
    }
  }
  return best;
}
