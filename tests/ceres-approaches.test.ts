import { expect, it } from 'vitest';
import { createCeresRun, openMissions, radioCall } from '../src/game/sector';
import { eRadioCall } from '../src/game/enums';
import { eCeresPort, eCeresRequest, eDuty } from '../src/game/ceres/enums';
import { CERES } from '../src/game/ceres/tuning';
import { Passage } from '../src/game/ceres/Passage';
import { SHIPS } from '../src/sim/blueprints';
import type { Vec2 } from '../src/sim/vec';

const range = (p: Vec2, q: Vec2) => Math.hypot(p.x - q.x, p.y - q.y);

it('covers a real supply road after departure, with both local and deep surveys across seeds', () => {
  let near = 0;
  let long = 0;
  const depots = new Set<string>();
  for (let seed = 1; seed <= 96; seed++) {
    const run = createCeresRun(undefined, seed);
    const player = run.duel.player;
    const c = run.ceres;
    const gate = c.Current.Offer.Point;
    player.helm.s.pos = { ...gate };
    player.helm.s.vel = { x: gate.x / 2000, y: gate.y / 2000 };
    c.Update(1);
    const task = c.Current;
    const distance = range(player.helm.s.pos, task.Offer.Point);
    expect(openMissions(run)).toHaveLength(1);
    expect(task.Duty).toBe(eDuty.Survey);
    expect(task.RangeAtIssue).toBeCloseTo(distance);
    expect(distance).toBeGreaterThanOrEqual(CERES.localRange[0]);
    depots.add(task.Offer.Label);
    expect(task.Covers(gate)).toBe(false);
    const picket = c.Empire.Order(run.command.groups[0].id)!;
    expect(task.Covers(picket.Offer.Point)).toBe(true);
    expect(task.CanComplete).toBe(false);
    if (distance <= CERES.localRange[1]) {
      near++;
      expect(task.Watch).toBe(45 * 60);
      expect(task.Offer.Radius).toBeLessThanOrEqual(12_000);
      expect(task.Detail).toContain('45');
    } else {
      long++;
      expect(task.Watch).toBe(2 * 3600);
    }
  }
  expect(near).toBeGreaterThanOrEqual(20);
  expect(long).toBeGreaterThanOrEqual(20);
  expect(depots.size).toBe(3);
});

it('checks an inbound service road during the wait for a distant crossing and credits only the shorter watch', () => {
  const run = createCeresRun(undefined, 45);
  const c = run.ceres;
  c.Request(eCeresRequest.Retask);
  c.Update(1);
  const task = c.Current;
  const bill = c.Market.Voyages.find(v => v.To === eCeresPort.Khiva)!;
  const player = run.duel.player;
  const home = run.map.bases[bill.To].pos;
  const mark = task.Offer.Point;
  expect(task.Duty).toBe(eDuty.Survey);
  expect(task.Offer.Reason).toContain(String(bill.Id));
  expect(task.Watch).toBe(2700);
  expect(range(mark, home) + range(mark, bill.Origin)).toBeCloseTo(range(home, bill.Origin), 2);
  const flight = (a: Vec2, b: Vec2) => Passage.Seconds(range(a, b), SHIPS.burevestnik, Infinity);
  const arrive = flight(home, mark);
  expect(arrive + task.Watch + flight(mark, bill.Crossing)).toBeLessThan(bill.Crosses);
  c.Update(arrive);
  player.helm.s.pos = { ...mark };
  for (let t = 1; t < 2700; t++) c.Update(arrive + t);
  expect(task.CanComplete).toBe(false);
  c.Update(arrive + 2700);
  expect(task.CanComplete).toBe(true);
  expect(c.Current).toBe(task);
  expect(radioCall(run, eRadioCall.Complete)).toBe(true);
  c.Update(arrive + 2701);
  expect(c.Current).not.toBe(task);
  expect(c.Current.Watch).toBe(CERES.watch);
  expect(openMissions(run)).toHaveLength(1);
  expect(run.score).toBeGreaterThan(0);
  expect(run.score).toBeLessThan(CERES.scorePerWatch);
});

it('can cover a short approach after departure when a fresh shipment is too early for a mid-lane escort', () => {
  const run = createCeresRun(undefined, 1);
  const c = run.ceres;
  const hq = c.Republic;
  const ship = run.duel.player;
  const brief = { Id: run.playerGroup.id, Pos: { x: 0, y: 0 }, Project: ship.blueprint,
    Rating: 100, Speed: Passage.Speed(ship.blueprint), Direct: true, Fuel: 1, Detached: true, Recovering: false };
  for (const o of hq.Orders) hq.Close(o.Group, 1, false);
  const post = hq.Choose(brief, 1800);
  const leg = range(post.Point, brief.Pos);
  expect(leg).toBeGreaterThanOrEqual(CERES.localRange[0]);
  expect(leg).toBeLessThanOrEqual(CERES.localRange[1]);
  hq.Sighting(301, 99, 4, { x: 115_000, y: 0 }, 51, 1800);
  expect(hq.Choose(brief, 1800).Duty).toBe(eDuty.Search);
});

it('keeps the late escort open until the named carrier reaches the arrival gate', () => {
  // Homebound carrier past mid-passage with time to meet at the arrival gate. Few seeds open with a
  // carrier that far along and still far enough from its gate.
  const run = createCeresRun(undefined, 47);
  const c = run.ceres;
  c.Request(eCeresRequest.Retask);
  c.Update(1);
  const task = c.Current;
  expect(task.Duty).toBe(eDuty.Escort);
  const trip = c.Market.Voyages.find(v => v.Id === task.Offer.Voyage)!;
  expect(trip.Crosses + CERES.crossingGrace).toBeLessThan(0);
  expect(task.Offer.MeetAt).toBeGreaterThan(task.Watch);
  const start = task.Offer.MeetAt! - task.Watch;
  const ship = run.duel.player;
  ship.helm.s.pos = { ...task.Offer.Point };
  const carrier = c.Traffic.Carrier(trip)!;
  carrier.helm.s.pos = { ...trip.Crossing };
  c.Update(start);
  expect(c.Current).toBe(task);
  for (let t = start + 1; t < task.Offer.MeetAt!; t++) task.Attend(t, true);
  expect(task.Covered).toBe(true);
  expect(task.CanComplete).toBe(false);
  carrier.helm.s.pos = { ...ship.helm.s.pos };
  c.Update(task.Offer.MeetAt!);
  expect(task.CanComplete).toBe(true);
  expect(radioCall(run, eRadioCall.Complete)).toBe(true);
  c.Update(task.Offer.MeetAt! + 1);
  expect(run.score).toBe(CERES.approachScore);
  expect(c.Current).not.toBe(task);
  expect(c.Market.Voyages).toContain(trip);
});

it('reserves the crossing for a timely arrival and offers a local check or another road during long gaps', () => {
  for (const seed of [3, 4, 19]) {
    const run = createCeresRun(undefined, seed);
    const c = run.ceres;
    c.Request(eCeresRequest.Retask);
    c.Update(1);
    // A crossing that can be met in time may now outrank a check of the road.
    expect([eDuty.Survey, eDuty.Escort]).toContain(c.Current.Duty);
    expect(c.Current.RangeAtIssue).toBeGreaterThanOrEqual(CERES.localRange[0]);
  }
});

it('lets the desk replace a deep survey with a nearby post and enforces the same change interval', () => {
  const run = createCeresRun(undefined, 9);
  const c = run.ceres;
  const s = run.duel.player.helm.s;
  const gate = c.Current.Offer.Point;
  s.pos = { ...gate };
  s.vel = { x: gate.x / 2000, y: gate.y / 2000 };
  c.Update(1800);
  const road = c.Current;
  expect(road.RangeAtIssue).toBeGreaterThan(CERES.localRange[1]);
  expect(c.Request(eCeresRequest.Nearby)).toBe(true);
  c.Update(1801);
  const local = c.Current;
  expect(local).not.toBe(road);
  expect(local.RangeAtIssue).toBeGreaterThanOrEqual(CERES.localRange[0]);
  expect(local.RangeAtIssue).toBeLessThanOrEqual(CERES.localRange[1]);
  expect(local.Title).not.toContain('%');
  expect(local.Watch).toBe(CERES.approachWatch);
  expect(c.Request(eCeresRequest.Retask)).toBe(true);
  c.Update(1802);
  expect(c.Current).toBe(local);
  expect(openMissions(run)).toHaveLength(1);
  expect(run.score).toBe(0);
});

it('keeps the original task when no nearby post and return fit the remaining stores', () => {
  const run = createCeresRun(undefined, 2);
  const c = run.ceres;
  const current = c.Current;
  run.duel.player.helm.s.propellant *= 0.2;
  expect(c.Request(eCeresRequest.Nearby)).toBe(true);
  c.Update(1);
  expect(c.Current).toBe(current);
  expect(c.Radio.History.some(d => d.Body === 'NO NEARBY DUTY / CURRENT ORDER STANDS')).toBe(true);
  expect(openMissions(run)).toHaveLength(1);
});

it('includes both ends of the local band and gives a longer watch just beyond it', () => {
  const [inner, outer] = CERES.localRange;
  for (const km of [inner, outer, outer + 1]) {
    const run = createCeresRun(undefined, 2);
    const hq = run.ceres.Republic;
    for (const o of hq.Orders) hq.Close(o.Group, 1, false);
    const job = { Id: run.playerGroup.id, Pos: { x: 0, y: 0 }, Project: SHIPS.burevestnik, Direct: true,
      Fuel: 1, Rating: 100, Speed: Passage.Speed(SHIPS.burevestnik), Detached: true, Recovering: false };
    hq.Sighting(701, 99, 1, { x: km, y: 0 }, 50, 60);
    const task = hq.Choose(job, 60);
    expect(task.Duty).toBe(eDuty.Search);
    expect(task.Cause).toBe(701);
    expect(task.Watch).toBe(km <= outer ? CERES.approachWatch : CERES.watch);
    expect(task.Radius).toBe(km <= outer ? CERES.approachRadius : CERES.area);
    const local = hq.Choose(job, 60, null, [], true);
    expect(local.Cause === 701).toBe(km <= outer);
  }
});
