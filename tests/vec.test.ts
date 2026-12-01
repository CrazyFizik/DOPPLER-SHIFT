import { expect, test } from 'vitest';
import { normalize, toBearingDeg, vec, wrapAngle } from '../src/sim/vec';

test('wrapAngle maps 3π/2 to −π/2', () => expect(wrapAngle(1.5 * Math.PI)).toBeCloseTo(-Math.PI / 2, 12));

test('bearing: east is 090, north is 000, west is 270', () => {
  expect(toBearingDeg(0)).toBeCloseTo(90);
  expect(toBearingDeg(Math.PI / 2)).toBeCloseTo(0);
  expect(toBearingDeg(Math.PI)).toBeCloseTo(270);
});

test('normalize of zero vector is zero, not NaN', () => expect(normalize(vec(0, 0))).toEqual({ x: 0, y: 0 }));
