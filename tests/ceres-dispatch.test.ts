import { expect, it } from 'vitest';
import { createCeresRun, netReport, radioCall } from '../src/game/sector';
import { eRadioCall } from '../src/game/enums';
import { eCeresRequest, eDispatch, eDuty } from '../src/game/ceres/enums';
import { CERES } from '../src/game/ceres/tuning';
import { ShipRating } from '../src/sim/ai/ShipRating';
import { SHIPS } from '../src/sim/blueprints';
import { eSide } from '../src/sim/ship/enums';

it('addresses an assignment and a reply to the same net, group and ship without exposing a cargo', () => {
  const run = createCeresRun(undefined, 7);
  const c = run.ceres;
  const player = run.duel.player;
  const group = run.playerGroup.id;
  const order = c.Current.Id;
  expect(c.Radio.History.find(d => d.Ship === player.id)).toMatchObject({
    Side: eSide.Blue, Ship: player.id, Group: group, Order: order, Kind: eDispatch.Order,
  });
  expect(radioCall(run, eRadioCall.Ready)).toBe(true);
  c.Update(1);
  const sent = c.Radio.History.find(d => d.Kind === eDispatch.Report && d.Ship === player.id)!;
  const reply = c.Radio.History.find(d => d.ReplyTo === sent.Id);
  expect(reply).toMatchObject({ Group: group, Order: order, Side: eSide.Blue, Ship: player.id });
  expect(c.Radio.History.some(d => d.Kind === eDispatch.Order && d.Side === eSide.Neutral && d.Group === d.Ship)).toBe(true);
  c.Radio.Notice(2, 'PORT OPEN');
  expect(c.Radio.History.at(-1)).toMatchObject({ Group: null, Ship: 0, Order: 0 });
});

it('requires evidence for readiness reports and keeps false distress off the strategic picture', () => {
  const run = createCeresRun(undefined, 7);
  for (const call of [eRadioCall.Winchester, eRadioCall.Damage, eRadioCall.Lost, eRadioCall.Contact]) {
    expect(netReport(run, call)).toBeNull();
  }
  expect(netReport(run, eRadioCall.Ready)?.kind).toBe('ready');
});

it('uses a reported class as the public strength estimate, without consulting private equipment health', () => {
  const run = createCeresRun(undefined, 7);
  const c = run.ceres;
  const ship = run.duel.player;
  const point = { x: 10000, y: 5000 };
  expect(c.Report({ from: ship.id, time: 2, pos: point, kind: 'contact', track: 17,
    uncertainty: 10, shipClass: SHIPS.sentinel.name })).toBe(true);
  c.Update(3);
  expect(c.Republic.Fixes(3)[0].Strength).toBe(ShipRating.Design(SHIPS.sentinel));
  expect(c.Empire.Fixes(3)).toHaveLength(0);
  expect(c.Republic.Fixes(CERES.threatLife + 3)).toHaveLength(0);
});

it('asks about the traffic on a posting and leaves unrelated waybills sealed', () => {
  const run = createCeresRun(undefined, 7);
  const c = run.ceres;
  const bill = c.Market.Voyages.find(v => v.Customer === eSide.Red)!;
  const scout = c.Republic.Orders.find(o => o.Group !== run.playerGroup.id && o.Duty === eDuty.Survey)!;
  expect(scout).toBeDefined();
  const group = run.republic.groups.find(g => g.id === scout.Group)!;
  const ship = run.duel.encounter.ships.find(s => s.id === group.leader)!;
  c.Update(CERES.review);
  expect(c.Certificate(bill.Id)).toBeNull();
  ship.helm.s.pos = { ...bill.Crossing };
  c.Update(CERES.review * 2);
  expect(c.Certificate(bill.Id)).toBe(eSide.Red);
  expect(c.Radio.History.some(d => d.Ship === ship.id && d.Kind === eDispatch.Request
    && (d.Body as {Request: string}).Request === eCeresRequest.Verify)).toBe(true);
});
