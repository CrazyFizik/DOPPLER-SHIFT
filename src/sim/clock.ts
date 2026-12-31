// Fixed-step simulation clock. No pause: the only way the sim stops is a hidden tab.

/** Event times in seconds can differ by subtraction round-off within a fixed step. */
export function SameTime(a: number, b: number): boolean
{
    return Math.abs(a - b) < 1e-8;
}

/** Simulation ticks per second of game time. */
export const TICKS_PER_SECOND = 60;
export const SIM_DT = 1 / TICKS_PER_SECOND;
export const DEFAULT_GAME_RATE = 1;
export const SIMULATION_RATES = [DEFAULT_GAME_RATE, TICKS_PER_SECOND] as const;
export type SimulationRate = (typeof SIMULATION_RATES)[number];
/** Longest real frame we honour; anything longer (tab stalls, debugger) is clamped. */
export const MAX_FRAME_REAL = 0.25;
export const WARP_LEVELS = [1, 60] as const;
export type Warp = (typeof WARP_LEVELS)[number];

export interface ClockState
{
    /** Unspent game time in 1/60 s units regardless of the selected step. */
    accumulator: number;
    /** Bound on arithmetic and timestamp roundoff in the same units. */
    roundoff: number;
    /** Warp of the last timestamp interval, or zero for a standalone delta. */
    frameWarp: Warp | 0;
    warp: Warp;
}

export const createClock = (): ClockState => ({ accumulator: 0, roundoff: 0, frameWarp: 0, warp: 60 });

/** Frame timestamps lose fractional precision as the session gets longer. */
export function AdvanceFrameClock(c: ClockState, previous_ms: number, now_ms: number, hidden: boolean, rate: SimulationRate = TICKS_PER_SECOND): number
{
    return advanceClock(c, (now_ms - previous_ms) / 1000, hidden, rate, now_ms);
}

/** Returns how many fixed steps of the selected duration to run for this real frame. */
export function advanceClock(c: ClockState, realDelta: number, hidden: boolean, rate: SimulationRate = TICKS_PER_SECOND, frameEnd_ms?: number): number
{
    if (hidden)
    {
        c.accumulator = 0;
        c.roundoff = 0;
        c.frameWarp = 0;
        return 0;
    }

    const dt = Math.min(Math.max(realDelta, 0), MAX_FRAME_REAL);
    const ticksPerRealSecond = c.warp * TICKS_PER_SECOND;
    const elapsed = dt * ticksPerRealSecond;
    const pending = c.accumulator + elapsed;
    const unitsPerStep = TICKS_PER_SECOND / rate;

    // Account for scaling and adding each delta since the last exact boundary.
    // The host can clear the remainder on a visibility change or a lab restart.
    let tolerance = c.accumulator === 0 ? 0 : c.roundoff;
    // A repeated timestamp may spend an existing remainder at a new rate.
    // Adding zero is exact and cannot increase the tolerance.
    if (dt > 0)
    {
        tolerance += Number.EPSILON * (elapsed + pending);

        // At constant warp, interior timestamps cancel in the sum of deltas.
        // Bound both endpoints once, then only the growth in their magnitude.
        // A speed change starts a new span but keeps the old span's error.
        if (frameEnd_ms !== undefined && dt === realDelta)
        {
            const continuing = c.accumulator > 0 && c.frameWarp === c.warp;
            const span_s = continuing ? dt : frameEnd_ms / 1000;
            tolerance += Number.EPSILON * span_s * ticksPerRealSecond;
            c.frameWarp = c.warp;
        }
        else
        {
            c.frameWarp = 0;
        }
    }
    const steps = Math.floor((pending + tolerance) / unitsPerStep);

    // Use the same bound on both sides of a deadline. A timestamp already
    // accepted at x60 must not leave a fractional debt when switching to x1.
    const remainder = pending - steps * unitsPerStep;
    c.accumulator = remainder <= tolerance ? 0 : remainder;
    c.roundoff = c.accumulator === 0 ? 0 : tolerance;
    return steps;
}

/** A visit in (before, after]. A stable zero-based index spreads batches without a second clock. */
export function crossedInterval(before: number, after: number, seconds: number, index = 0): boolean {
  const units = seconds * TICKS_PER_SECOND;
  if (after - before >= units) return true;
  // Reverse the index bits into a fraction (0, 1/2, 1/4, 3/4, ...).
  // Each new group fills gaps without moving existing visits.
  let phase = 0;
  for (let weight = units / 2; index > 0; weight /= 2, index = Math.floor(index / 2)) {
    if (index % 2) phase += weight;
  }
  const offset = Math.floor(phase);
  return Math.floor((after + offset) / units) > Math.floor((before + offset) / units);
}

/** Local clock for controllers: first decision on schedule, then one per elapsed interval. */
export class DecisionClock {
  private readonly interval: number;
  private next: number;

  constructor(seconds: number, private elapsed = 0) {
    this.interval = seconds * TICKS_PER_SECOND;
    this.next = Math.ceil(elapsed / this.interval) * this.interval;
  }

  Clone(): DecisionClock {
    const copy = new DecisionClock(this.interval / TICKS_PER_SECOND, this.elapsed);
    copy.next = this.next;
    return copy;
  }

  advance(dt: number): number | undefined {
    const now = this.elapsed;
    this.elapsed += dt * TICKS_PER_SECOND;
    if (now < this.next) return undefined;
    this.next += this.interval;
    return now * SIM_DT;
  }
}
