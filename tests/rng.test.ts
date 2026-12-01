import { expect, test } from 'vitest';
import { createRng } from '../src/sim/rng';

test('same seed gives same sequence in [0,1)', () => {
  const a = createRng(42);
  const b = createRng(42);
  for (let i = 0; i < 100; i++) {
    const v = a();
    expect(v).toBe(b());
    expect(v).toBeGreaterThanOrEqual(0);
    expect(v).toBeLessThan(1);
  }
});
