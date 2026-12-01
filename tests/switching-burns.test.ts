import { expect, test } from 'vitest';
import { switchingImpulses } from '../src/sim/flight/switchingBurns';
import { add, length, scale, vec } from '../src/sim/vec';

test.each([undefined, 0.8])('recovers unequal, noncollinear burns from their measured endpoint (Ve=%s)', exhaust => {
  const dt = 0.2;
  const initial = vec(0.7, -0.2);
  const first = vec(0.3, -0.45);
  const last = vec(-0.6, 0.3);
  let pos = vec(0, 0);
  let vel = initial;
  const coast = (ticks: number) => { pos = add(pos, scale(vel, ticks * dt)); };
  const burn = (impulse: typeof initial, ticks: number) => {
    const kick = scale(impulse, 1 / ticks);
    // Integrate v(t) = -Ve log(1 - flow*t/mass) for each independently generated sample.
    const fraction = exhaust === undefined ? 0 : -Math.expm1(-length(kick) / exhaust);
    const weight = fraction === 0 ? 0.5 : (1 / -Math.log1p(-fraction) - (1 - fraction) / fraction);
    for (let tick = 0; tick < ticks; tick++) {
      pos = add(pos, scale(add(vel, scale(kick, weight)), dt));
      vel = add(vel, kick);
    }
  };
  coast(2);
  burn(first, 3);
  coast(4);
  burn(last, 2);
  const result = switchingImpulses({ r: pos, w: initial, u: vel }, dt, 2, 3, 4, 2, exhaust);
  for (const key of ['x', 'y'] as const) {
    expect(result.first[key]).toBeCloseTo(first[key], 13);
    expect(result.last[key]).toBeCloseTo(last[key], 13);
  }
});
