import { expect, it } from 'vitest';
import { createCeresRun } from '../src/game/sector';
import { fullWatch } from './fixtures/ceres';
import { Passage } from '../src/game/ceres/Passage';
import { CeresYard } from '../src/game/ceres/CeresYard';
import { eCeresPort, eDuty } from '../src/game/ceres/enums';
import { CERES } from '../src/game/ceres/tuning';
import { eGroupTemplate } from '../src/sim/ai/enums';
import { shipLost } from '../src/sim/ship/encounter';
import { eShipLoss } from '../src/sim/ship/enums';
import { applyOrder } from '../src/sim/ship/spaceShip';
import { stepFlightState } from '../src/sim/ship/flightState';
import type { Vec2 } from '../src/sim/vec';

it.each([eGroupTemplate.Squadron, eGroupTemplate.EscortGroup])(
  'returns both survivors of a %s to one moving berth and rotates them out before relief', template => {
  const r = template === eGroupTemplate.Squadron ? fullWatch(7) : createCeresRun(undefined, 7);
  const c = r.ceres;
  const group = r.command.groups.find(g => g.template === template)!;
  // Occator has two service lots after loading its opening cargo.
  expect(c.Market.Stock(eCeresPort.Occator)).toBe(2);
  for (const id of group.members.slice(2)) {
    const ship = r.duel.encounter.ships.find(s => s.id === id)!;
    shipLost(r.duel.encounter, ship, eShipLoss.Derelict, 0);
  }
  r.command.reconcile(r.duel.encounter.ships);
  const pair = r.duel.encounter.ships.filter(s => group.members.includes(s.id));
  expect(pair).toHaveLength(2);
  const orbit = c.Chart.Orbits.find(o => o.Base === eCeresPort.Occator)!;
  const base = r.map.bases[orbit.Base];
  const spot = c.Chart.Position(orbit, CERES.review);
  for (const ship of pair) {
    const offset = group.offsets.get(ship.id)!;
    ship.helm.s.pos = { x: spot.x + 46_000 + offset.x, y: spot.y + offset.y };
    ship.helm.s.propellant = ship.blueprint.propellant.capacity_t * 0.35;
  }
  const task = c.Empire.Issue(group.id, { Duty: eDuty.Return, Port: base.id, Label: base.name, Point: base.pos,
    Reason: 'Test', Radius: CERES.stationRadius, Voyage: null, Weight: 1, Cause: null }, 1);
  const plan = (): Vec2 => {
    if (group.task.kind !== 'patrol') throw Error('Missing arrival');
    return group.task.route[0];
  };
  c.Update(CERES.review);
  const point = { ...plan() };
  expect(Math.hypot(point.x - spot.x, point.y - spot.y)).toBeGreaterThan(500);
  const designs = pair.map(s => s.blueprint);
  const travel = Passage.Seconds(Math.hypot(point.x - pair[0].helm.s.pos.x, point.y - pair[0].helm.s.pos.y),
    designs[0], Passage.Group(designs));
  // Keep the original deadline for two Swift. A patrol ship sets a slower speed for a mixed pair.
  const deadline = template === eGroupTemplate.Squadron ? 18_000 : travel + CERES.serviceSeconds + 4 * CERES.review;
  let last = CERES.review as number;
  let minimum = 1;
  for (let t = CERES.review + 1; t <= deadline; t++) {
    for (const ship of pair) {
      for (const order of ship.controller.orders(ship, 1)) applyOrder(ship, order, t);
      stepFlightState(ship.helm, 1);
      minimum = Math.min(minimum, CeresYard.Reserve(ship));
    }
    c.Update(t);
    if (t === 3 * CERES.review) expect(plan()).toEqual(point);
    last = t;
    if (c.Empire.Order(group.id)?.Id !== task.Id) break;
  }
  expect(last).toBeLessThan(deadline);
  expect(minimum).toBeGreaterThan(0.02);
  expect(pair.every(s => CeresYard.Reserve(s) > 0.98)).toBe(true);
  expect(pair.every(s => CeresYard.Alongside(s, base))).toBe(true);
  expect(c.Empire.Order(group.id)).toBeNull();
  expect(pair.some(s => r.duel.encounter.ships.includes(s))).toBe(false);
  const old = new Set(r.duel.encounter.ships.map(s => s.id));
  c.Update(CERES.replacementDelay + CERES.review + 1);
  const arrivals = r.duel.encounter.ships.filter(s => !old.has(s.id) && s.identity.side === pair[0].identity.side);
  expect(arrivals.length).toBeGreaterThan(0);
  const home = r.map.bases[c.Empire.Home];
  for (const ship of arrivals) expect(Math.hypot(ship.helm.s.pos.x - home.pos.x, ship.helm.s.pos.y - home.pos.y)).toBeGreaterThan(90_000);
});

it('judges docking speed in the orbital frame and keeps its physical beacon on the same velocity', () => {
  const run = createCeresRun(undefined, 7);
  run.ceres.Update(3_600);
  const port = run.map.bases[eCeresPort.Occator];
  const ship = run.duel.player;
  const beacon = run.duel.encounter.environment.objects.find(o => o.pos.x === port.pos.x && o.pos.y === port.pos.y)!;
  const v = beacon.vel;
  const speed = Math.hypot(v.x, v.y);
  expect(speed).toBeCloseTo(Math.sqrt(CERES.mu / CERES.orbits[0]), 6);
  const relative = (along: number) => {
    ship.helm.s.pos = { ...port.pos };
    ship.helm.s.vel = { x: v.x * (1 + along / speed), y: v.y * (1 + along / speed) };
    return CeresYard.Alongside(ship, port);
  };
  expect(relative(CERES.stationSpeed - 0.01)).toBe(true);
  expect(relative(-CERES.stationSpeed - 0.01)).toBe(false);
});

it('shows a single continuous service stop and a real wait if stores are exhausted', () => {
  const { ceres: c, duel, map } = createCeresRun(undefined, 7);
  const player = duel.player;
  const home = map.bases[eCeresPort.Khiva];
  while (c.Market.Stock(home.id)) c.Market.Service(home.id, player.identity.side);
  player.helm.s.propellant *= 0.75;
  c.Update(1);
  c.Update(900);
  expect(c.Service(900)).toMatchObject({ Name: home.name, Seconds: 899 });
  player.helm.s.pos = { x: 5_000, y: 2 };
  c.Update(901);
  expect(c.Service(901)).toBeNull();
  player.helm.s.pos = { ...home.pos };
  c.Update(902);
  c.Update(902 + CERES.serviceSeconds);
  expect(c.Service(902 + CERES.serviceSeconds)).toMatchObject({ Seconds: CERES.serviceSeconds, Stock: 0 });
  expect(player.helm.s.propellant).toBeLessThan(player.blueprint.propellant.capacity_t);
});
