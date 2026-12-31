import { eStandardIdentity } from '../src/sim/sensors/enums';
import { expect, it } from 'vitest';
import { fullWatch } from './fixtures/ceres';
import { eCeresPort, eDispatch, eDuty } from '../src/game/ceres/enums';
import { CERES } from '../src/game/ceres/tuning';
import { eGroupRole, eGroupTemplate } from '../src/sim/ai/enums';
import { AiCaptain } from '../src/sim/ai/hunter';
import { SHIPS } from '../src/sim/blueprints';
import { BandPlan } from '../src/sim/comms/BandPlan';
import { shipLost } from '../src/sim/ship/encounter';
import { eShipLoss, eSide } from '../src/sim/ship/enums';
import { createSpaceShip } from '../src/sim/ship/spaceShip';
import { add, sub } from '../src/sim/vec';
import { contact, KESTREL_IFF } from './fixtures/hunter';
import { bridgeFixture } from './fixtures/sensors';

function watch(charter = false) {
  const run = fullWatch(7, charter);
  const garrison = run.command.groups.find(g => g.template === eGroupTemplate.Garrison)!;
  const ships = garrison.members.map(id => run.duel.encounter.ships.find(s => s.id === id)!);
  const home = run.map.bases[eCeresPort.Crown].pos;
  const staff = run.ceres.Empire;

  // Isolate nearest-group selection with synthetic groups at known ranges.
  const response = (template: eGroupTemplate, distance: number) => {
    const hulls = [0, 1].map(i => {
      const id = run.nextShipId++;
      const ship = createSpaceShip(id, { side: eSide.Red, hullNumber: id + 100, blueprint: SHIPS.sentinel },
        new AiCaptain([], 0, id));
      ship.helm.s.pos = add(home, { x: distance, y: i * CERES.wingOffset });
      run.duel.encounter.Join(ship);
      return ship;
    });
    const group = run.command.form(hulls, eGroupRole.Patrol, { kind: 'patrol', route: [] }, [], undefined, template);
    return { leader: hulls[0], order: () => staff.Order(group.id)! };
  };
  return { run, garrison, ships, home, staff, response };
}

it('keeps both station watches in place across routine reviews and nearby reports', () => {
  const { run } = watch();
  for (const [net, staff] of [[run.command, run.ceres.Empire], [run.republic, run.ceres.Republic]] as const) {
    const group = net.groups.find(g => g.template === eGroupTemplate.Garrison)!;
    const task = staff.Order(group.id)!;
    expect(task.Duty).toBe(eDuty.Guard);
    expect(task.Offer.Port).toBe(staff.Home);
    expect(task.Offer.Standing).toBe(true);
    for (let time = 1; time <= CERES.watch; time++) task.Attend(time, true);
    expect(task.CanComplete).toBe(false);
    for (const id of group.members) {
      const ship = run.duel.encounter.ships.find(s => s.id === id)!;
      const point = add(ship.helm.s.pos, { x: 12_000, y: 0 });
      bridgeFixture(ship).tracks = [contact(4, { pos: point, identity: eStandardIdentity.Hostile,
        idSide: ship.identity.side === eSide.Blue ? eSide.Red : eSide.Blue, sideSure: true })];
      const captain = ship.controller as AiCaptain;
      captain.hearSos({ kind: 'sos', pos: point, from: 85, time: 1 });
      for (let t = 0; t < 20; t++) {
        expect(captain.orders(ship, 1).some(o => o.kind === 'goTo' || o.kind === 'station')).toBe(false);
      }
    }
    run.ceres.Update(CERES.minimumTenure + staff.Home + 1);
    expect(staff.Order(group.id)).toBe(task);
  }
});

it('keeps the survivor on guard and replaces a lost watch with another station watch', () => {
  const { run, garrison, ships, staff } = watch();
  const task = staff.Order(garrison.id);
  shipLost(run.duel.encounter, ships[0], eShipLoss.Derelict, 0);
  run.ceres.Update(1);
  expect(garrison.members).toEqual([ships[1].id]);
  expect(staff.Order(garrison.id)).toBe(task);
  shipLost(run.duel.encounter, ships[1], eShipLoss.Derelict, 2);
  run.ceres.Update(2);
  expect(staff.Order(garrison.id)).toBeNull();
  run.ceres.Update(CERES.replacementDelay + 3);
  const relief = run.command.groups.find(g => g.template === eGroupTemplate.Garrison)!;
  expect(relief.id).not.toBe(garrison.id);
  expect(staff.Order(relief.id)?.Duty).toBe(eDuty.Guard);
  expect(staff.Order(relief.id)?.Offer.Standing).toBe(true);
});

it('sends the real home TG on a garrison report, keeps the free-port post and resumes after the search', () => {
  const { run, ships, home, staff } = watch();
  const groups = run.command.groups.filter(g => g.template === eGroupTemplate.TacticalGroup);
  const local = groups.find(g => staff.Order(g.id)?.Offer.Port === eCeresPort.Crown)!;
  const far = groups.find(g => g !== local)!;
  const ready = staff.Order(local.id)!;
  const away = staff.Order(far.id)!;
  const point = add(home, { x: 1_500, y: 0 });
  const sender = ships[1];
  bridgeFixture(sender).tracks = [contact(17, { pos: point, iff: KESTREL_IFF })];
  sender.controller.orders(sender, 1);
  run.ceres.Update(1);
  const task = staff.Order(local.id)!;
  expect(task.Duty).toBe(eDuty.Search);
  expect(task.Offer.Point).toEqual(point);
  expect(task.Offer.Resume).toEqual(ready.Offer);
  expect(task.Unit?.Call).toMatch(/^TG C/);
  expect(staff.Order(far.id)).toBe(away);
  for (let t = 1; t <= task.Watch; t++) task.Attend(task.Issued + t, true);
  run.ceres.Update(task.Issued + task.Watch + 1);
  expect(staff.Order(local.id)?.Offer).toEqual(ready.Offer);
  expect(staff.Order(far.id)).toBe(away);
});

it('calls the nearest available SG and local TG over the fleet net and restores the TG post afterwards', () => {
  const { run, garrison, ships, home, staff, response } = watch();
  const farther = response(eGroupTemplate.StrikeGroup, 12_000);
  const nearer = response(eGroupTemplate.StrikeGroup, 6_000);
  const local = response(eGroupTemplate.TacticalGroup, 8_000);
  run.ceres.Update(CERES.review);
  const post = local.order().Offer;
  expect(post.Duty).toBe(eDuty.Ambush);
  expect(post.Standing).toBe(true);
  expect(nearer.order().Duty).toBe(eDuty.Patrol);
  const quiet = local.leader.controller.orders(local.leader, 1);
  expect(quiet.some(o => o.kind === 'radar' && o.on)).toBe(false);

  const point = add(home, { x: 1_500, y: 0 });
  const wing = ships[1];
  bridgeFixture(wing).tracks = [contact(11, { pos: point, iff: KESTREL_IFF })];
  wing.controller.orders(wing, 1);
  run.ceres.Update(CERES.review + 1);
  const alarm = run.ceres.Radio.History.find(d => d.Ship === wing.id && d.Kind === eDispatch.Report)!;
  expect(alarm).toBeDefined();
  for (const group of [nearer, local]) {
    expect(group.order().Duty).toBe(eDuty.Search);
    expect(group.order().Offer.Cause).toBe(alarm.Id);
    expect(group.order().Offer.Point).toEqual(point);
  }
  expect(farther.order().Duty).toBe(eDuty.Patrol);
  expect(staff.Order(garrison.id)?.Duty).toBe(eDuty.Guard);
  const search = local.order();
  for (let t = 1; t <= search.Watch; t++) search.Attend(search.Issued + t, true);
  run.ceres.Update(search.Issued + search.Watch + 1);
  expect(local.order().Offer).toEqual(post);
});

it('does not send a local support group to a distant report, or dispatch anyone on an undelivered one', () => {
  const { run, ships, home, staff, response } = watch();
  const standby = response(eGroupTemplate.TacticalGroup, CERES.area + 2_000);
  const patrol = response(eGroupTemplate.StrikeGroup, 6_000);
  run.ceres.Update(CERES.review);
  const channel = BandPlan.NetOf(eSide.Neutral);
  ships[0].units.avionics.comms.Tune(channel);
  for (const ship of ships) {
    bridgeFixture(ship).tracks = [contact(15, { pos: { ...home }, iff: KESTREL_IFF })];
    ship.controller.orders(ship, 1);
    run.ceres.Update(CERES.review + 1);
    expect(standby.order().Duty).toBe(eDuty.Ambush);
    if (ship === ships[0]) {
      expect(staff.Fixes(CERES.review + 1)).toHaveLength(0);
      expect(patrol.order().Duty).toBe(eDuty.Patrol);
    } else {
      expect(patrol.order().Duty).toBe(eDuty.Search);
    }
  }
});

it('keeps the escort at its actual orbital berth while awaiting another charter', () => {
  const { run, staff } = watch(true);
  const c = run.ceres;
  const world = run.duel.encounter;
  const group = run.command.groups.find(g => g.template === eGroupTemplate.EscortGroup)!;
  const hulls = group.members.map(id => world.ships.find(s => s.id === id)!);
  const bill = c.Market.Voyages.find(v => v.Id === staff.Order(group.id)!.Offer.Voyage)!;
  const port = run.map.bases[eCeresPort.Haulani];
  for (const [i, ship] of hulls.entries()) {
    ship.helm.s.pos = add(port.pos, { x: CERES.wingOffset * i, y: 0 });
    ship.helm.s.vel = { ...port.velocity! };
  }
  shipLost(world, c.Traffic.Carrier(bill)!, eShipLoss.Derelict, 0);
  c.Update(1);
  expect(staff.Order(group.id)?.Offer.Port).toBe(port.id);
  c.Update(2);
  c.Update(2 + CERES.serviceSeconds);
  expect(staff.Order(group.id)).toBeNull();
  const offsets = hulls.map(s => sub(s.helm.s.pos, port.pos));
  c.Update(3 * CERES.serviceSeconds);
  for (const [i, ship] of hulls.entries()) {
    expect(c.Moored(eSide.Red).flat()).toContain(ship);
    expect(world.ships).not.toContain(ship);
    const offset = sub(ship.helm.s.pos, port.pos);
    expect(offset.x).toBeCloseTo(offsets[i].x, 5);
    expect(offset.y).toBeCloseTo(offsets[i].y, 5);
    expect(ship.helm.s.vel).toEqual(port.velocity);
  }
});
