import { expect, it } from 'vitest';
import { createCeresRun } from '../src/game/sector';
import { eDuty } from '../src/game/ceres/enums';
import { CERES } from '../src/game/ceres/tuning';
import { length, sub, type Vec2 } from '../src/sim/vec';
import { eGroupTemplate } from '../src/sim/ai/enums';
import { ShipRating } from '../src/sim/ai/ShipRating';
import { shipLost } from '../src/sim/ship/encounter';
import { eShipLoss, eSide } from '../src/sim/ship/enums';

const distance = (a: Vec2, b: Vec2) => length(sub(a, b));
const opening = (seed = 2) => createCeresRun(undefined, seed);
type Run = ReturnType<typeof opening>;
const flying = (r: Run, side: eSide) => r.duel.encounter.ships.filter(s => s.identity.side === side && !s.weapons.destroyed);
const strength = (r: Run, side: eSide) => flying(r, side).reduce((n, s) => n + ShipRating.Design(s.blueprint), 0);

it('commissions independent corvettes, two Royal EG, a TG and an independent frigate', () => {
  const sizes = new Set<number>();
  for (let seed = 1; seed <= 40; seed++) {
    const r = opening(seed);
    const ships = r.duel.encounter.ships;
    const blue = flying(r, eSide.Blue);
    expect(blue.map(s => s.blueprint.id)).toEqual(Array(4).fill('burevestnik'));
    expect(r.imperial.groups.map(g => g.members.length)).toEqual([1, 1, 1, 1]);
    const red = flying(r, eSide.Red);
    const teams = r.command.groups.filter(g => g.template === eGroupTemplate.EscortGroup);
    expect(teams.map(g => g.members.length)).toEqual([3, 3]);
    expect(r.ceres.Royal.Order(teams[0].id)?.Duty).toBe(eDuty.Ambush);
    for (const group of teams) {
      expect(group.members.map(id => red.find(s => s.id === id)!.blueprint.shipType)).toEqual(['patrolShip', 'patrolBoat', 'patrolBoat']);
    }
    const line = r.command.groups.find(g => g.template === eGroupTemplate.TacticalGroup)!;
    sizes.add(line.members.length);
    const lone = r.command.groups.find(g => g.members.length === 1)!;
    expect(red.find(s => s.id === lone.leader)!.blueprint.id).toBe('sentinel');
    expect(r.command.groups).toHaveLength(4);
    expect(red.length + blue.length).toBeLessThanOrEqual(16);
    expect(ships.length).toBeLessThanOrEqual(20);
    expect(flying(r, eSide.Neutral)).toHaveLength(4);
    for (const [net, staff] of [[r.imperial, r.ceres.Imperial], [r.command, r.ceres.Royal]] as const) {
      expect(net.groups.some(g => staff.Order(g.id)?.Duty === eDuty.Patrol
        && staff.Order(g.id)?.Offer.Port === staff.Home)).toBe(true);
    }
  }
  expect(sizes).toEqual(new Set([3, 4, 5]));
});

it('pressure, damage and missing fuel never grant extra commissions', () => {
  const r = opening();
  const hulls = [...r.duel.encounter.ships];
  for (const s of hulls) if (s.identity.side !== eSide.Neutral && s !== r.duel.player) s.helm.s.propellant *= 0.5;
  for (const t of [CERES.review, CERES.replacementDelay, CERES.rise * 8]) {
    r.ceres.Royal.Disruption(t);
    r.ceres.Imperial.Disruption(t);
    r.ceres.Update(t);
    for (const side of [eSide.Blue, eSide.Red]) expect(flying(r, side).map(s => s.id))
      .toEqual(hulls.filter(s => s.identity.side === side).map(s => s.id));
  }
});

it('replaces an Imperial independent from home only after delay and payment, never replacing F11', () => {
  const r = opening(7);
  const c = r.ceres, s = eSide.Blue;
  const all = flying(r, s);
  const victim = all.find(ship => ship !== r.duel.player && r.imperial.groupOf(ship.id)!.members.length === 1)!;
  const budget = strength(r, s);
  const cash = c.Market.Balance(s);
  shipLost(r.duel.encounter, victim, eShipLoss.Derelict, 1);
  c.Update(1);
  c.Update(CERES.review);
  expect(flying(r, s)).toHaveLength(all.length - 1);
  expect(c.Market.Balance(s)).toBe(cash);
  c.Update(CERES.replacementDelay + 1);
  const relief = flying(r, s).filter(ship => !all.includes(ship));
  expect(relief).toHaveLength(1);
  expect(distance(relief[0].helm.s.pos, r.map.bases[c.Imperial.Home].pos)).toBeGreaterThan(90_000);
  expect(c.Imperial.Order(r.imperial.groupOf(relief[0].id)!.id)).toBeTruthy();
  expect(strength(r, s)).toBe(budget);
  expect(c.Market.Balance(s)).toBe(cash - CERES.serviceCost);
  expect(r.playerGroup.members).toEqual([r.duel.player.id]);
  expect(flying(r, s)).toContain(r.duel.player);
});

it('holds a lost commission while the treasury is empty and retries on payday', () => {
  const r = opening(7);
  const c = r.ceres, s = eSide.Blue;
  const victim = flying(r, s).find(ship => ship !== r.duel.player && r.imperial.groupOf(ship.id)!.members.length === 1)!;
  expect(c.Market.Pay(s, c.Market.Balance(s))).toBe(true);
  shipLost(r.duel.encounter, victim, eShipLoss.Derelict, 0);
  c.Update(1);
  c.Update(CERES.replacementDelay + 1);
  expect(flying(r, s)).toHaveLength(3);
  c.Update(CERES.creditPeriod + 1);
  expect(flying(r, s)).toHaveLength(4);
});

it('releases relief for both navies within independent design and hull limits across repeated losses', () => {
  const r = opening(7);
  const caps = [eSide.Red, eSide.Blue].map(side => ({ side, n: flying(r, side).length, points: strength(r, side) }));
  for (let wave = 0; wave < 3; wave++) {
    const now = wave * 2 * CERES.creditPeriod;
    for (const { side } of caps) {
      for (const ship of flying(r, side)) if (ship !== r.duel.player) {
        shipLost(r.duel.encounter, ship, eShipLoss.Derelict, now);
      }
    }
    r.ceres.Update(now + 1);
    r.ceres.Update(now + CERES.review + 1);
    expect(flying(r, eSide.Blue).map(s => s.id)).toEqual([r.duel.player.id]);
    expect(flying(r, eSide.Red)).toHaveLength(0);
    r.ceres.Update(now + CERES.creditPeriod);
    for (const { side, n, points } of caps) {
      const active = flying(r, side);
      expect(active.length).toBeGreaterThan(1);
      expect(active.length).toBeLessThanOrEqual(n);
      expect(strength(r, side)).toBeLessThanOrEqual(points);
      const staff = side === eSide.Red ? r.ceres.Royal : r.ceres.Imperial;
      const net = side === eSide.Red ? r.command : r.imperial;
      for (const ship of active) {
        if (ship === r.duel.player) continue;
        expect(distance(ship.helm.s.pos, r.map.bases[staff.Home].pos)).toBeGreaterThan(90_000);
        expect(staff.Order(net.groupOf(ship.id)!.id)).toBeTruthy();
      }
    }
  }
});

it('reserves the final slot before charging for a tug and replenishes the private pool after a loss', () => {
  const r = opening(3);
  const c = r.ceres;
  const player = r.duel.player;
  const cash = c.Market.Balance(eSide.Blue);
  expect(r.duel.encounter.ships).toHaveLength(CERES.shipsMax);
  expect(c.Rescue(player)).toBeNull();
  expect(c.Market.Balance(eSide.Blue)).toBe(cash);
  const civil = flying(r, eSide.Neutral);
  const lost = civil.find(s => s.blueprint.id === 'trader')!;
  shipLost(r.duel.encounter, lost, eShipLoss.Derelict, 1);
  c.Update(1);
  c.Update(CERES.review);
  expect(flying(r, eSide.Neutral)).toHaveLength(3);
  c.Update(CERES.replacementDelay + CERES.review);
  const next = flying(r, eSide.Neutral);
  expect(next).toHaveLength(4);
  expect(next.filter(s => !civil.includes(s)).map(s => s.blueprint.id)).toEqual(['trader']);
  expect(r.duel.encounter.ships.filter(s => !s.weapons.destroyed)).toHaveLength(CERES.shipsMax);
});
