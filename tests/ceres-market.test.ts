import { it, expect } from 'vitest';
import { CeresChart } from '../src/game/ceres/CeresChart';
import { CeresMarket } from '../src/game/ceres/CeresMarket';
import { eCeresPort } from '../src/game/ceres/enums';
import { eSide } from '../src/sim/ship/enums';

function open(seed = 23) {
  return new CeresMarket(new CeresChart(seed), seed);
}

it('holds a cargo and one deposit until a physical visit at the correct port', () => {
  const market = open();
  const from = eCeresPort.Occator;
  const before = market.Stock(from);
  const money = market.TotalCredits;
  const voyage = market.Book(40, from, 0)!;
  expect(voyage).not.toBeNull();
  expect(market.Stock(from)).toBe(before - voyage.Lots);
  expect(market.Book(40, from, 10)).toBeNull();
  expect(market.TotalCredits).toBe(money);
  const previous = market.Stock(voyage.To);
  expect(market.Deliver(voyage.Id, from, 1)).toBe(false);
  expect(market.Deliver(voyage.Id, voyage.To, voyage.Due)).toBe(true);
  expect(market.Deliver(voyage.Id, voyage.To, voyage.Due)).toBe(false);
  expect(market.Stock(voyage.To)).toBe(previous + voyage.Lots);
  expect(market.TotalCredits).toBe(money);
  expect(market.Voyages).toHaveLength(0);
});

it('settles a loss once without making another service lot', () => {
  const market = open();
  const total = market.TotalCredits;
  const before = market.Stock(eCeresPort.Dawn);
  const voyage = market.Book(41, eCeresPort.Dawn, 0)!;
  const paid = market.Balance(voyage.Customer);
  expect(market.Lose(voyage.Id)).toBe(true);
  expect(market.Balance(voyage.Customer)).toBeGreaterThan(paid);
  expect(market.Lose(voyage.Id)).toBe(false);
  expect(market.TotalCredits).toBe(total);
  expect(market.Stock(eCeresPort.Dawn)).toBe(before - voyage.Lots);
});

it('charges all three flags the same stock and money for each visit, refuses empty stock', () => {
  const market = open();
  const cost = [];
  for (const side of [eSide.Blue, eSide.Red, eSide.Neutral]) {
    const before = market.Balance(side);
    expect(market.Service(eCeresPort.Occator, side)).toBe(true);
    cost.push(before - market.Balance(side));
  }
  expect(cost).toEqual([2, 2, 2]);
  const port = eCeresPort.Dawn;
  const left = market.Stock(port);
  for (let i = 0; i < left; i++) expect(market.Service(port, eSide.Red)).toBe(true);
  const last = market.Balance(eSide.Red);
  expect(market.Service(port, eSide.Red)).toBe(false);
  expect(market.Balance(eSide.Red)).toBe(last);
  market.Update(86_400);
  expect(market.Stock(port)).toBeGreaterThan(0);
});

it('selects buyers from available stock, funding and geography across seeds', () => {
  const clients = new Set<eSide>();
  for (let seed = 1; seed <= 60; seed++) {
    const market = open(seed);
    const first = market.Book(40, eCeresPort.Occator, 0)!;
    clients.add(first.Customer);
    expect(first.Due).toBeGreaterThan(12 * 3600);
    const second = market.Book(41, eCeresPort.Dawn, 0)!;
    expect(second.Id).not.toBe(first.Id);
    expect(market.Voyages).toHaveLength(2);
  }
  expect(clients.size).toBe(3);
});
