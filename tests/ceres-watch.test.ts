import { it, expect } from 'vitest';
import { createCeresRun, openMissions, radioCall, stepSectorRun } from '../src/game/sector';
import { eRadioCall, eMissionStatus } from '../src/game/enums';
import { eDuty, eCeresPort, eDispatch, eCeresRequest } from '../src/game/ceres/enums';
import { CERES } from '../src/game/ceres/tuning';
import { eShipLoss, eSide } from '../src/sim/ship/enums';
import { eGroupTemplate } from '../src/sim/ai/enums';
import { shipLost } from '../src/sim/ship/encounter';
import { SHIPS } from '../src/sim/blueprints';

it('requires actual time on station AND a dispatch, then chooses a new job in the same sector', () => {
  const run = createCeresRun(undefined, 7);
  const sector = run.ceres;
  const gate = sector.Current.Offer.Point;
  run.duel.player.helm.s.pos = { ...gate };
  run.duel.player.helm.s.vel = { x: gate.x / 2000, y: gate.y / 2000 };
  sector.Update(1);
  const current = sector.Current;
  expect(current.Duty).toBe(eDuty.Survey);
  const posted = openMissions(run)[0];
  const ship = run.duel.player;
  ship.helm.s.pos = { ...current.Offer.Point };
  ship.helm.s.vel = { x: 0, y: 0 };
  for (let t = 2; t <= current.Watch + 1; t++) sector.Update(t);
  expect(current.Covered).toBe(true);
  expect(posted.status).toBe(eMissionStatus.Open);
  expect(radioCall(run, eRadioCall.Complete)).toBe(true);
  sector.Update(current.Watch + 2);
  expect(posted.status).toBe(eMissionStatus.Done);
  expect(openMissions(run)).toHaveLength(1);
  expect(sector.Current.Id).not.toBe(current.Id);
  expect(run.over).toBe(false);
  expect(run.score).toBe(posted.reward);
  expect(sector.Republic.Control(current.Offer.Port, current.Watch + 2)).toBe(1);
});

it('uses a lighter reserve TG and an independent Resolute within the lost group’s budget', () => {
  const run = createCeresRun(undefined, 9);
  const { ceres, command } = run;
  const opening = run.duel.encounter.ships;
  const original = command.groups.find(g => g.members.length === 1)!.leader;
  const independent = () => run.duel.encounter.ships.filter(s => s.id !== original && !s.Destroyed && s.blueprint === SHIPS.sentinel
    && command.groupOf(s.id)?.members.length === 1);
  const tg = command.groups.find(g => g.template === eGroupTemplate.TacticalGroup)!;
  const reserve = ceres.Moored(eSide.Red);
  const spare = reserve.find(g => g[0].blueprint === SHIPS.herald)!;
  const frigate = reserve.find(g => g.length === 1 && g[0].blueprint === SHIPS.sentinel)![0];
  expect(spare).toHaveLength(3);
  expect(tg.members).toHaveLength(5);
  const balance = ceres.Market.Balance(eSide.Red);
  for (const id of tg.members) shipLost(run.duel.encounter, opening.find(s => s.id === id)!, eShipLoss.Derelict, 1);
  ceres.Update(1);
  ceres.Update(CERES.review);
  expect(independent()).toHaveLength(0);
  expect(ceres.Market.Balance(eSide.Red)).toBe(balance);
  ceres.Update(CERES.replacementDelay + 1);
  expect(command.groupOf(spare[0].id)?.members).toEqual(spare.map(s => s.id));
  expect(run.duel.encounter.FindShip(frigate.id)).toBe(frigate);
  expect(run.duel.encounter.ships).toContain(frigate);
  expect(opening).not.toContain(frigate);
  expect(independent().map(s => s.id)).toEqual([frigate.id]);
  expect(independent()[0]).toBe(frigate);
  expect(ceres.Market.Balance(eSide.Red)).toBe(balance - 4 * CERES.serviceCost);
  expect(run.over).toBe(false);
});

it('does not let the service budget of the squadron silently refill an empty anchorage', () => {
  const run = createCeresRun(undefined, 7);
  const market = run.ceres.Market;
  const ship = run.duel.player;
  while (market.Stock(eCeresPort.Khiva)) market.Service(eCeresPort.Khiva, eSide.Blue);
  ship.helm.s.propellant *= 0.6;
  const before = ship.helm.s.propellant;
  for (let t = 1; t <= CERES.serviceSeconds + 1; t++) run.ceres.Update(t);
  expect(ship.helm.s.propellant).toBe(before);
});

it('keeps one mission on conflicting requests and correlates replies with that order', () => {
  const run = createCeresRun(undefined, 7);
  const first = run.ceres.Current;
  expect(run.ceres.Request(eCeresRequest.Retask)).toBe(true);
  expect(run.ceres.Request(eCeresRequest.Support)).toBe(true);
  stepSectorRun(run);
  expect(openMissions(run)).toHaveLength(1);
  expect(run.ceres.Current.Id).not.toBe(first.Id);
  expect(run.ceres.Current.Duty).not.toBe(eDuty.Return);
  const outgoing = run.ceres.Radio.History.filter(m => m.Ship === 1 && m.Kind === eDispatch.Request);
  expect(outgoing.every(m => m.Order === first.Id && run.ceres.Radio.History.some(r => r.ReplyTo === m.Id))).toBe(true);
});
