// Fixed-step simulation clock. No pause: the only way the sim stops is a hidden tab.

/** Simulation ticks per second of game time. */
export const TICKS_PER_SECOND = 60;
export const SIM_DT = 1 / TICKS_PER_SECOND;
/** Longest real frame we honour; anything longer (tab stalls, debugger) is clamped. */
export const MAX_FRAME_REAL = 0.25;
export const WARP_LEVELS = [1, 60] as const;
export type Warp = (typeof WARP_LEVELS)[number];

export interface ClockState {
  /** Game time not yet stepped, in ticks (whole ticks subtract exactly). */
  accumulator: number;
  warp: Warp;
}

export const createClock = (): ClockState => ({ accumulator: 0, warp: 60 });

/** Returns how many SIM_DT steps to run for this real frame. */
export function advanceClock(c: ClockState, realDelta: number, hidden: boolean): number {
  if (hidden) {
    c.accumulator = 0;
    return 0;
  }
  const dt = Math.min(Math.max(realDelta, 0), MAX_FRAME_REAL);
  c.accumulator += dt * c.warp * TICKS_PER_SECOND;
  // The product and the sum each round by at most half an ulp of the total, so a tick that is due
  // within one ulp counts on this frame instead of slipping to the next one.
  const rounding = Number.EPSILON * c.accumulator;
  const steps = Math.floor(c.accumulator + rounding);
  c.accumulator = Math.max(0, c.accumulator - steps);
  return steps;
}
