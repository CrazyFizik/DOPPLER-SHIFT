import { it, expect } from 'vitest';
import { createCeresRun, openMissions, radioCall, stepSectorRun } from '../src/game/sector';
import { eRadioCall, eMissionStatus } from '../src/game/enums';
import { eCeresRequest, eDispatch, eDuty } from '../src/game/ceres/enums';
import { eSide } from '../src/sim/ship/enums';
import { BandPlan } from '../src/sim/comms/BandPlan';

it('keeps private requests on their net and never acknowledges a failed link', () => {
  const run = createCeresRun(undefined, 19);
  const player = run.duel.player;
  const order = openMissions(run)[0];
  const before = run.ceres.Radio.History.length;
  player.transponder.Switch(true);
  player.units.avionics.comms.Tune(BandPlan.NetOf(eSide.Neutral));
  expect(run.ceres.Request(eCeresRequest.Withdraw)).toBe(false);
  expect(radioCall(run, eRadioCall.Ready)).toBe(false);
  stepSectorRun(run);
  expect(openMissions(run)).toEqual([order]);
  expect(run.ceres.Radio.History.slice(before).filter(s => s.Kind === eDispatch.Reply && s.Ship === 1)).toHaveLength(0);
});

it('ties a withdrawal decision to a particular request and replaces orders atomically', () => {
  const run = createCeresRun(undefined, 19);
  const order = openMissions(run)[0];
  const player = run.duel.player;
  player.transponder.Switch(false);
  expect(run.ceres.Request(eCeresRequest.Withdraw)).toBe(true);
  stepSectorRun(run);
  expect(openMissions(run)).toEqual([order]);
  player.helm.s.pos = { x: 42_000, y: 16_000 };
  player.helm.s.propellant = 0.17 * player.blueprint.propellant.capacity_t;
  expect(run.ceres.Request(eCeresRequest.Withdraw)).toBe(true);
  expect(openMissions(run)).toEqual([order]);
  stepSectorRun(run);
  expect(order.status).toBe(eMissionStatus.Relieved);
  expect(openMissions(run)).toHaveLength(1);
  expect(run.ceres.Current.Duty).toBe(eDuty.Return);
  expect(run.score).toBe(0);
  const log = run.ceres.Radio.History.filter(s => s.Ship === 1);
  const request = log.filter(s => s.Kind === eDispatch.Request).at(-1)!;
  expect(log.some(s => s.Kind === eDispatch.Reply && s.ReplyTo === request.Id)).toBe(true);
  expect(log.every(s => s.Side === eSide.Blue)).toBe(true);
});

it('distinguishes a current military waybill from a public identity and a return trip', () => {
  const run = createCeresRun(undefined, 7);
  const shipment = run.ceres.Market.Voyages[0];
  const carrier = run.duel.encounter.ships.find(s => s.id === shipment.Carrier)!;
  expect(carrier.transponder.On).toBe(true);
  expect(run.ceres.Certificate(shipment.Id)).toBeNull();
  expect(run.ceres.Request(eCeresRequest.Verify, shipment.Id)).toBe(true);
  stepSectorRun(run);
  expect(run.ceres.Certificate(shipment.Id)).toBe(shipment.Customer);
  expect(run.ceres.Market.Deliver(shipment.Id, shipment.To, shipment.Due)).toBe(true);
  expect(run.ceres.Certificate(shipment.Id)).toBeNull();
});

it('does not turn a private contact into an omniscient opposing position', () => {
  const a = createCeresRun(undefined, 402);
  const b = createCeresRun(undefined, 402);
  b.duel.player.helm.s.pos = { x: -75_000, y: 112_000 };
  for (let i = 0; i < 2; i++) {
    stepSectorRun(a);
    stepSectorRun(b);
  }
  expect(a.ceres.Empire.Orders).toEqual(b.ceres.Empire.Orders);
});

it('exposes only the public sailing list, hides buyers and never follows a private ship through fog', () => {
  const run = createCeresRun(undefined, 7);
  const first = run.ceres.Sailings[0];
  expect(first.Name).toContain('M');
  expect(first).not.toHaveProperty('Customer');
  expect(first).not.toHaveProperty('Pos');
  expect(first).not.toHaveProperty('Escrow');
  expect(run.ceres.Republic.Fixes(0)).toHaveLength(0);
  const ship = run.duel.encounter.ships.find(s => s.id === first.Carrier)!;
  ship.transponder.Switch(false);
  expect(run.ceres.Request(eCeresRequest.Verify, first.Id)).toBe(true);
  stepSectorRun(run);
  expect(run.ceres.Certificate(first.Id)).toBeNull();
  run.duel.player.units.avionics.comms.Tune(BandPlan.NetOf(eSide.Neutral));
  expect(run.ceres.Sailings).toHaveLength(0);
});

it.each([eSide.Blue, eSide.Neutral])('a fine for hitting %s cannot identify an unseen hull', side => {
  const run = createCeresRun(undefined, 29);
  const { encounter, player } = run.duel;
  const other = encounter.ships.find(s => s !== player && s.identity.side === side)!;
  const before = run.ceres.Market.Balance(player.identity.side);
  expect(encounter.onDamage!(player, other, false, 0)).toBe(false);
  const paid = before - run.ceres.Market.Balance(player.identity.side);
  expect(paid).toBeGreaterThan(0);
  expect(run.collateralHits).toBe(1);
  expect(run.bulletins.at(-1)?.text).toBe('LOG  INCIDENT / FINE ' + paid + ' CR');
});
