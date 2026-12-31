import { expect, it } from 'vitest';
import { fullWatch } from '../../fixtures/ceres';
import { eDuty } from '../../../src/game/ceres/enums';
import { CERES } from '../../../src/game/ceres/tuning';
import { eGroupTemplate } from '../../../src/sim/ai/enums';
import { eSide } from '../../../src/sim/ship/enums';
import { stepFlightState } from '../../../src/sim/ship/flightState';
import { applyOrder } from '../../../src/sim/ship/spaceShip';
import { length, sub } from '../../../src/sim/vec';

it('flies the private and naval escorts to discharge, pays once and berths the same three naval hulls', () => {
  const run = fullWatch(10, true);
  const { Market, Traffic, Empire } = run.ceres;
  const hull = (id: number) => run.duel.encounter.ships.find(s => s.id === id)!;
  const group = run.command.groups.find(g => g.template === eGroupTemplate.EscortGroup)!;
  const naval = group.members.map(hull);
  const task = Empire.Order(group.id)!;
  const bill = Market.Voyages.find(v => v.Id === task.Offer.Voyage)!;
  const transport = Traffic.Transports.find(t => t.Voyage === bill.Id)!;
  const privateGuard = hull(transport.Escorts[0]);
  const ship = hull(transport.PrizeShip);
  const ships = [ship, privateGuard, ...naval];
  expect(task.Duty).toBe(eDuty.Escort);
  expect(bill.Insured).toBe(true);
  expect(transport.Escorts).toHaveLength(1);
  const original = Market.TotalCredits;
  let maximum = 0;
  let time = 0;
  let delivered = false;
  // Isolate flight, payments and the desk. No combat or synthetic movement in this fixture.
  while (time < bill.Due && Empire.Order(group.id)) {
    time++;
    for (const s of ships) for (const order of s.controller.orders(s, 1)) applyOrder(s, order, time);
    for (const s of ships) stepFlightState(s.helm, 1);
    run.ceres.Update(time);
    if (delivered) continue;
    for (const s of ships.slice(1)) maximum = Math.max(maximum, length(sub(s.helm.s.pos, ship.helm.s.pos)));
    if (Market.Voyages.includes(bill)) {
      if (Market.ContractorPay || Empire.Order(group.id) !== task) throw new Error('Escort released before arrival at ' + time);
    } else {
      delivered = true;
      expect(task.Met).toBe(true);
      expect(task.Covered).toBe(true);
      expect(Empire.Order(group.id)?.Duty).toBe(eDuty.Return);
      expect(Market.Delivered).toBe(1);
      expect(Market.ContractorPay).toBe(CERES.escortFee);
    }
  }
  expect(delivered).toBe(true);
  expect(maximum).toBeLessThan(CERES.stationRadius);
  expect(Empire.Order(group.id)).toBeFalsy();
  expect(run.ceres.Moored(eSide.Red).some(berth => berth.every((s, i) => s === naval[i]) && berth.length === 3)).toBe(true);
  for (const s of naval) expect(run.duel.encounter.ships).not.toContain(s);
  expect(Market.TotalCredits).toBe(original);
}, 60_000);
