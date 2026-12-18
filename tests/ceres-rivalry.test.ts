import { it, expect } from 'vitest';
import { createCeresRun } from '../src/game/sector';
import { CeresCommand } from '../src/game/ceres/CeresCommand';
import { CeresMarket } from '../src/game/ceres/CeresMarket';
import { CeresChart } from '../src/game/ceres/CeresChart';
import { eCeresPort, eDuty } from '../src/game/ceres/enums';
import { CERES } from '../src/game/ceres/tuning';
import { eSide } from '../src/sim/ship/enums';
import { SHIPS } from '../src/sim/blueprints';
import { ShipRating } from '../src/sim/ai/ShipRating';

it('turns a reported watch into a paid option at a free port, expiring on the sector clock', () => {
  const chart = new CeresChart(7);
  const market = new CeresMarket(chart, 7);
  const port = eCeresPort.Merv;
  const staff = new CeresCommand(eSide.Blue, chart, market);
  const home = chart.Map.bases[port];
  const award = { Port: port, Weight: 1, Label: home.name, Point: home.pos, Duty: eDuty.Survey,
    Reason: 'Watch', Radius: 100, Voyage: null, Cause: null };
  staff.Issue(3, award, 0);
  staff.Close(3, 5, false);
  expect(market.Option(port, 5)).toBe(eSide.Neutral);
  staff.Issue(3, award, 6);
  staff.Close(3, CERES.watch + 6, true);
  const time = CERES.watch + 7;
  expect(market.Option(port, time)).toBe(eSide.Blue);
  const before = market.Balance(eSide.Blue);
  const bill = market.Book(48, eCeresPort.Occator, time)!;
  expect(bill.To).toBe(port);
  expect(bill.Customer).toBe(eSide.Blue);
  expect(market.Balance(eSide.Blue)).toBe(before - bill.Escrow);
  expect(market.Option(port, time + CERES.coverageLife)).toBe(eSide.Neutral);
  expect(home.side).toBe(eSide.Neutral);
  expect(bill.Customer).toBe(eSide.Blue);
});

it('opens amid several phases of trade and keeps a commissioned crossing out of the public manifest', () => {
  const run = createCeresRun(undefined, 7);
  const c = run.ceres;
  expect(c.Market.Voyages.some(v => v.Departure < 0)).toBe(true);
  expect(c.Market.Voyages.some(v => v.Departure === 0)).toBe(true);
  const moving = c.Market.Voyages.find(v => v.Departure < 0)!;
  const ship = c.Traffic.Carrier(moving)!;
  expect(Math.hypot(ship.helm.s.vel.x, ship.helm.s.vel.y)).toBeGreaterThan(0);
  expect(ship.helm.s.propellant).toBeLessThan(ship.blueprint.propellant.capacity_t);
  expect(c.Sailings[0]).not.toHaveProperty('Customer');
});

it('does not count another captain’s losses as the player’s kills and exempts only a certified opposing voyage', () => {
  const run = createCeresRun(undefined, 7);
  const { ceres: c, duel } = run;
  const ships = duel.encounter.ships;
  const observer = duel.encounter.onDamage!;
  const red = ships.find(s => s.identity.side === eSide.Red)!;
  const blue = ships.find(s => s.identity.side === eSide.Blue && s !== duel.player)!;
  observer(blue, red, true, 10);
  expect(run.kills).toBe(0);
  const cargo = c.Market.Voyages.find(v => v.Customer === eSide.Red)!;
  const victim = c.Traffic.Carrier(cargo)!;
  observer(duel.player, victim, false, 20);
  expect(run.collateralHits).toBe(1);
  c.Imperial.Confirm(cargo.Id);
  observer(duel.player, victim, false, 30);
  expect(run.collateralHits).toBe(1);
  c.Market.Lose(cargo.Id);
  observer(duel.player, victim, false, 40);
  expect(run.collateralHits).toBe(2);
  const other = ships.find(s => s.identity.side === eSide.Red && s !== red)!;
  observer(duel.player, other, true, 50);
  expect(run.kills).toBe(1);
  expect(ShipRating.Design(SHIPS.sentinel)).toBeGreaterThan(ShipRating.Design(duel.player.blueprint));
});
