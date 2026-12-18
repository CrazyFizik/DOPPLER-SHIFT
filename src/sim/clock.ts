// Fixed-step simulation clock. No pause: the only way the sim stops is a hidden tab.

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

export interface ClockState {
  /** Game time not yet stepped, in 1/60 s units regardless of the selected rate. */
  accumulator: number;
  warp: Warp;
}

export const createClock = (): ClockState => ({ accumulator: 0, warp: 60 });

/** Returns how many fixed steps of the selected duration to run for this real frame. */
export function advanceClock(c: ClockState, realDelta: number, hidden: boolean, rate: SimulationRate = TICKS_PER_SECOND): number {
  if (hidden) {
    c.accumulator = 0;
    return 0;
  }
  const dt = Math.min(Math.max(realDelta, 0), MAX_FRAME_REAL);
  c.accumulator += dt * c.warp * TICKS_PER_SECOND;
  // The product and the sum each round by at most half an ulp of the total, so a tick that is due
  // within one ulp counts on this frame instead of slipping to the next one.
  const rounding = Number.EPSILON * c.accumulator;
  const unitsPerStep = TICKS_PER_SECOND / rate;
  const steps = Math.floor((c.accumulator + rounding) / unitsPerStep);
  c.accumulator = Math.max(0, c.accumulator - steps * unitsPerStep);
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

  advance(dt: number): number | undefined {
    const now = this.elapsed;
    this.elapsed += dt * TICKS_PER_SECOND;
    if (now < this.next) return undefined;
    this.next += this.interval;
    return now * SIM_DT;
  }
}
