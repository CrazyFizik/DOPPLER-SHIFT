import { it, expect } from 'vitest';
import { createCeresRun, stepSectorRun } from '../src/game/sector';
import { eDuty, eDispatch } from '../src/game/ceres/enums';
import { CERES } from '../src/game/ceres/tuning';
import { eSide } from '../src/sim/ship/enums';

it('dispatches real captains on funded cargo and independent jobs from turn zero', () => {
  const run = createCeresRun(undefined, 7);
  const { Market, Traffic, Radio } = run.ceres;
  for (const voyage of Market.Voyages) {
    const order = Traffic.Orders.find(o => o.Group === voyage.Carrier)!;
    expect(order.Duty).toBe(eDuty.Deliver);
    expect(order.Offer.Port).toBe(voyage.To);
    expect(Radio.History.some(d => d.Kind === eDispatch.Order && d.Ship === voyage.Carrier)).toBe(true);
  }
  expect(Traffic.Orders.some(o => o.Duty === eDuty.Raid)).toBe(true);
  for (let i = 0; i < 10; i++) stepSectorRun(run);
  for (const v of Market.Voyages) {
    const ship = run.duel.encounter.ships.find(s => s.id === v.Carrier)!;
    if (v.Departure === 0) expect(ship.helm.orderKind).toBe('goTo');
    else expect(Math.hypot(ship.helm.s.vel.x, ship.helm.s.vel.y)).toBeGreaterThan(0);
  }
});

it('cannot deliver by crossing a port at speed, and unloads exactly once after berthing', () => {
  const run = createCeresRun(undefined, 7);
  const { Traffic, Market } = run.ceres;
  const bill = Market.Voyages[0];
  const ship = run.duel.encounter.ships.find(s => s.id === bill.Carrier)!;
  const stock = Market.Stock(bill.To);
  ship.helm.s.pos = { ...run.map.bases[bill.To].pos };
  ship.helm.s.vel.x = 4;
  Traffic.Update(1);
  expect(Market.Delivered).toBe(0);
  ship.helm.s.vel.x = 0;
  Traffic.Update(2);
  Traffic.Update(2 + CERES.serviceSeconds);
  expect(Market.Stock(bill.To)).toBe(stock + bill.Lots);
  expect(Market.Delivered).toBe(1);
  expect(Traffic.Orders.find(o => o.Group === bill.Carrier)?.Duty).toBe(eDuty.Recover);
  Traffic.Update(3 + CERES.serviceSeconds);
  expect(Market.Delivered).toBe(1);
});

it('makes a private seizure a paid physical event and gives the next crossing a reason to hire cover', () => {
  const run = createCeresRun(undefined, 7);
  const { Traffic, Market } = run.ceres;
  const job = Traffic.Orders.find(o => o.Duty === eDuty.Raid)!;
  const bill = Market.Voyages.find(v => v.Id === job.Offer.Voyage)!;
  const actor = (id: number) => run.duel.encounter.ships.find(s => s.id === id)!;
  const cargo = actor(bill.Carrier);
  actor(job.Group).helm.s.pos = { ...job.Offer.Point };
  Traffic.Update(1);
  expect(Market.Lost).toBe(0);
  const before = Market.TotalCredits;
  cargo.helm.s.pos = { ...job.Offer.Point };
  Traffic.Update(2);
  expect(Market.Lost).toBe(1);
  expect(Market.ContractorPay).toBeGreaterThan(0);
  expect(Market.TotalCredits).toBe(before);
  expect(Market.Danger(bill.To, 3)).toBe(true);
  expect(Traffic.Orders.find(o => o.Group === bill.Carrier)?.Duty).toBe(eDuty.Recover);
  expect(run.score).toBe(0);
  expect(run.civiliansLost).toBe(0);
  expect(cargo.identity.side).toBe(eSide.Neutral);
});
