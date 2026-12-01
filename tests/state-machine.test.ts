import { expect, test } from 'vitest';
import { createRng } from '../src/sim/rng';
import { roulette } from '../src/sim/ai/stateMachine/roulette';
import { StateMachine, type State } from '../src/sim/ai/stateMachine/machine';

test('roulette picks each option in proportion to its weight and never a zero one', () => {
  const random = createRng(7);
  const counts = { a: 0, b: 0, never: 0 };
  const n = 20_000;
  for (let i = 0; i < n; i++) {
    const pick = roulette([{ value: 'a' as const, weight: 1 }, { value: 'b' as const, weight: 3 }, { value: 'never' as const, weight: 0 }], random)!;
    counts[pick]++;
  }
  expect(counts.never).toBe(0);
  expect(counts.b / n).toBeCloseTo(0.75, 1);
  expect(roulette([{ value: 1, weight: 0 }], random)).toBeNull();
});

test('a machine takes a sure guard, stays without a choice, and hands the choice data to the new state', () => {
  type Context = { alarm: boolean; log: string[] };
  const states: Record<string, State<Context>> = {
    calm: { next: (c) => [{ to: 'alarm', weight: c.alarm ? 1 : 0, data: 'seeker' }], act: (c) => c.log.push('calm') },
    alarm: { enter: (c, why) => c.log.push(`enter ${String(why)}`), next: (c) => [{ to: 'calm', weight: c.alarm ? 0 : 1 }] },
  };
  const machine = new StateMachine(states, 'calm', createRng(1));
  const context: Context = { alarm: false, log: [] };
  expect(machine.step(context)).toBe('calm');
  context.alarm = true;
  expect(machine.step(context)).toBe('alarm');
  expect(context.log).toEqual(['calm', 'enter seeker']);
  expect(machine.step(context)).toBe('alarm');
  context.alarm = false;
  expect(machine.step(context)).toBe('calm');
});

test('a machine is a Markov chain: with stay 1 and leave 1 it leaves on about half the steps', () => {
  const states: Record<string, State<null>> = {
    a: { next: () => [{ to: 'a', weight: 1 }, { to: 'b', weight: 1 }] },
    b: { next: () => [{ to: 'a', weight: 1 }] },
  };
  const machine = new StateMachine(states, 'a', createRng(3));
  let left = 0;
  let inA = 0;
  for (let i = 0; i < 10_000; i++) {
    const before = machine.state;
    const after = machine.step(null);
    if (before === 'a') {
      inA++;
      if (after === 'b') left++;
    }
  }
  expect(left / inA).toBeCloseTo(0.5, 1);
});
