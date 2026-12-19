import { expect, it } from 'vitest';
import { createCeresRun, openMissions, radioCall, stepSectorRun } from '../src/game/sector';
import { eMissionStatus, eRadioCall } from '../src/game/enums';
import { eCeresPort, eCeresRequest, eDispatch, eDuty } from '../src/game/ceres/enums';
import { CERES } from '../src/game/ceres/tuning';
import { Astrogation } from '../src/game/ceres/Astrogation';
import { BandPlan } from '../src/sim/comms/BandPlan';
import { applyOrder } from '../src/sim/ship/spaceShip';
import { stepFlightState } from '../src/sim/ship/flightState';
import { eSide } from '../src/sim/ship/enums';

it('starts with one departure on the local plot and needs actual outward motion', () => {
  const run = createCeresRun(undefined, 2);
  const c = run.ceres;
  const first = c.Current;
  const start = openMissions(run)[0];
  const s = run.duel.player.helm.s;
  const gate = start.point!;
  const range = Math.hypot(gate.x, gate.y);
  expect(first.Duty).toBe(eDuty.Depart);
  expect(range).toBeLessThan(8_000);
  expect(range).toBeGreaterThan(first.Offer.Radius + CERES.stationRadius);
  expect(c.Imperial.Order(run.playerGroup.id)).toBe(first);
  expect(start.reward).toBe(0);
  for (let t = 1; t < 20; t++) c.Update(t);
  s.pos = { ...gate };
  s.vel = { x: -gate.x / range, y: -gate.y / range };
  radioCall(run, eRadioCall.Complete);
  c.Update(20);
  expect(c.Current).toBe(first);
  s.vel = { x: gate.x / range, y: gate.y / range };
  c.Update(21);
  expect(start.status).toBe(eMissionStatus.Done);
  expect(c.Current.Duty).toBe(eDuty.Survey);
  expect(c.Completed).toBe(1);
  expect(c.Imperial.Control(eCeresPort.Khiva, 21)).toBe(0);
  expect(run.score).toBe(0);
  expect(openMissions(run)).toHaveLength(1);
  expect(c.Radio.History.filter(d => d.Kind === eDispatch.Result && d.Ship === run.duel.player.id)).toHaveLength(1);
});

it('retains a departure witnessed in a blackout and never changes the pilot course on its own', () => {
  const run = createCeresRun(undefined, 19);
  const c = run.ceres;
  const ship = run.duel.player;
  const first = c.Current;
  const link = ship.units.avionics.comms;
  link.Tune(BandPlan.NetOf(eSide.Neutral));
  const p = first.Offer.Point;
  ship.helm.s.pos = { ...p };
  ship.helm.s.vel = { x: p.x / 1000, y: p.y / 1000 };
  c.Update(1);
  expect(c.Current).toBe(first);
  ship.helm.s.pos = { x: p.x * 2, y: p.y * 2 };
  link.Tune(BandPlan.NetOf(eSide.Blue));
  c.Update(2);
  expect(c.Current.Id).not.toBe(first.Id);
  expect(run.duel.playerHelm.orders()).toHaveLength(0);
  expect(c.Current.Duty).toBe(eDuty.Survey);
});

it('drafts the current order alone while keeping the manually plotted ASTRO route', () => {
  const run = createCeresRun(undefined, 2);
  const nav = new Astrogation(run);
  nav.SelectPoint({ x: 271_000, y: 7_000 });
  nav.Plot(false);
  nav.TransferOrder();
  expect(nav.Pending!.Point).toEqual(run.ceres.Current.Offer.Point);
  expect(nav.Plotted!.Point.x).toBe(271_000);
  expect(run.duel.player.helm.orderKind).toBe('coast');
  expect(nav.Confirm()).toBe(true);
  stepSectorRun(run);
  expect(nav.Plotted!.Point.x).toBe(271_000);
  expect(run.duel.player.helm.route?.points[0]).toEqual(run.ceres.Current.Offer.Point);
  expect(run.ceres.Request(eCeresRequest.Retask)).toBe(true);
  stepSectorRun(run);
  expect(openMissions(run)).toHaveLength(1);
});

it('flies the confirmed gate in under a minute at sixtyfold time with the installed pilot', () => {
  const run = createCeresRun(undefined, 2);
  const ship = run.duel.player;
  const nav = new Astrogation(run);
  const gate = run.ceres.Current;
  expect(gate.Watch).toBe(0);
  nav.TransferOrder();
  expect(nav.Confirm()).toBe(true);
  let t = 0;
  while (!gate.CanComplete && t < 3600) {
    for (const command of ship.controller.orders(ship, 1)) applyOrder(ship, command, t);
    stepFlightState(ship.helm, 1);
    gate.Depart(ship.helm.s.pos, ship.helm.s.vel);
    t++;
  }
  expect(gate.CanComplete).toBe(true);
  expect(t).toBeGreaterThan(15 * 60);
  expect(t).toBeLessThan(60 * 60);
});

it('accepts a fresh observation on the assigned road but never an unrelated harbour sighting', () => {
  const run = createCeresRun(undefined, 2);
  const c = run.ceres;
  const ship = run.duel.player;
  const gate = c.Current.Offer.Point;
  ship.helm.s.pos = { ...gate };
  ship.helm.s.vel = { x: gate.x / 2000, y: gate.y / 2000 };
  c.Update(1);
  const road = c.Current;
  const point = c.Royal.Order(run.command.groups[0].id)!.Offer.Point;
  const submit = (t: number) => {
    expect(c.Report({ from: ship.id, time: t, pos: point, kind: 'contact', track: 17, uncertainty: 100 })).toBe(true);
    c.Update(t);
  };
  submit(2);
  expect(road.CanComplete).toBe(false);
  ship.helm.s.pos = { ...road.Offer.From! };
  submit(3);
  expect(road.CanComplete).toBe(true);
  expect(road.Covered).toBe(false);
  expect(c.Current).toBe(road);
  expect(radioCall(run, eRadioCall.Complete)).toBe(true);
  c.Update(4);
  expect(c.Current).not.toBe(road);
  expect(c.Current.Offer.Point).not.toEqual(point);
  const short = road.RangeAtIssue <= CERES.localRange[1];
  expect(road.Watch).toBe(short ? CERES.approachWatch : CERES.watch);
  expect(run.score).toBe(short ? CERES.approachScore : CERES.scorePerWatch);
});
