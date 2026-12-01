// Roulette-wheel selection: each option is chosen with a probability proportional to its weight.
// The randomness comes from a seeded stream, never Math.random (AGENTS.md, simulation rules).

export interface Weighted<T> {
  value: T;
  weight: number;
}

/**
 * One spin: an option with probability weight / Σ weights. Options with zero, negative or
 * non-finite weight never win; with no positive weight at all there is no choice (null).
 */
export function roulette<T>(options: readonly Weighted<T>[], random: () => number): T | null {
  let total = 0;
  for (const option of options) if (option.weight > 0 && Number.isFinite(option.weight)) total += option.weight;
  if (total <= 0) return null;
  let spin = random() * total;
  let last: T | null = null;
  for (const option of options) {
    if (!(option.weight > 0 && Number.isFinite(option.weight))) continue;
    last = option.value;
    spin -= option.weight;
    if (spin < 0) return option.value;
  }
  // Rounding can leave the spin a hair past the last slot.
  return last;
}
