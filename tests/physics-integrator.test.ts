import { describe, expect, it } from 'vitest';
import { DEFAULT_INTEGRATION_METHOD, INTEGRATION_METHOD_LABELS, INTEGRATION_METHODS, integrateMechanical, type MechanicalEquations, type MechanicalState } from '../src/sim/physics/integrator';
import { eIntegrationMethod } from '../src/sim/physics/enums';

const oscillator: MechanicalEquations = {
  acceleration: (_time, q) => [-q[0]],
  // q1 = q0 + h*v0 - h²*q1, so a1 = -q1.
  backwardAcceleration: (_endTime, q, v, h) => [-(q[0] + h * v[0]) / (1 + h * h)],
};

function advance(initial: MechanicalState, duration: number, steps: number,
  equations: MechanicalEquations, method: eIntegrationMethod): MechanicalState {
  let state = initial;
  const h = duration / steps;
  for (let step = 0; step < steps; step++) {
    state = integrateMechanical(state, step * h, h, equations, method);
  }
  return state;
}

function error(state: MechanicalState, reference: MechanicalState): number {
  return Math.hypot(...state.q.map((value, i) => value - reference.q[i]),
    ...state.v.map((value, i) => value - reference.v[i]));
}

function expectedRatio(method: eIntegrationMethod): number {
  if (method === eIntegrationMethod.Rk4) return 16;
  if (method === eIntegrationMethod.VelocityVerlet) return 4;
  return 2;
}

it('exposes exactly the four selected schemes and defaults to semi-implicit Euler', () => {
  expect(INTEGRATION_METHODS).toEqual(['semiImplicitEuler', 'backwardEuler', 'velocityVerlet', 'rk4']);
  expect(DEFAULT_INTEGRATION_METHOD).toBe('semiImplicitEuler');
  expect(Object.keys(INTEGRATION_METHOD_LABELS)).toEqual([...INTEGRATION_METHODS]);
  const state = { q: [1], v: [0] };
  expect(integrateMechanical(state, 0, 0.5, oscillator)).toEqual({ q: [0.75], v: [-0.5] });
});

describe.each(INTEGRATION_METHODS)('%s', method => {
  it('preserves free motion without mutating the input arrays', () => {
    const state = { q: Object.freeze([1, -2]), v: Object.freeze([0.5, -0.25]) };
    const equations: MechanicalEquations = {
      acceleration: () => [0, 0], backwardAcceleration: () => [0, 0],
    };
    const next = integrateMechanical(state, 3, 0.5, equations, method);
    expect(next.q).toEqual([1.25, -2.125]);
    expect(next.v).toEqual([0.5, -0.25]);
    expect(next.q).not.toBe(state.q);
    expect(next.v).not.toBe(state.v);
    expect(state.q).toEqual([1, -2]);
    expect(state.v).toEqual([0.5, -0.25]);
  });

  it('uses its canonical position rule for a constant acceleration', () => {
    const equations: MechanicalEquations = {
      acceleration: () => [3, -4], backwardAcceleration: () => [3, -4],
    };
    const next = integrateMechanical({ q: [1, -2], v: [0.5, -0.25] }, 0, 0.2, equations, method);
    expect(next.v[0]).toBeCloseTo(1.1, 14);
    expect(next.v[1]).toBeCloseTo(-1.05, 14);
    const firstOrder = method === eIntegrationMethod.SemiImplicitEuler || method === eIntegrationMethod.BackwardEuler;
    expect(next.q[0]).toBeCloseTo(firstOrder ? 1.22 : 1.16, 14);
    expect(next.q[1]).toBeCloseTo(firstOrder ? -2.21 : -2.13, 14);
  });

  it('converges at its order against the analytic harmonic oscillator', () => {
    const initial = { q: [1], v: [0] };
    const reference = { q: [Math.cos(1)], v: [-Math.sin(1)] };
    const coarse = error(advance(initial, 1, 16, oscillator, method), reference);
    const fine = error(advance(initial, 1, 32, oscillator, method), reference);
    const ratio = coarse / fine;
    const expected = expectedRatio(method);
    expect(ratio).toBeGreaterThan(expected * 0.9);
    expect(ratio).toBeLessThan(expected * 1.1);
  });

  it('integrates a rotating force using each stage orientation', () => {
    const magnitude = 2, heading = 0.3, omega = 0.7, duration = 1.1;
    const initial = { q: [0, 0, heading], v: [0.2, -0.1, omega] };
    const equations: MechanicalEquations = {
      acceleration: (_time, q) => [magnitude * Math.cos(q[2]), magnitude * Math.sin(q[2]), 0],
      backwardAcceleration: (_time, q, v, h) => {
        const endHeading = q[2] + h * v[2];
        return [magnitude * Math.cos(endHeading), magnitude * Math.sin(endHeading), 0];
      },
    };
    const end = heading + omega * duration;
    const reference = {
      q: [0.2 * duration + magnitude / (omega * omega) * (Math.cos(heading) - Math.cos(end) - omega * duration * Math.sin(heading)),
        -0.1 * duration + magnitude / (omega * omega) * (Math.sin(heading) + omega * duration * Math.cos(heading) - Math.sin(end)), end],
      v: [0.2 + magnitude / omega * (Math.sin(end) - Math.sin(heading)),
        -0.1 + magnitude / omega * (Math.cos(heading) - Math.cos(end)), omega],
    };
    const coarse = advance(initial, duration, 16, equations, method);
    const fine = advance(initial, duration, 32, equations, method);
    const ratio = error(coarse, reference) / error(fine, reference);
    const expected = expectedRatio(method);
    expect(ratio).toBeGreaterThan(expected * 0.9);
    expect(ratio).toBeLessThan(expected * 1.1);
    expect(fine.q[2]).toBeCloseTo(end, 13);
    expect(fine.v[2]).toBe(omega);
  });
});

it('uses the actual implicit endpoint for backward Euler, with one model-owned solve', () => {
  let resolves = 0;
  const equations: MechanicalEquations = {
    acceleration: () => { throw new Error('An explicit sample cannot replace the implicit solve.'); },
    backwardAcceleration: (time, q, v, h) => {
      resolves++;
      expect(time).toBe(3.5);
      return [-(q[0] + h * v[0]) / (1 + h * h)];
    },
  };
  const next = integrateMechanical({ q: [1], v: [0] }, 3, 0.5, equations, eIntegrationMethod.BackwardEuler);
  expect(next).toEqual({ q: [0.8], v: [-0.4] });
  expect(next.v[0]).toBe(0.5 * -next.q[0]);
  expect(resolves).toBe(1);
});

it('does not silently substitute an explicit scheme when an implicit resolver is missing', () => {
  expect(() => integrateMechanical({ q: [1], v: [0] }, 0, 0.5,
    { acceleration: () => [1] }, eIntegrationMethod.BackwardEuler)).toThrow(/backwardAcceleration/);
});

it('uses classical RK4 stage times for a nonautonomous acceleration', () => {
  const times: number[] = [];
  const next = integrateMechanical({ q: [1], v: [2] }, 3, 0.5, {
    acceleration: time => { times.push(time); return [time * time]; },
  }, eIntegrationMethod.Rk4);
  expect(times).toEqual([3, 3.25, 3.25, 3.5]);
  expect(next.v[0]).toBeCloseTo(2 + (3.5 ** 3 - 3 ** 3) / 3, 13);
  expect(next.q[0]).toBeCloseTo(1 + 2 * 0.5 + 9 * 0.5 ** 2 / 2 + 3 * 0.5 ** 3 / 3 + 0.5 ** 4 / 12, 13);
});

it('returns an unchanged copy for a zero-duration step without evaluating forces', () => {
  const state = { q: [1], v: [2] };
  const next = integrateMechanical(state, 0, 0, {
    acceleration: () => { throw new Error('A zero-duration step needs no force.'); },
  }, eIntegrationMethod.BackwardEuler);
  expect(next).toEqual(state);
  expect(next.q).not.toBe(state.q);
  expect(next.v).not.toBe(state.v);
});
