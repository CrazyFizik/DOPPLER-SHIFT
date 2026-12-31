import { expect, it } from 'vitest';
import { createCeresRun } from '../src/game/sector';
import { eDuty, eDispatch } from '../src/game/ceres/enums';
import { Formation } from '../src/sim/ai/Formation';
import { CERES } from '../src/game/ceres/tuning';
import { eSide } from '../src/sim/ship/enums';
import { eGroupTemplate } from '../src/sim/ai/enums';
import { BandPlan } from '../src/sim/comms/BandPlan';

it('puts drifting fields on seeded approaches as well as near the anchorage, without adding more rocks', () => {
  const run = createCeresRun(undefined, 7);
  const fields = run.duel.encounter.environment.fields;
  expect(fields).toHaveLength(4);
  const ranges = fields.map(f => Math.hypot(f.center.x, f.center.y));
  expect(ranges.filter(d => d < 10_000)).toHaveLength(1);
  expect(ranges.filter(d => d > 60_000)).toHaveLength(3);
  expect(createCeresRun(undefined, 7).duel.encounter.environment.fields).toEqual(fields);
});

it('delivers the common order to each receiver, withholds it on a failed link and catches up on the next review', () => {
  const run = createCeresRun(undefined, 7);
  const c = run.ceres;
  const squadron = run.command.groups.find(g => g.template === eGroupTemplate.EscortGroup)!;
  expect(squadron.members).toHaveLength(3);
  // Isolate delivery from the reserve check on a possible second passage.
  for (const member of run.duel.encounter.ships) {
    if (squadron.members.includes(member.id)) member.helm.s.propellant = member.blueprint.propellant.capacity_t;
  }
  const ship = run.duel.encounter.ships.find(s => s.id === squadron.members[2])!;
  const latest = (id: number) => c.Radio.History.filter(d => d.Kind === eDispatch.Order && d.Ship === id).at(-1);
  const first = c.Empire.Order(squadron.id)!;
  for (const id of squadron.members) expect(latest(id)?.Order).toBe(first.Id);
  ship.units.avionics.comms.Tune(BandPlan.NetOf(eSide.Neutral));
  const now = CERES.minimumTenure + 1;
  const pos = ship.helm.s.pos;
  c.Empire.Sighting(99, 88, 7, { x: pos.x + 35_000, y: pos.y }, 50, now);
  c.Update(now);
  const next = c.Empire.Order(squadron.id)!;
  expect(next.Duty).toBe(eDuty.Search);
  for (const id of squadron.members) expect(latest(id)?.Order).toBe(id === ship.id ? first.Id : next.Id);
  ship.units.avionics.comms.Tune(BandPlan.NetOf(eSide.Red));
  c.Update(now + CERES.review);
  expect(latest(ship.id)).toMatchObject({ Group: squadron.id, Order: next.Id });
  expect(c.AlliedOrders.every(o => o.Side === eSide.Blue && o.Group !== run.playerGroup.id)).toBe(true);
  run.duel.player.units.avionics.comms.Tune(BandPlan.NetOf(eSide.Neutral));
  expect(c.AlliedOrders).toHaveLength(0);
});

it('forms a physical convoy after the paid escort meets the carrier', () => {
  const run = createCeresRun(undefined, 2);
  const c = run.ceres;
  const job = c.Traffic.Orders.find(o => o.Duty === eDuty.Escort)!;
  const bill = c.Market.Voyages.find(v => v.Id === job.Offer.Voyage)!;
  const guard = run.duel.encounter.ships.find(s => s.id === job.Group)!;
  const carrier = c.Traffic.Carrier(bill)!;
  const transport = () => c.Traffic.Transports.find(t => t.Voyage === bill.Id);
  expect(transport()).toMatchObject({ Template: 'transport', PrizeShip: carrier.id, Escorts: [] });
  const port = run.map.bases[bill.To].pos;
  guard.helm.s.pos = { ...bill.Crossing };
  carrier.helm.s.pos = { ...bill.Crossing };
  c.Traffic.Update(1);
  expect(transport()?.Escorts).toEqual([guard.id]);
  const station = guard.controller.orders(guard, 5).find(o => o.kind === 'station');
  expect(station).toMatchObject({ leader: carrier.id, velocity: carrier.helm.s.vel });
  if (station?.kind === 'station') {
    expect(Math.hypot(station.point.x - bill.Crossing.x, station.point.y - bill.Crossing.y)).toBeCloseTo(
      Math.max(CERES.wingOffset, Formation.Clearance([carrier.blueprint, guard.blueprint])),
    );
  }
  guard.units.avionics.comms.Tune(BandPlan.NetOf(eSide.Blue));
  const action = guard.controller.orders(guard, 5).find(o => o.kind === 'goTo');
  expect(action?.kind).toBe('goTo');
  if (action?.kind === 'goTo') {
    expect(Math.hypot(action.point.x - port.x, action.point.y - port.y)).toBeLessThan(CERES.stationRadius);
  }
  guard.units.avionics.comms.Tune(BandPlan.NetOf(eSide.Neutral));
  c.Traffic.Update(bill.Crosses + CERES.crossingGrace + 1);
  expect(c.Traffic.Orders.find(o => o.Group === guard.id)?.Duty).toBe(eDuty.Escort);
  guard.units.hull.structure.Destroy();
  expect(transport()?.Escorts).toEqual([]);
});

it('requires the same local identity for a detached AI captain as for the player', () => {
  const run = createCeresRun(undefined, 7);
  const c = run.ceres;
  const ship = run.duel.encounter.ships.find(s => s !== run.duel.player && s.identity.side === eSide.Blue)!;
  const bill = c.Market.Voyages.find(v => v.Customer === eSide.Red)!;
  c.Republic.Confirm(bill.Id);
  ship.helm.s.pos = { ...c.Traffic.Carrier(bill)!.helm.s.pos };
  expect(c.Traffic.Divert(bill, ship, 1, c.Republic.Certificate(bill.Id))).toBe(false);
  expect(c.Market.Lost).toBe(0);
});
