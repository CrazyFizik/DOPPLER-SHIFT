import { fullWatch } from './fixtures/ceres';
import { expect, it } from 'vitest';
import { createCeresRun, openMissions, sendSos, stepSectorRun } from '../src/game/sector';
import { eCeresPort, eCeresRequest, eDuty } from '../src/game/ceres/enums';
import { CERES } from '../src/game/ceres/tuning';
import { eGroupTemplate } from '../src/sim/ai/enums';
import { eSide } from '../src/sim/ship/enums';
import { BandPlan } from '../src/sim/comms/BandPlan';

it('turns a delivered request into support from a second group while silence leaves it on patrol', () => {
  const decide = (report: boolean) => {
    const run = createCeresRun(undefined, 7);
    const ship = run.duel.player;
    const c = run.ceres;
    const order = c.Current;
    const point = { ...order.Offer.Point };
    ship.helm.s.pos = point;
    if (report) c.Report({ kind: 'contact', from: ship.id, time: 0, track: 19,
      pos: point, uncertainty: 1, shipClass: 'Resolute-class frigate' });
    expect(c.Request(eCeresRequest.Support)).toBe(true);
    c.Update(1);
    expect(c.Current).toBe(order);
    expect(openMissions(run)).toHaveLength(1);
    return c.AlliedOrders.map(o => o.Duty);
  };
  expect(decide(false)).not.toContain(eDuty.Search);
  expect(decide(true)).toContain(eDuty.Search);
});

it('diverts only a live, verified cargo from the local picture without replacing the standing commission', () => {
  const run = fullWatch(7, true);
  const c = run.ceres;
  const order = c.Current;
  const v = c.Market.Voyages.find(v => v.Customer === eSide.Red)!;
  const carrier = c.Traffic.Carrier(v)!;
  const p = carrier.helm.s.pos;
  run.duel.player.helm.s.pos = { x: p.x + 1_000, y: p.y + 500 };
  expect(c.Divert(v.Id)).toBe(false);
  expect(c.Request(eCeresRequest.Verify, v.Id)).toBe(true);
  stepSectorRun(run);
  expect(c.Certificate(v.Id)).toBe(eSide.Red);
  expect(c.CanDivert(v.Id)).toBe(false);
  run.duel.playerHelm.push({ kind: 'radar', on: true });
  for (let i = 0; i < 60 && !c.CanDivert(v.Id); i++) stepSectorRun(run);
  expect(c.Certificate(v.Id)).toBe(eSide.Red);
  expect(c.CanDivert(v.Id)).toBe(true);
  // The carrier kept moving while the radar confirmed it; close the range again before the call.
  const q = carrier.helm.s.pos;
  run.duel.player.helm.s.pos = { x: q.x + 1_000, y: q.y + 500 };
  // The local escort can refuse diversion. Its assignment does not give the player a hidden position report.
  const escort = run.command.groups.find(g => g.template === eGroupTemplate.EscortGroup)!;
  expect(c.Empire.Order(escort.id)?.Offer.Voyage).toBe(v.Id);
  expect(c.Divert(v.Id)).toBe(false);
  expect(c.Market.Voyages).toContain(v);
  // Clear every Red warship from the carrier: the faster carrier now passes a garrison, which covers it too.
  for (const guard of run.duel.encounter.ships.filter(s => s.identity.side === eSide.Red)) {
    if (Math.hypot(guard.helm.s.pos.x - carrier.helm.s.pos.x, guard.helm.s.pos.y - carrier.helm.s.pos.y) <= CERES.rendezvous
      || escort.members.includes(guard.id)) guard.helm.s.pos = { x: carrier.helm.s.pos.x + CERES.rendezvous * 2, y: carrier.helm.s.pos.y };
  }
  expect(c.Divert(v.Id)).toBe(true);
  expect(c.Divert(v.Id)).toBe(false);
  expect(c.Certificate(v.Id)).toBeNull();
  expect(c.Market.Danger(v.To, 61)).toBe(true);
  expect(c.Market.Lost).toBe(1);
  expect(carrier.Destroyed).toBe(false);
  stepSectorRun(run);
  expect(c.Current).toBe(order);
  expect(c.Empire.Order(escort.id)?.Duty).toBe(eDuty.Return);
  expect(c.Empire.Commitment(61)).toBeGreaterThan(c.Republic.Commitment(61));
});

it('charges the same lot and credits for emergency replenishment, even with no private net', () => {
  const run = createCeresRun(undefined, 7);
  const c = run.ceres;
  const ship = run.duel.player;
  ship.units.avionics.comms.Tune(BandPlan.NetOf(eSide.Neutral));
  ship.helm.s.propellant = 0;
  ship.helm.s.pos = { x: 2000, y: 0 };
  const before = c.Market.Stock(eCeresPort.Khiva);
  const paid = c.Market.Balance(eSide.Blue);
  expect(c.Connected).toBe(false);
  sendSos(run);
  expect(ship.beacon.On).toBe(true);
  const answer = run.sos!.reply_s;
  run.duel.encounter.RestoreClock(Math.floor(answer) * 60);
  stepSectorRun(run);
  expect(run.sos!.launched).toBe(true);
  expect(c.Market.Stock(eCeresPort.Khiva)).toBe(before - 1);
  expect(c.Market.Balance(eSide.Blue)).toBe(paid - CERES.serviceCost);
  stepSectorRun(run);
  expect(c.Market.Stock(eCeresPort.Khiva)).toBe(before - 1);
});

it('queues a distress call without credit and launches once from a stocked friendly port after funding', () => {
  const run = createCeresRun(undefined, 7);
  const { Market } = run.ceres;
  const port = run.map.bases[eCeresPort.Merv];
  const player = run.duel.player;
  const before = Market.Stock(port.id);
  player.helm.s.pos = { x: port.pos.x + 3000, y: port.pos.y + 400 };
  player.helm.s.propellant = 0;
  Market.Pay(eSide.Blue, Market.Balance(eSide.Blue));
  sendSos(run);
  run.duel.encounter.RestoreClock(Math.floor(run.sos!.reply_s) * 60);
  stepSectorRun(run);
  expect(run.sos!.launched).toBe(false);
  expect(run.tugShipId).toBeNull();
  expect(player.beacon.On).toBe(true);
  expect(Market.Stock(port.id)).toBe(before);
  run.duel.encounter.RestoreClock(CERES.creditPeriod * 60);
  stepSectorRun(run);
  expect(run.sos!.launched).toBe(true);
  expect(run.tug!.Ship.helm.s.pos).toEqual(port.pos);
  expect(Market.Stock(port.id)).toBe(before - 1);
});
