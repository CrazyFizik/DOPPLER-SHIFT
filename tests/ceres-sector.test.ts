import { describe, expect, it } from 'vitest';
import { createCeresRun, openMissions, radioCall, stepSectorRun } from '../src/game/sector';
import { eRadioCall } from '../src/game/enums';
import { SHIPS } from '../src/sim/blueprints';
import { Passage } from '../src/game/ceres/Passage';
import { CERES } from '../src/game/ceres/tuning';
import { ShipRating } from '../src/sim/ai/ShipRating';
import { eGroupTemplate } from '../src/sim/ai/enums';
import { CeresYard } from '../src/game/ceres/CeresYard';
import { eCeresPort, eDuty } from '../src/game/ceres/enums';
import { eSide, eService } from '../src/sim/ship/enums';
import type { Vec2 } from '../src/sim/vec';

const runAt = (seed: number) => createCeresRun(undefined, seed);
const distance = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y);

describe('Ceres opening', () => {
  it('commissions paid traffic and detached ships in the same world before the first tick', () => {
    const run = runAt(7);
    const ships = run.duel.encounter.ships;
    expect(ships.filter(s => s.identity.side === eSide.Neutral).length).toBeGreaterThanOrEqual(2);
    expect(run.republic.groups.filter(g => g.members.length === 1).length).toBeGreaterThanOrEqual(2);
    // A contracted Swift belongs to commercial traffic. Fleet service applies to commissioned units.
    for (const ship of ships.filter(s => s.blueprint.service === eService.Formation)) {
      if (ship.identity.side === eSide.Neutral) {
        expect(ship.blueprint).toBe(SHIPS.swift);
        expect(run.republic.groupOf(ship.id) ?? run.command.groupOf(ship.id)).toBeUndefined();
        continue;
      }
      const command = ship.identity.side === eSide.Blue ? run.republic : run.command;
      expect(command.groupOf(ship.id)?.members.length).toBeGreaterThan(1);
    }
    expect(run.orders).toHaveLength(0);
    expect(openMissions(run)).toHaveLength(1);
  });

  it('funds the EG passage and keeps reserve groups outside the live encounter', () => {
    for (const seed of [1, 7, 19, 48, 152, 276, 752]) {
      const run = runAt(seed);
      const ships = run.duel.encounter.ships;
      const red = ships.filter(s => s.identity.side === eSide.Red);
      const home = run.map.bases[eCeresPort.Crown].pos;
      const away = red.filter(s => {
        const g = run.command.groupOf(s.id)!;
        return g.template === eGroupTemplate.EscortGroup && run.ceres.Empire.Order(g.id)?.Duty === eDuty.Ambush
          && distance(s.helm.s.pos, home) > 50_000;
      });
      expect(away).toHaveLength(3);
      expect(new Set(away.map(s => run.command.groupOf(s.id))).size).toBe(1);
      const tactical = run.command.groups.filter(g => g.template === eGroupTemplate.TacticalGroup);
      expect(tactical).toHaveLength(1);
      const heavy = tactical.reduce((count, g) => count + g.members.length, 0);
      expect(red).toHaveLength(7 + heavy);
      expect(ships).toHaveLength(15 + heavy);
      const reserve = run.ceres.Moored(eSide.Red);
      expect(reserve.map(group => group[0].blueprint.id)).toEqual(['herald', expect.stringMatching(/^(pike|ravenIIB)$/), 'sentinel']);
      expect(reserve[1].slice(1).map(s => s.blueprint.id)).toEqual(['swift', 'swift']);
      expect(reserve.flat().every(s => distance(s.helm.s.pos, home) < 1000 && !ships.includes(s))).toBe(true);
      expect(new Set([...ships, ...reserve.flat()].map(s => s.id)).size).toBe(ships.length + reserve.flat().length);
      const patrol = run.command.groupOf(away[0].id)!;
      const leader = away.find(s => s.id === patrol.leader)!;
      expect(patrol.template).toBe(eGroupTemplate.EscortGroup);
      expect(away.filter(s => s.blueprint === SHIPS.swift)).toHaveLength(2);
      const speed = Passage.Group(away.map(s => s.blueprint));
      expect(speed).toBe(Math.min(Passage.Speed(leader.blueprint), Passage.Speed(SHIPS.swift)));
      const rating = away.reduce((sum, s) => sum + ShipRating.Design(s.blueprint), 0);
      expect(rating).toBe(ShipRating.Design(leader.blueprint) + 2 * ShipRating.Design(SHIPS.swift));
      for (const ship of away) {
        expect(run.ceres.Radio.Connected(ship)).toBe(true);
        const reserve = CeresYard.Reserve(ship);
        const distanceHome = distance(home, leader.helm.s.pos);
        expect(reserve).toBeCloseTo(Passage.AfterPassage(ship.blueprint, distanceHome, speed), 6);
        expect(reserve).toBeGreaterThanOrEqual(CERES.lowReserve);
        expect(Passage.Cost(ship.blueprint, reserve, distanceHome, speed))
          .toBeLessThanOrEqual(Passage.Budget(ship.blueprint, reserve) * CERES.reserveMargin);
        const leg = distance(run.duel.player.helm.s.pos, ship.helm.s.pos);
        expect(leg).toBeGreaterThanOrEqual(CERES.localRange[0]);
        expect(leg).toBeLessThanOrEqual(CERES.localRange[1]);
      }
      const order = openMissions(run)[0];
      expect(run.ceres.Current.Duty).toBe(eDuty.Depart);
      expect(distance(run.duel.player.helm.s.pos, order.point!)).toBeCloseTo(6000);
      expect(order.deadline_s ?? Infinity).toBeGreaterThan(12 * 3600);
    }
  });

  it('moves the same charted berths and beacons on two clock grids without moving New Khiva', () => {
    const run = runAt(7);
    const old = run.map.bases.map(b => ({ ...b.pos }));
    for (let i = 0; i < 3; i++) stepSectorRun(run);
    expect(run.map.bases[0].pos).toEqual(old[0]);
    const moved = run.map.bases.filter(b => distance(old[b.id], b.pos) > 0);
    expect(moved.length).toBeGreaterThanOrEqual(2);
    for (const base of moved) {
      const beacon = run.duel.encounter.environment.objects.find(b => b.chart && distance(b.pos, base.pos) < 0.001);
      expect(beacon?.chart?.pos).toEqual(base.pos);
    }
    const fine = createCeresRun(undefined, 7, 60);
    for (let i = 0; i < 180; i++) stepSectorRun(fine);
    expect(fine.map.bases.map(b => b.pos)).toEqual(run.map.bases.map(b => b.pos));
  });

  it('keeps the same order through an unsupported completion and READY', () => {
    const run = runAt(7);
    const id = openMissions(run)[0].id;
    for (const call of [eRadioCall.Complete, eRadioCall.Ready]) {
      radioCall(run, call);
      stepSectorRun(run);
    }
    expect(openMissions(run).map(m => m.id)).toEqual([id]);
    expect(run.score).toBe(0);
  });
});
