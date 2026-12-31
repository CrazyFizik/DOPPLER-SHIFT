import { expect, it } from 'vitest';
import { Passage } from '../src/game/ceres/Passage';
import { ShipRating } from '../src/sim/ai/ShipRating';
import { CeresChart } from '../src/game/ceres/CeresChart';
import { CeresMarket } from '../src/game/ceres/CeresMarket';
import { CERES } from '../src/game/ceres/tuning';
import { eCeresPort, eCeresRequest, eDuty } from '../src/game/ceres/enums';
import { eSide, eShipyard } from '../src/sim/ship/enums';
import { CeresYard } from '../src/game/ceres/CeresYard';
import { PlayerHelm } from '../src/sim/ship/spaceShip';
import { SHIPS } from '../src/sim/blueprints';
import { createCeresRun } from '../src/game/sector';

it('reserves space and physical lots at both ends and pays for protection separately from the carrier', () => {
  const map = new CeresChart(7);
  const market = new CeresMarket(map, 7);
  for (let i = 0; i < 4; i++) market.Risk(i, CERES.dangerLife);
  const allStock = () => map.Map.bases.reduce((sum, b) => sum + market.Stock(b.id), 0);
  const before = allStock();
  const money = market.TotalCredits;
  const bill = market.Book(40, eCeresPort.Occator, 0)!;
  expect(bill.Lots).toBeGreaterThan(1);
  expect(allStock() + bill.Lots).toBe(before);
  expect(bill.Escrow).toBe(CERES.freight + CERES.supplyPrice + CERES.escortFee);
  const account = market.Balance(eSide.Neutral);
  expect(market.Deliver(bill.Id, bill.To, bill.Due, true)).toBe(true);
  expect(market.ContractorPay).toBe(CERES.escortFee);
  expect(market.Balance(eSide.Neutral)).toBe(account + CERES.freight);
  expect(market.TotalCredits).toBe(money);
  expect(allStock()).toBe(before);
});

it('requires the named carrier to pass the watch and preserves that evidence on the same crossing', () => {
  // The first crossing on the home road is still ahead at the review.
  const run = createCeresRun(undefined, 4);
  const c = run.ceres;
  const ship = run.duel.player;
  const depart = 3_600;
  c.Update(depart - 1);
  c.Request(eCeresRequest.Retask);
  c.Update(depart);
  const order = c.Current;
  expect(order.Duty).toBe(eDuty.Escort);
  const bill = c.Market.Voyages.find(v => v.Id === order.Offer.Voyage)!;
  const carrier = c.Traffic.Carrier(bill)!;
  ship.helm.s.pos = { ...bill.Crossing };
  for (let t = 1; t <= CERES.watch; t++) c.Update(depart + t);
  expect(order.Covered).toBe(true);
  expect(order.CanComplete).toBe(false);
  carrier.helm.s.pos = { ...bill.Crossing };
  c.Update(depart + CERES.watch + 1);
  expect(order.CanComplete).toBe(true);
  expect(c.Market.Delivered).toBe(0);
});

it('shows the registered crossing, actual departure and margin to the pilot, never a buyer or live track', () => {
  const c = createCeresRun(undefined, 7).ceres;
  const trip = c.Market.Voyages.find(v => v.Departure < 0)!;
  const row = c.Sailings.find(s => s.Id === trip.Id)!;
  expect(row.Origin).toEqual(trip.Origin);
  expect(row.Crosses).toBeGreaterThan(trip.Departure);
  expect(row.Crosses).toBeLessThan(trip.Due - CERES.response);
  expect(row).not.toHaveProperty('Customer');
  expect(row).not.toHaveProperty('Pos');
});

it('keeps a shipment from granting control over the buyer’s port after a distant disruption', () => {
  const run = createCeresRun(undefined, 7);
  const c = run.ceres;
  const p = eCeresPort.Merv;
  const staff = c.Republic;
  staff.Issue(709, { Port: p, Weight: 1, Label: 'MERCHANT', Point: { x: 0, y: 0 }, Duty: eDuty.Interdict,
    Reason: 'Disruption', Radius: 100, Voyage: 22, Cause: null }, 0);
  staff.Close(709, 60, true);
  expect(c.Market.Option(p, 70)).toBe(eSide.Neutral);
});

it('refunds the insurance premium when the paid passage went unguarded', () => {
  const market = new CeresMarket(new CeresChart(4), 4);
  for (let i = 0; i < 4; i++) market.Risk(i, CERES.dangerLife);
  const bill = market.Book(40, eCeresPort.Occator, 0)!;
  const before = market.Balance(bill.Customer);
  expect(market.Deliver(bill.Id, bill.To, bill.Due)).toBe(true);
  expect(market.ContractorPay).toBe(0);
  const earned = bill.Customer === eSide.Neutral ? CERES.freight : 0;
  expect(market.Balance(bill.Customer)).toBe(before + CERES.escortFee + earned);
});

it('offers paid escorts as well as speculative raids from the state of the opening market', () => {
  const roles = new Set<eDuty>();
  for (let seed = 1; seed <= 16; seed++) {
    const run = createCeresRun(undefined, seed);
    const c = run.ceres;
    for (const order of c.Traffic.Orders) roles.add(order.Duty);
    for (let i = eCeresPort.Khiva; i <= eCeresPort.Termez; i++) {
      const inTransit = c.Market.Voyages.filter(v => v.To === i).reduce((n, v) => n + v.Lots, 0);
      expect(c.Market.Stock(i) + inTransit).toBeLessThanOrEqual(CERES.stockCap);
    }
  }
  expect(roles.has(eDuty.Escort)).toBe(true);
  expect(roles.has(eDuty.Raid)).toBe(true);
});

it('can rank a verified opposing crossing above a survey while keeping the same private ship civil on its next leg', () => {
  // An opposing crossing the player can still reach an hour early.
  const run = createCeresRun(undefined, 43);
  const c = run.ceres;
  const hq = c.Republic;
  const ship = run.duel.player;
  const bill = c.Market.Voyages.find(b => b.Id === 1)!;
  expect(bill.Customer).toBe(eSide.Red);
  const brief = { Id: run.playerGroup.id, Members: [ship.id], Pos: ship.helm.s.pos, Project: ship.blueprint,
    Rating: ShipRating.Available(ship), Speed: Passage.Speed(ship.blueprint), Direct: true, Fuel: 1,
    Detached: true, Recovering: false };
  const distance = Math.hypot(bill.Crossing.x - brief.Pos.x, bill.Crossing.y - brief.Pos.y);
  const time = bill.Crosses - Passage.Seconds(distance, brief.Project, Infinity) - 3600;
  hq.Disruption(time);
  expect(hq.Choose(brief, time).Duty).toBe(eDuty.Survey);
  hq.Confirm(bill.Id);
  expect(hq.Choose(brief, time)).toMatchObject({ Duty: eDuty.Interdict, Voyage: bill.Id });
  expect(c.Market.Lose(bill.Id)).toBe(true);
  expect(hq.Certificate(bill.Id)).toBeNull();
  expect(hq.Choose(brief, time).Duty).not.toBe(eDuty.Interdict);
});

it('commissions a public contractor and refuses a restricted project before allocating a civilian identity', () =>
{
    const run = createCeresRun(undefined, 7);
    const civilians = run.duel.encounter.ships.filter(s => s.identity.side === eSide.Neutral);
    expect(civilians.map(s => s.blueprint.id).sort()).toEqual(['swift', 'trader', 'trader', 'trader']);
    expect(civilians.every(s => s.blueprint.shipyard === eShipyard.Public)).toBe(true);
    const yard = new CeresYard(run, run.ceres.Market);
    const before = [run.nextShipId, run.nextNeutralHull];
    for (const design of [SHIPS.burevestnik, SHIPS.sentinel, SHIPS.herald])
        expect(() => yard.Commission(eSide.Neutral, design, 0, { x: 0, y: 0 }, new PlayerHelm())).toThrow(/shipyard/);
    expect([run.nextShipId, run.nextNeutralHull]).toEqual(before);
});
