import './fixtures/coldShips';
import { eStandardIdentity } from '../src/sim/sensors/enums';
import { expect, it } from 'vitest';
import { SHIPS } from '../src/sim/blueprints';
import { createCeresRun, openMissions, stepSectorRun } from '../src/game/sector';
import { CERES } from '../src/game/ceres/tuning';
import { eCeresPort, eCeresRequest, eDispatch, eDuty } from '../src/game/ceres/enums';
import { eSide } from '../src/sim/ship/enums';
import { eGroupTemplate } from '../src/sim/ai/enums';
import { AiCaptain } from '../src/sim/ai/hunter';
import { BandPlan } from '../src/sim/comms/BandPlan';
import { bridgeFixture } from './fixtures/sensors';
import { contact, KESTREL_IFF } from './fixtures/hunter';

function opening(seed = 7) {
  const r = createCeresRun(undefined, seed);
  const c = r.ceres;
  const group = r.command.groups[0];
  expect(group.template).toBe(eGroupTemplate.EscortGroup);
  expect(group.members).toHaveLength(3);
  const patrol = group.members.map(id => r.duel.encounter.ships.find(s => s.id === id)!);
  const task = c.Empire.Order(group.id)!;
  return { r, c, group, patrol, task };
}

it('gives the forward EG a private ambush order and never announces a quiet watch', () => {
  const { r, c, patrol, task } = opening(2);
  expect(task.Duty).toBe(eDuty.Ambush);
  expect(task.Offer.Port).toBe(eCeresPort.Khiva);
  expect(task.Watch).toBe(CERES.forwardWatch);
  const first = c.Current;
  for (let t = 1; t <= 5400; t++) task.Attend(t, true);
  c.Update(5401);
  expect(c.Current).toBe(first);
  expect(c.AlliedFix).toBeNull();
  expect(c.Republic.Fixes(5401)).toHaveLength(0);
  expect(c.Market.Danger(eCeresPort.Khiva, 5401)).toBe(false);
  expect(c.Radio.History.filter(d => d.Kind === eDispatch.Notice && String(d.Body).includes('INSPECTION'))).toHaveLength(0);
  expect(openMissions(r)).toHaveLength(1);
  expect([SHIPS.pike, SHIPS.ravenIIB]).toContain(patrol[0].blueprint);
  expect(patrol.slice(1).map(s => s.blueprint)).toEqual([SHIPS.swift, SHIPS.swift]);
  for (const ship of patrol) {
    expect(ship.transponder.On).toBe(false);
    expect(c.Radio.History.some(d => d.Ship === ship.id && d.Kind === eDispatch.Order && d.Order === task.Id)).toBe(true);
  }
});

it('commits the leader and both wings on their first local decision against an observed Martian, including an ally of F11', () => {
  const { r, patrol, task } = opening();
  const escort = r.duel.encounter.ships.find(s => s.identity.side === eSide.Blue && s !== r.duel.player)!;
  expect(escort.identity.pennant).toBe('F13');
  for (const [i, ship] of patrol.entries()) {
    const obs = i === 0 ? r.duel.player : escort;
    const point = { x: task.Offer.Point.x + 5_000, y: task.Offer.Point.y };
    bridgeFixture(ship).tracks = [contact(7, { key: obs.id, pos: point, iff: { ...KESTREL_IFF, pennant: obs.identity.pennant } })];
    const captain = ship.controller as AiCaptain;
    captain.orders(ship, 1);
    expect(captain.engaged, ship.identity.pennant).toBe(true);
    expect(captain.takeReports().some(r => r.kind === 'contact')).toBe(true);
  }
});

it.each([eStandardIdentity.Unknown, eStandardIdentity.Friend, eStandardIdentity.AssumedFriend, eStandardIdentity.Neutral])(
  'preserves the normal affiliation rules for %s despite the ambush order', identity => {
    const { r, patrol, task } = opening();
    r.duel.player.helm.s.pos = { ...task.Offer.Point };
    for (const ship of patrol) {
      bridgeFixture(ship).tracks = [contact(9, { key: r.duel.player.id, pos: task.Offer.Point, identity })];
      const captain = ship.controller as AiCaptain;
      captain.orders(ship, 1);
      expect(captain.engaged).toBe(false);
      expect(captain.takeReports().some(r => r.kind === 'contact')).toBe(false);
    }
  },
);

it('a probable enemy divides ambush crews while an identified enemy overrides the same doubt', () => {
  const decisions = (identity: eStandardIdentity) => {
    const { patrol, task } = opening();
    return patrol.map(ship => {
      bridgeFixture(ship).tracks = [contact(9, { pos: task.Offer.Point, identity })];
      const captain = ship.controller as AiCaptain;
      captain.orders(ship, 1);
      expect(captain.takeReports().some(r => r.kind === 'contact')).toBe(captain.engaged);
      return captain.engaged;
    });
  };
  const possible = decisions(eStandardIdentity.Suspect);
  expect(possible).toContain(false);
  expect(possible).toContain(true);
  expect(decisions(eStandardIdentity.Suspect)).toEqual(possible);
  expect(decisions(eStandardIdentity.Hostile)).toEqual([true, true, true]);
});

it('responds locally while disconnected and drops the ambush when a different assignment arrives', () => {
  const { r, c, group, patrol, task } = opening();
  const ship = patrol[1];
  ship.units.avionics.comms.Tune(BandPlan.NetOf(eSide.Neutral));
  expect(c.Radio.Connected(ship)).toBe(false);
  bridgeFixture(ship).tracks = [contact(17, { key: 5, pos: { ...task.Offer.Point }, iff: KESTREL_IFF })];
  const captain = ship.controller as AiCaptain;
  captain.orders(ship, 1);
  expect(captain.engaged).toBe(true);
  expect(c.Empire.Fixes(1)).toHaveLength(0);
  ship.units.avionics.comms.Tune(BandPlan.NetOf(eSide.Red));
  r.command.sail(group, [{ ...task.Offer.Point }], 1);
  expect(group.task.kind === 'patrol' && group.task.post?.ambush).toBeFalsy();
});

it('shows an allied report, dispatches support and retains chart evidence after the bridge alert expires', () => {
  const { r, c, task } = opening(2);
  const gate = c.Current.Offer.Point;
  const ship = r.duel.player;
  ship.helm.s.pos = { ...gate };
  ship.helm.s.vel = { x: gate.x / 2000, y: gate.y / 2000 };
  c.Update(1);
  const survey = c.Current;
  const scout = r.republic.groups.find(g => c.Republic.Order(g.id)?.Offer.Standing)!;
  const point = { ...task.Offer.Point };
  // F11 can cover a small contact on this road alone. Report the whole patrol.
  c.Republic.Sighting(153, scout.leader, 19, point, 180, 100);
  c.Update(100);
  const report = c.AlliedFix!;
  expect(report.Cause).toBe(153);
  expect(c.Request(eCeresRequest.Support)).toBe(true);
  c.Update(101);
  const cover = c.AlliedOrders.find(o => o.Offer.Cause === report.Cause)!;
  expect(cover.Duty).toBe(eDuty.Search);
  expect(cover.Group).not.toBe(scout.id);
  expect(c.Republic.Order(scout.id)?.Duty).toBe(eDuty.Patrol);
  expect(cover.Offer.Point).toEqual(point);
  expect(c.Current).toBe(survey);
  expect(survey.CanComplete).toBe(false);
  ship.units.avionics.comms.Tune(BandPlan.NetOf(eSide.Neutral));
  expect(c.AlliedFix).toBeNull();
  ship.units.avionics.comms.Tune(BandPlan.NetOf(eSide.Blue));
  c.Update(report.Time + 7201);
  expect(c.AlliedFix).toBeNull();
  expect(c.Republic.Fixes(report.Time + 7201)).toContainEqual(report);
});

it.each([
  [eStandardIdentity.Unknown, undefined, false, false],
  [eStandardIdentity.Suspect, eSide.Blue, false, true],
  [eStandardIdentity.Unknown, undefined, true, true],
  [eStandardIdentity.AssumedFriend, eSide.Red, true, true],
  [eStandardIdentity.Friend, eSide.Red, true, false],
  [eStandardIdentity.Neutral, eSide.Neutral, false, false],
  [eStandardIdentity.Neutral, eSide.Neutral, true, true],
] as const)('a seeded wing weighs %s (%s) and an attributed attack (%s) independently', (identity, idSide, attack, alert) => {
  const { patrol } = opening();
  const wing = patrol[1];
  const captain = wing.controller as AiCaptain;
  bridgeFixture(wing).tracks = [contact(5, { key: -1, pos: null, identity, idSide })];
  if (attack) wing.rwr.launchReferences = [5];
  captain.orders(wing, 1);
  expect(captain.alerted).toBe(alert);
  expect(captain.engaged).toBe(false);
});

it('lets a wing alert the escort group before a position is known without publishing a made-up fix', () => {
  const { r, c, group, patrol, task } = opening(7);
  const road = task.Offer.Road!;
  expect(road).toBeDefined();
  expect(task.Covers(road)).toBe(true);
  expect(road).not.toEqual(task.Offer.Point);
  if (group.task.kind !== 'patrol') throw Error('Missing formation post');
  expect(group.task.post?.radius_km).toBe(task.Offer.Radius);
  const [leader, wing] = patrol;
  const wingCaptain = wing.controller as AiCaptain;
  const leadCaptain = leader.controller as AiCaptain;
  bridgeFixture(wing).tracks = [contact(5, { key: -1, pos: null, identity: eStandardIdentity.Hostile, idSide: eSide.Blue, sideSure: true })];
  wingCaptain.orders(wing, 1);
  expect(wingCaptain.alerted).toBe(true);
  expect(wingCaptain.engaged).toBe(false);
  expect(wingCaptain.takeReports().some(r => r.kind === 'contact')).toBe(false);
  bridgeFixture(leader).tracks = [];
  const course = leadCaptain.orders(leader, 1).find(o => o.kind === 'goTo');
  expect(course?.point).toEqual(road);
  expect(course?.point).not.toEqual(r.duel.player.helm.s.pos);
  expect(leadCaptain.engaged).toBe(false);
  c.Update(1);
  expect(c.Empire.Fixes(1)).toEqual([]);
  expect(c.Republic.Fixes(1)).toEqual([]);
  bridgeFixture(wing).tracks = [];
  for (let i = 0; i < 6; i++) wingCaptain.orders(wing, 1);
  expect(wingCaptain.alerted).toBe(false);
});

it('keeps an isolated wing’s alert local until it rejoins its formation net', () => {
  const { patrol, task } = opening(7);
  const [leader, , wing] = patrol;
  const course = () => leader.controller.orders(leader, 1).find(o => o.kind === 'goTo')?.point;
  wing.units.avionics.comms.Tune(BandPlan.NetOf(eSide.Neutral));
  bridgeFixture(wing).tracks = [contact(5, { key: -1, pos: null, identity: eStandardIdentity.Hostile, idSide: eSide.Blue, sideSure: true })];
  wing.controller.orders(wing, 1);
  expect((wing.controller as AiCaptain).alerted).toBe(true);
  expect(course()).toEqual(task.Offer.Point);
  wing.units.avionics.comms.Tune(BandPlan.NetOf(eSide.Red));
  const orders = Array.from({ length: 6 }, course);
  expect(orders).toContainEqual(task.Offer.Road);
});

it('gives both patrol ship projects a turn leading the same two Swift berths', () => {
  const leaders = new Set([2, 9].map(seed => opening(seed).patrol[0].blueprint.id));
  expect(leaders).toEqual(new Set(['pike', 'ravenIIB']));
});

it('holds a finished ambush through an ongoing engagement, then reports and accepts relief', () => {
  const { c, group, patrol, task } = opening(2);
  const ship = patrol[1];
  bridgeFixture(ship).tracks = [contact(8, { key: 123, pos: { ...task.Offer.Point }, iff: KESTREL_IFF })];
  const captain = ship.controller as AiCaptain;
  captain.orders(ship, 1);
  expect(captain.engaged).toBe(true);
  captain.takeReports();
  for (let t = 1; t <= task.Watch; t++) task.Attend(t, true);
  c.Update(task.Watch + 1);
  expect(task.CanComplete).toBe(true);
  expect(c.Empire.Order(group.id)).toBe(task);
  bridgeFixture(ship).tracks = [];
  for (let t = 0; t < 6; t++) captain.orders(ship, 1);
  expect(captain.engaged).toBe(false);
  c.Update(task.Watch + 2);
  expect(c.Empire.Order(group.id)).not.toBe(task);
});

it('holds the road quietly while F11 is at rest at New Khiva', () => {
  for (const seed of [2, 7, 27, 47, 63]) {
    const { r, c, patrol, group, task } = opening(seed);
    expect(group.task.kind === 'patrol' && group.task.post?.concealed).toBe(true);
    for (let t = 1; t <= 6; t++) {
      stepSectorRun(r);
      for (const member of patrol) {
        expect(member.sensors.radar.on).toBe(false);
        expect(r.duel.player.sensors.contacts.RecordByKey(member.id)?.number ?? 0).toBe(0);
      }
      const report = c.AlliedFix;
      if (report) {
        const site = task.Offer.Point;
        expect(Math.hypot(report.Point.x - site.x, report.Point.y - site.y)).toBeGreaterThan(CERES.area);
      }
    }
  }
});
