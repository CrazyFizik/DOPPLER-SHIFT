import { expect, test } from 'vitest';
import { eReport, eReportLevel } from '../src/game/enums';
import { createBridgeReport } from '../src/ui/duelControls';
import type { CombatFeedbackEntry } from '../src/game/combatFeedback';

function entry(id: number, kind: CombatFeedbackEntry['kind']): CombatFeedbackEntry {
  return { id, kind, time: id, text: kind, report: eReport.Hit, level: eReportLevel.Advisory };
}

test('a hit stays readable across frames at high warp and outranks routine reports arriving together', () => {
  const report = createBridgeReport();
  const intercepted = entry(1, 'defence');
  const damage = entry(2, 'damage');
  const missed = entry(3, 'miss');
  expect(report([intercepted], 0)).toBe(intercepted);
  expect(report([intercepted, damage, missed], 16)).toBe(intercepted);
  expect(report([intercepted, damage, missed], 1000)).toBe(damage);
  expect(report([intercepted, damage, missed, entry(4, 'miss')], 1020)).toBe(damage);
  expect(report([intercepted, damage, missed, entry(4, 'miss')], 2600)).toBe(damage);
});

test('the last bridge report remains visible until another arrives', () => {
  const report = createBridgeReport();
  const intercepted = entry(1, 'defence');
  expect(report([], 0)).toBeUndefined();
  expect(report([intercepted], 50)).toBe(intercepted);
  expect(report([intercepted], 100_000)).toBe(intercepted);
});
