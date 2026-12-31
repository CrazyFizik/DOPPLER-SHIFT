/** Seeded pseudo-random generator (mulberry32). Returns values in [0, 1). */
export function createRng(seed: number): () => number {
  let a = seed >>> 0;
  const draw = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return Object.assign(draw, { Clone: () => createRng(a) });
}

/** A scripted override needs its own continuation. Never share a closure or silently restart it. */
export function cloneRng(draw: () => number): () => number {
  if (!('Clone' in draw) || typeof draw.Clone !== 'function') throw new Error('Random stream has no continuation');
  return draw.Clone();
}

/** A 32-bit mix of two integers, for separate seeded streams (per ship, per generator step). */
export function mix(a: number, b: number): number {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ b;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}
