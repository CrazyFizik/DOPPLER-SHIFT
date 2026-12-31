import { expect, test } from 'vitest';
import { traceEngagement } from './fixtures/weaponTrace';

test.each([1, 60] as const)('equal step schedules survive regrouping frames and reversing observations (%i Hz)', rate => {
  for (const seed of [14, 29]) {
    const reference = traceEngagement(seed, rate, 60, false);
    expect(reference).toHaveLength(4 * rate);
    for (const [warp, reverse] of [[60, false], [1, false], [60, true]] as const) {
      const actual = traceEngagement(seed, rate, warp, reverse);
      expect(actual).toHaveLength(reference.length);
      for (let i = 0; i < reference.length; i++) {
        const expected = reference[i];
        for (const phase of Object.keys(expected) as (keyof typeof expected)[]) {
          expect(actual[i][phase], `seed ${seed}, tick ${expected.tick}, ${phase}`).toEqual(expected[phase]);
        }
      }
    }
  }
});

test('a round released after sensing cannot attract defensive fire while the other ship is silent', () => {
  const end = traceEngagement(14, 1, 60, false).at(-1)!;
  expect(end.release[0]).toMatchObject({ serial: 1, aboard: 2 });
  expect(end.end[0].reports.map(r => r.kind).filter(k => k === 'launch' || k === 'intercepted')).toEqual(['launch']);
  expect(end.end[1].reports.filter(r => r.kind === 'defence')).toHaveLength(0);
  expect(end.round).toHaveLength(1);
  expect(end.burst).toHaveLength(0);
  expect(end.defence[1].mounts[0].ammo_s).toBe(20);
});

test('an unopposed coasting weapon bursts on the swept boundary before the end pose', () => {
  const end = traceEngagement(29, 1, 60, false).at(-1)!;
  expect(end.burst).toHaveLength(1);
  expect(end.burst[0].time).toBeCloseTo(20 / 6, 9);
  expect(end.burst[0].pos.x).toBeCloseTo(-5);
  expect(end.end[1].hull).toBeLessThan(100);
  expect(end.end[1].reports.some(r => r.kind === 'damage')).toBe(true);
});
