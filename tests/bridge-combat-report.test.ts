import { expect, test } from 'vitest';
import { eReport, eReportLevel } from '../src/game/enums';
import { BridgeReportQueue } from '../src/ui/BridgeReportQueue';
import type { CombatFeedbackEntry } from '../src/game/combatFeedback';

function entry(id: number, kind: CombatFeedbackEntry['kind']): CombatFeedbackEntry {
  return { id, kind, time: id, text: kind, report: eReport.Hit, level: eReportLevel.Advisory };
}

test('a hit stays readable across frames at high warp and outranks routine reports arriving together', () => {
  const queue = new BridgeReportQueue();
  const report = (entries: Parameters<BridgeReportQueue['Update']>[0], now: number) => queue.Update(entries, now);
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
  const queue = new BridgeReportQueue();
  const report = (entries: Parameters<BridgeReportQueue['Update']>[0], now: number) => queue.Update(entries, now);
  const intercepted = entry(1, 'defence');
  expect(report([], 0)).toBeUndefined();
  expect(report([intercepted], 50)).toBe(intercepted);
  expect(report([intercepted], 100_000)).toBe(intercepted);
});

function fault(id: number, text: string, report: eReport, level: eReportLevel): CombatFeedbackEntry {
  return { ...entry(id, 'casualty'), text, report, level };
}

test('a later hull hit cannot replace a pending equipment alert at high warp', () => {
  const queue = new BridgeReportQueue();
  const report = (entries: Parameters<BridgeReportQueue['Update']>[0], now: number) => queue.Update(entries, now);
  const hull = entry(1, 'damage');
  const fuel = fault(2, 'FUEL DAMAGED', eReport.UnitDamaged, eReportLevel.Caution);
  const hits = [hull, fuel, entry(3, 'damage'), entry(4, 'hit')];
  expect(report([hull], 0)).toBe(hull);
  expect(report([hull, fuel], 16)).toBe(hull);
  expect(report(hits, 899)).toBe(hull);
  expect(report(hits, 900)).toBe(fuel);
  expect(report(hits, 5000)).toBe(fuel);
});

test('each equipment transition reaches the banner once, in order, even as the log rolls over', () => {
  const queue = new BridgeReportQueue();
  const report = (entries: Parameters<BridgeReportQueue['Update']>[0], now: number) => queue.Update(entries, now);
  const pds = fault(2, 'PDS DAMAGED', eReport.UnitDamaged, eReportLevel.Caution);
  const fuel = fault(3, 'FUEL DAMAGED', eReport.UnitDamaged, eReportLevel.Caution);
  const failure = fault(5, 'PDS FAILURE', eReport.UnitCritical, eReportLevel.Warning);
  const restored = fault(6, 'FUEL RESTORED', eReport.UnitOnline, eReportLevel.Advisory);
  const burst = [entry(1, 'damage'), pds, fuel, entry(4, 'damage'), failure];
  expect(report(burst, 0)).toBe(pds);
  expect(report(burst, 10)).toBe(pds);
  const tail = [failure, restored, entry(7, 'damage')];
  expect(report(tail, 4000)).toBe(fuel);
  expect(report(tail, 8000)).toBe(failure);
  expect(report(tail, 12000)).toBe(restored);
  expect(report(tail, 16000)).toBe(restored);
  const hit = entry(8, 'hit');
  expect(report([hit], 17000)).toBe(hit);
});

test('crew outcomes take precedence and retire obsolete equipment alerts after ship loss', () => {
  const queue = new BridgeReportQueue();
  const report = (entries: Parameters<BridgeReportQueue['Update']>[0], now: number) => queue.Update(entries, now);
  const fuel = fault(1, 'FUEL DAMAGED', eReport.UnitDamaged, eReportLevel.Caution);
  const pds = fault(2, 'PDS FAILURE', eReport.UnitCritical, eReportLevel.Warning);
  expect(report([fuel, pds], 0)).toBe(fuel);
  const death = entry(4, 'crew-dead');
  const log = [fuel, pds, entry(3, 'loss'), death];
  expect(report(log, 1000)).toBe(death);
  expect(report(log, 6000)).toBe(death);
});

test('a power transition and a subsequent air warning cannot erase equipment reports', () => {
  const queue = new BridgeReportQueue();
  const report = (entries: Parameters<BridgeReportQueue['Update']>[0], now: number) => queue.Update(entries, now);
  const failure = fault(1, 'ENGINE FAILURE', eReport.UnitCritical, eReportLevel.Warning);
  const scram = entry(2, 'power');
  const fuel = fault(3, 'FUEL DAMAGED', eReport.UnitDamaged, eReportLevel.Caution);
  const air = entry(4, 'air');
  expect(report([failure, scram], 0)).toBe(failure);
  expect(report([scram, fuel, air], 1999)).toBe(failure);
  expect(report([], 2000)).toBe(scram);
  expect(report([], 4000)).toBe(fuel);
  expect(report([], 6000)).toBe(air);
});
