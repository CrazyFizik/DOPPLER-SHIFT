import { expect, it } from 'vitest';
import { createCeresRun } from '../src/game/sector';
import { CeresYard } from '../src/game/ceres/CeresYard';
import { eCeresPort, eDuty } from '../src/game/ceres/enums';
import { Formation } from '../src/sim/ai/Formation';
import { CERES } from '../src/game/ceres/tuning';
import { eGroupTemplate } from '../src/sim/ai/enums';
import { FLEET_PROJECTS } from '../src/sim/fleetBlueprints';
import { GROUP_TEMPLATES } from '../src/sim/ai/groupTemplates';
import { shipLost } from '../src/sim/ship/encounter';
import { eShipLoss, eFaction, eSide } from '../src/sim/ship/enums';
import { length, sub } from '../src/sim/vec';

function opening(seed: number) {
  const run = createCeresRun(undefined, seed);
  const { ceres, duel } = run;
  const ships = duel.encounter.ships;
  const hull = (id: number) => ships.find(s => s.id === id)!;
  for (const [net, staff] of [[run.republic, ceres.Republic], [run.command, ceres.Empire]] as const) {
    const guard = net.groups.find(g => staff.Order(g.id)?.Duty === eDuty.Patrol && staff.Order(g.id)?.Offer.Standing)!;
    const berth = run.map.bases[staff.Home];
    for (const id of guard.members) expect(CeresYard.Alongside(hull(id), berth)).toBe(true);
  }
  const patrol = run.command.groups.find(g => g.template === eGroupTemplate.EscortGroup)!;
  expect(ceres.Empire.Order(patrol.id)?.Duty).toBe(eDuty.Ambush);
  for (const net of [run.republic, run.command]) {
    expect(net.groups.some(g => g.template === eGroupTemplate.StrikeGroup)).toBe(false);
  }
  expect(run.republic.groups.some(g => g.template === eGroupTemplate.TacticalGroup)).toBe(false);
  const tactical = run.command.groups.filter(g => g.template === eGroupTemplate.TacticalGroup);
  expect(tactical).toHaveLength(1);
  const postsTG = tactical.map(group => {
    const post = ceres.Empire.Order(group.id)!;
    expect(hull(group.leader).blueprint.id).toBe('herald');
    expect(post.Duty).toBe(eDuty.Ambush);
    expect(post.Offer.Standing).toBe(true);
    expect(group.members[0]).toBe(group.leader);
    const designs = group.members.map(id => hull(id).blueprint);
    let index = 0;
    for (const slot of GROUP_TEMPLATES[eGroupTemplate.TacticalGroup].slots!) {
      const start = index;
      while (index < designs.length && slot.classes.includes(designs[index].shipType)) {
        const design = designs[index++];
        expect(FLEET_PROJECTS[eFaction.SolarEmpire][design.shipType]).toContain(design);
      }
      expect(index - start).toBeGreaterThanOrEqual(slot.count[0]);
      expect(index - start).toBeLessThanOrEqual(slot.count[1]);
    }
    expect(index).toBe(designs.length);
    for (const id of group.members) {
      expect(ceres.Radio.Connected(hull(id))).toBe(true);
      expect(CeresYard.Reserve(hull(id))).toBeGreaterThan(CERES.lowReserve);
      expect(length(sub(hull(id).helm.s.pos, post.Offer.Point))).toBeLessThan(CERES.stationRadius);
      expect(length(sub(hull(id).helm.s.pos, hull(patrol.leader).helm.s.pos))).toBeGreaterThan(CERES.approachRange[1]);
    }
    return { port: post.Offer.Port, designs: designs.map(d => d.id) };
  });
  const escorts = run.command.groups.filter(g => g.template === eGroupTemplate.EscortGroup);
  expect(escorts).toHaveLength(2);
  const leaders = escorts.map(g => {
    expect(ceres.Empire.Order(g.id)?.Unit?.Call).toMatch(/^EG P/);
    expect(g.members.slice(1).map(id => hull(id).blueprint.id)).toEqual(['swift', 'swift']);
    return hull(g.leader).blueprint.id;
  });
  expect(ships).toHaveLength(15 + postsTG[0].designs.length);
  const scouts = run.republic.groups.filter(g => g !== run.playerGroup && !g.template);
  for (const g of scouts) {
    const ship = hull(g.leader);
    expect(ceres.Republic.Order(g.id)).toBeTruthy();
    expect(ceres.Radio.Connected(ship)).toBe(true);
    expect(CeresYard.Reserve(ship)).toBeGreaterThan(CERES.lowReserve);
    if (!ceres.Republic.Order(g.id)?.Offer.Standing) {
      expect(length(sub(ship.helm.s.pos, duel.player.helm.s.pos))).toBeGreaterThan(3000);
    }
  }
  const trips = ceres.Market.Voyages;
  expect(trips.filter(v => v.Departure === 0)).toHaveLength(1);
  expect(trips.filter(v => v.Departure < 0 && v.Crosses > 0)).toHaveLength(1);
  expect(trips.filter(v => v.Crosses < 0)).toHaveLength(1);
  const roster = ships.map(s => [s.identity.pennant, s.blueprint.id, s.helm.s.pos, s.helm.s.vel, s.helm.s.propellant]);
  return { post: postsTG[0], leaders, roster, schedule: trips.map(v => Math.sign(v.Crosses) + Math.sign(v.Departure)), trips };
}

it('varies the active TG, EG leaders and voyage phases on repeatable streams', () => {
  const rows = Array.from({ length: 36 }, (_, i) => opening(i + 1));
  expect(new Set(rows.map(r => r.post.designs.length))).toEqual(new Set([3, 4, 5]));
  expect(new Set(rows.map(r => r.post.port))).toEqual(new Set([eCeresPort.Merv, eCeresPort.Termez, eCeresPort.Crown, eCeresPort.Khiva]));
  for (const i of [0, 1]) expect(new Set(rows.map(r => r.leaders[i]))).toEqual(new Set(['pike', 'ravenIIB']));
  expect(new Set(rows.map(r => r.schedule.join('/'))).size).toBe(6);
  expect(opening(7)).toEqual(rows[6]);
});

it('starts an insured passage beyond the crossing with an actual paid escort, leaving other voyages independent', () => {
  let met = 0;
  for (let seed = 1; seed <= 48; seed++) {
    const run = createCeresRun(undefined, seed);
    const { Traffic, Market } = run.ceres;
    const members = new Set<number>();
    for (const group of Traffic.Transports) {
      const bill = Market.Voyages.find(v => v.Id === group.Voyage)!;
      if (!bill.Insured || bill.Crosses >= 0) {
        expect(group.Escorts).toEqual([]);
        continue;
      }
      met++;
      expect(group.Escorts).toHaveLength(1);
      const escort = run.duel.encounter.ships.find(s => s.id === group.Escorts[0])!;
      expect(members.has(escort.id)).toBe(false);
      members.add(escort.id);
      expect(escort.identity.side).toBe(eSide.Neutral);
      expect(Traffic.Orders.find(o => o.Group === escort.id)).toMatchObject({
        Duty: eDuty.Escort, Offer: { Voyage: bill.Id },
      });
      const carrier = Traffic.Carrier(bill)!;
      expect(length(sub(escort.helm.s.pos, carrier.helm.s.pos))).toBeCloseTo(
        Math.max(CERES.wingOffset, Formation.Clearance([carrier.blueprint, escort.blueprint])),
      );
      expect(escort.helm.s.vel).toEqual(carrier.helm.s.vel);
      expect(CeresYard.Reserve(escort)).toBeLessThan(1);
      expect(CeresYard.Reserve(escort)).toBeGreaterThan(CERES.lowReserve);
      expect(Market.ContractorPay).toBe(0);
      expect(Traffic.Orders.filter(o => o.Offer.Voyage === bill.Id && o.Duty === eDuty.Escort)).toHaveLength(1);
    }
  }
  expect(met).toBeGreaterThan(0);
});

it('releases the same reserve EG only when the next Earth booking is reachable', () => {
  for (const seed of [2, 3]) {
    const run = createCeresRun(undefined, seed);
    const { Market, Empire } = run.ceres;
    const group = () => run.command.groups.find(g => g.template === eGroupTemplate.EscortGroup && Empire.Order(g.id)?.Duty === eDuty.Escort);
    expect(group()).toBeUndefined();
    const moored = run.ceres.Moored(eSide.Red).find(ships => ships.length === 3 && ships[1].blueprint.id === 'swift')!;
    const tactical = run.command.groups.find(g => g.template === eGroupTemplate.TacticalGroup)!;
    for (const id of tactical.members) {
      shipLost(run.duel.encounter, run.duel.encounter.ships.find(s => s.id === id)!, eShipLoss.Derelict, 0);
    }
    run.ceres.Update(1);
    const now = CERES.replacementDelay;
    const atPort = Market.Voyages.find(b => b.Departure === 0)!;
    for (const port of [eCeresPort.Merv, eCeresPort.Termez]) Market.Cover(port, eSide.Red, now + 30);
    while (Market.Stock(eCeresPort.Crown) > 0) expect(Market.Service(eCeresPort.Crown, eSide.Red)).toBe(true);
    expect(Market.Lose(atPort.Id)).toBe(true);
    const next = Market.Book(atPort.Carrier, atPort.From, now + 60)!;
    expect(next.Customer).toBe(eSide.Red);
    run.ceres.Update(now + CERES.review);
    if (seed === 2) {
      expect(next.To).toBe(eCeresPort.Merv);
      expect(group()).toBeUndefined();
      expect(run.ceres.Moored(eSide.Red)).toContain(moored);
      continue;
    }
    const unit = group()!;
    expect(unit.members).toEqual(moored.map(s => s.id));
    const task = Empire.Order(unit.id)!;
    expect(task.Offer.Voyage).toBe(next.Id);
    expect(task.Offer.MeetAt).toBeGreaterThan(now + CERES.review);
    expect(task.Met).toBe(false);
    for (const ship of moored) {
      expect(run.duel.encounter.ships).toContain(ship);
      expect(length(sub(ship.helm.s.pos, run.map.bases[Empire.Home].pos))).toBeGreaterThan(90_000);
    }
  }
});
