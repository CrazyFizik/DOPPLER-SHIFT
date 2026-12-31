import { createCeresRun, createSectorRun } from '../src/game/sector';
import { fullWatch } from './fixtures/ceres';
import { it, expect } from 'vitest';
import { eGroupRole, eGroupTemplate } from '../src/sim/ai/enums';
import { FleetCommand, type Group } from '../src/sim/ai/fleetCommand';
import { Formation } from '../src/sim/ai/Formation';
import { AiCaptain } from '../src/sim/ai/hunter';
import { SHIPS, type ShipBlueprint } from '../src/sim/blueprints';
import { PDS_SETS } from '../src/sim/weapons/catalog/pdsBlueprints';
import { createRng } from '../src/sim/rng';
import { shipLost } from '../src/sim/ship/encounter';
import { BandPlan } from '../src/sim/comms/BandPlan';
import { eShipLoss, eSide } from '../src/sim/ship/enums';
import { applyOrder, createSpaceShip, type SpaceShip } from '../src/sim/ship/spaceShip';
import { CRUISE_DISTANCE_km } from '../src/sim/flight/speedLimit';
import { stepFlightState } from '../src/sim/ship/flightState';
import { Passage } from '../src/game/ceres/Passage';
import { eCeresPort, eDuty } from '../src/game/ceres/enums';
import { CERES } from '../src/game/ceres/tuning';
import { add, dot, length, normalize, sub, type Vec2 } from '../src/sim/vec';

function tickGroup(ships: readonly SpaceShip[], dt = 1, cruise_km = Infinity) {
  // The encounter issues every order before stepping any hull.
  for (const ship of ships) {
    if (ship.Destroyed) continue;
    for (const order of ship.controller.orders(ship, dt)) applyOrder(ship, order, undefined, cruise_km);
  }
  for (const ship of ships) if (!ship.Destroyed) stepFlightState(ship.helm, dt);
}

function manoeuvres(command: FleetCommand, group: Group, ships: SpaceShip[]) {
  const [leader, ...wings] = ships;
  const course = (delta: Vec2, speed = Passage.Group(ships.map(s => s.blueprint))) => {
    const end = add(leader.helm.s.pos, delta);
    command.sail(group, [end], speed);
    return end;
  };
  const tick = (dt = 1) => tickGroup(ships, dt);
  const errors = () => wings.map(s => length(sub(s.helm.s.pos, add(leader.helm.s.pos, group.offsets.get(s.id)!))));
  return { group, leader, wings, course, tick, errors };
}

function formation(seed = 7) {
  const run = fullWatch(seed);
  const group = run.command.groups.find(g => g.template === eGroupTemplate.Squadron)!;
  const ships = group.members.map(id => run.duel.encounter.ships.find(s => s.id === id)!);
  expect(ships).toHaveLength(4);
  return { run, ...manoeuvres(run.command, group, ships) };
}

// Exercise the helm with other ship combinations independently of Ceres commissioning.
function exercise(...designs: ShipBlueprint[]) {
  const command = new FleetCommand(eSide.Red, { x: 0, y: 0 }, createRng(7));
  const rows = new Formation({ x: 0, y: 1 }, CERES.wingOffset, designs);
  const ships = designs.map((blueprint, i) => {
    const ship = createSpaceShip(i + 1, { side: eSide.Red, hullNumber: i + 1, blueprint }, new AiCaptain([], 0, i + 1));
    ship.helm.s.pos = rows.Offset(i);
    return ship;
  });
  const group = command.form(ships, eGroupRole.Patrol, { kind: 'patrol', route: [] }, rows);
  return manoeuvres(command, group, ships);
}

it('flies a homogeneous pair on the assigned leg instead of chasing the leader’s old position', () => {
  const { leader, wings: [wing], course, tick } = exercise(SHIPS.swift, SHIPS.swift);
  const home = leader.helm.s.pos;
  course({ x: -150_000, y: 20_000 });
  let worst = 0;
  for (let time = 0; time < 5200; time++) {
    tick();
    worst = Math.max(worst, length(sub(leader.helm.s.pos, wing.helm.s.pos)));
  }
  expect(worst).toBeLessThan(1_000);
  expect(Math.abs(wing.helm.s.pos.x - home.x)).toBeGreaterThan(12_000);
});

it('posts a clear V facing the road and changes the axis only when the course changes', () => {
  const { run, group, leader, wings, course, errors } = formation();
  const road = run.ceres.Empire.Order(group.id)!.Offer.Road!;
  const check = (axis: Vec2) => {
    const normal = { x: -axis.y, y: axis.x };
    const slots = wings.map(s => group.offsets.get(s.id)!);
    expect(slots).toHaveLength(3);
    const flank = Math.sign(dot(slots[0], normal));
    expect(Math.abs(flank)).toBe(1);
    for (const [i, row] of [1, -1, 2].entries()) {
      expect(dot(slots[i], axis)).toBeCloseTo(-Math.abs(row) * CERES.wingOffset);
      expect(dot(slots[i], normal)).toBeCloseTo(flank * row * CERES.wingOffset);
    }
  };
  check(normalize(sub(road, leader.helm.s.pos)));
  expect(Math.max(...errors())).toBeLessThan(1e-6);
  const before = wings.map(s => ({ ...s.helm.s.pos }));
  course({ x: 50_000, y: 0 });
  check({ x: 1, y: 0 });
  const north = wings.map(s => group.offsets.get(s.id)!.y);
  course({ x: -50_000, y: 0 });
  check({ x: -1, y: 0 });
  expect(wings.map(s => group.offsets.get(s.id)!.y)).toEqual(north);
  expect(wings.map(s => s.helm.s.pos)).toEqual(before);
});

it.each([
  ['three squadron wings', () => formation()],
  ['two faster wings with a Raven II leader', () => exercise(SHIPS.ravenIIB, SHIPS.swift, SHIPS.swift)],
] as const)('settles %s in moving slots and coasts without continuous trim', (_, setup) => {
  const { leader, wings, course, tick, errors } = setup();
  const start = leader.helm.s.pos;
  // Compare the station-keeping cost from full tanks at a common transit speed.
  for (const ship of [leader, ...wings]) ship.helm.s.propellant = ship.blueprint.propellant.capacity_t;
  const initial = wings.map(s => s.helm.s.propellant);
  const speed = Passage.Group([leader, ...wings].map(s => s.blueprint));
  course({ x: -150_000, y: 20_000 }, speed);
  let farthest = 0;
  let worst = 0;
  let coasting = 0;
  for (let t = 0; t < 6200; t++) {
    tick();
    for (const s of wings) farthest = Math.max(farthest, length(sub(s.helm.s.pos, leader.helm.s.pos)));
    if (t >= 2500) worst = Math.max(worst, ...errors());
    if (t >= 5000 && wings.every(s => s.helm.thrust === 0 && s.helm.rcsTranslation === 0)) coasting++;
  }
  expect(farthest).toBeLessThan(1_000);
  expect(worst).toBeLessThan(5);
  expect(coasting).toBeGreaterThan(1150);
  expect(length(sub(leader.helm.s.pos, start))).toBeGreaterThan(12_000);
  for (const [i, ship] of wings.entries()) {
    expect(ship.helm.s.propellant).toBeLessThan(initial[i]);
    // The boost to the group speed is the main cost. Taking and keeping the station costs tonnes, whatever the tank holds.
    const boosted = initial[i] * Passage.AfterBoost(ship.blueprint, 1, speed);
    expect(boosted - ship.helm.s.propellant).toBeLessThan(26);
    expect(length(sub(ship.helm.s.vel, leader.helm.s.vel))).toBeLessThan(0.001);
  }
});

it('recovers a displaced wing and its closing speed on both simulation grids', () => {
  for (const dt of [1, 1 / 60]) {
    const { wings, tick, errors } = formation();
    const wing = wings[1];
    wing.helm.s.pos = add(wing.helm.s.pos, { x: -45, y: 60 });
    wing.helm.s.vel = { x: 0.12, y: -0.04 };
    for (let t = 0; t < 1600 / dt; t++) tick(dt);
    expect(errors()[1]).toBeLessThan(1);
    expect(length(wing.helm.s.vel)).toBeLessThan(0.001);
    expect(errors()[0]).toBeLessThan(1e-6);
  }
});

it('takes the nearer flank of a pair using the actual berth even during a turn', () => {
  const { group, leader: lead, wings: [wing], course } = exercise(SHIPS.burevestnik, SHIPS.burevestnik);
  for (const side of [-1, 1, -1]) {
    wing.helm.s.pos = add(lead.helm.s.pos, { x: CERES.wingOffset, y: side * CERES.wingOffset });
    course({ x: 50_000, y: 0 });
    const slot = group.offsets.get(wing.id)!;
    expect(Math.sign(slot.y)).toBe(side);
    expect(slot.x).toBe(-Math.abs(slot.y));
    expect(length(slot)).toBeGreaterThanOrEqual(lead.Pds.Range + wing.Pds.Range + 12);
  }
});

it('uses the last rally point on a broken link and rejoins only after the new order arrives', () => {
  const { run, group, leader, wings, tick, course } = formation();
  const wing = wings[1];
  const first = course({ x: 40_000, y: 0 });
  const lastSlot = add(first, group.offsets.get(wing.id)!);
  tick();
  expect(wing.helm.orderKind).toBe('station');
  wing.units.avionics.comms.Tune(BandPlan.NetOf(eSide.Neutral));
  const speed = Passage.Group([leader.blueprint, wing.blueprint]);
  const second = [add(leader.helm.s.pos, { x: 0, y: 50_000 })];
  run.command.sail(group, second, speed, new Set(group.members.filter(id => id !== wing.id)));
  for (let i = 0; i < 10; i++) tick();
  expect(wing.helm.route?.points).toEqual([lastSlot]);
  wing.units.avionics.comms.Tune(BandPlan.NetOf(eSide.Red));
  for (let i = 0; i < 10; i++) tick();
  expect(wing.helm.route?.points).toEqual([lastSlot]);
  const firstWingSlot = { ...group.offsets.get(wings[0].id)! };
  run.command.sail(group, second, speed, new Set([wing.id]));
  for (let i = 0; i < 10; i++) tick();
  expect(wing.helm.orderKind).toBe('station');
  expect(group.offsets.get(wings[0].id)).toEqual(firstWingSlot);
});

it.each([0, 1, 2])('promotes a briefed wing while wing %i keeps its last delivered berth', silent => {
  const { run, group, leader, wings, course, tick } = formation();
  const isolated = wings[silent];
  const deputy = wings.find(wing => wing !== isolated)!;
  const first = course({ x: 40_000, y: 0 });
  const lastSlot = add(first, group.offsets.get(isolated.id)!);
  tick();
  isolated.units.avionics.comms.Tune(BandPlan.NetOf(eSide.Neutral));
  const speed = Passage.Group([leader.blueprint, deputy.blueprint]);
  const second = [add(leader.helm.s.pos, { x: 0, y: 50_000 })];
  run.command.sail(group, second, speed, new Set(group.members.filter(id => id !== isolated.id)));
  for (let i = 0; i < 10; i++) tick();
  expect(isolated.helm.route?.points).toEqual([lastSlot]);

  shipLost(run.duel.encounter, leader, eShipLoss.Derelict, 11);
  run.command.reconcile(run.duel.encounter.ships);

  for (let i = 0; i < 10; i++) tick();
  expect(group.leader).toBe(deputy.id);
  expect(group.offsets.get(deputy.id)).toEqual({ x: 0, y: 0 });
  expect(deputy.helm.route?.points).toEqual(second);
  expect(isolated.helm.route?.points).toEqual([lastSlot]);

  isolated.units.avionics.comms.Tune(BandPlan.NetOf(eSide.Red));
  for (let i = 0; i < 10; i++) tick();
  expect(isolated.helm.route?.points).toEqual([lastSlot]);
  run.command.sail(group, second, speed, new Set([isolated.id]));
  for (let i = 0; i < 10; i++) tick();
  expect(isolated.helm.orderKind).toBe('station');
  expect(group.leader).toBe(deputy.id);
});

it('keeps all three old rendezvous points when no survivor heard the new leg', () => {
  const { run, group, leader, wings, course, tick } = formation();
  const old = course({ x: 40_000, y: 0 });
  const slots = wings.map(wing => add(old, group.offsets.get(wing.id)!));
  tick();
  const second = [add(leader.helm.s.pos, { x: 0, y: 50_000 })];
  const speed = Passage.Group(wings.map(s => s.blueprint));
  run.command.sail(group, second, speed, new Set([leader.id]));
  shipLost(run.duel.encounter, leader, eShipLoss.Derelict, 1);
  run.command.reconcile(run.duel.encounter.ships);
  for (let i = 0; i < 10; i++) tick();
  for (const [i, wing] of wings.entries()) expect(wing.helm.route?.points).toEqual([slots[i]]);
  run.command.sail(group, second, speed, new Set(group.members));
  for (let i = 0; i < 10; i++) tick();
  expect(wings[0].helm.route?.points).toEqual(second);
  for (const wing of wings.slice(1)) expect(wing.helm.orderKind).toBe('station');
});

it('expires stale motion samples and releases the formation helm for an independent order', () => {
  const { wings, tick, course } = formation();
  course({ x: 20_000, y: 0 });
  for (let i = 0; i < 200; i++) tick();
  const [a, b] = wings;
  expect(a.helm.orderKind).toBe('station');
  applyOrder(b, { kind: 'stop' });
  for (let i = 0; i < 8; i++) {
    stepFlightState(a.helm, 1);
    stepFlightState(b.helm, 1);
  }
  expect(a.helm.orderKind).toBe('coast');
  expect(a.helm.thrust).toBe(0);
  expect(a.helm.rcsTranslation).toBe(0);
  expect(b.helm.orderKind).toBe('stop');
  expect(b.helm.station).toBeNull();
});

it('regroups on the promoted ship in flight without stopping the passage', () => {
  const { run, group, leader, wings, course, tick } = formation();
  const destination = course({ x: -150_000, y: 20_000 });
  for (let i = 0; i < 4200; i++) tick();
  expect(leader.helm.orderKind).toBe('coast');
  shipLost(run.duel.encounter, leader, eShipLoss.Derelict, 4200);
  run.command.reconcile(run.duel.encounter.ships);
  const [next, ...followers] = wings;
  const from = next.helm.s.pos;
  expect(group.leader).toBe(next.id);
  expect(group.task.kind === 'patrol' && group.task.route[0]).toEqual(destination);
  // Station keeping sizes its time constant by the acceleration the drive may use. Under the
  // full-load ceiling a wing needs about three quarters of an hour to settle on a new slot.
  let closest = Infinity;
  for (let t = 0; t < 3000; t++) {
    tick();
    for (const [index, a] of wings.entries()) for (const b of wings.slice(index + 1)) {
      closest = Math.min(closest, length(sub(a.helm.s.pos, b.helm.s.pos)) - a.Pds.Range - b.Pds.Range);
    }
  }
  expect(closest).toBeGreaterThan(0);
  expect(length(sub(next.helm.s.pos, from))).toBeGreaterThan(5000);
  for (const wing of followers) {
    expect(length(sub(wing.helm.s.pos, add(next.helm.s.pos, group.offsets.get(wing.id)!)))).toBeLessThan(1);
    expect(length(sub(wing.helm.s.vel, next.helm.s.vel))).toBeLessThan(0.001);
  }
});

it('does not move a dry wing by changing its assigned station', () => {
  const { wings, course, tick } = formation();
  const ship = wings[0];
  const start = { ...ship.helm.s.pos };
  ship.helm.s.propellant = 0;
  course({ x: 50_000, y: 50_000 });
  for (let t = 0; t < 300; t++) tick();
  expect(ship.helm.s.pos).toEqual(start);
  expect(ship.helm.s.propellant).toBe(0);
  expect(ship.helm.thrust).toBe(0);
});

it('keeps the squadron on duty through two leader losses and withdraws its last survivor', () => {
  const { run, group: patrol, leader, wings } = formation();
  const roster = [leader, ...wings];
  const loseLeader = (i: number) => {
    expect(patrol.leader).toBe(roster[i].id);
    shipLost(run.duel.encounter, roster[i], eShipLoss.Derelict, i);
    run.ceres.Update(i + 1);
    expect(patrol.members).toEqual(roster.slice(i + 1).map(s => s.id));
    expect(patrol.leader).toBe(roster[i + 1].id);
    expect(patrol.offsets.has(roster[i].id)).toBe(false);
    expect(patrol.offsets.get(patrol.leader)).toEqual({ x: 0, y: 0 });
  };
  loseLeader(0);
  expect(run.ceres.Empire.Order(patrol.id)?.Duty).toBe(eDuty.Ambush);
  loseLeader(1);
  const [promoted, remaining] = roster.slice(2);
  const side = sub(remaining.helm.s.pos, promoted.helm.s.pos);
  expect(dot(side, patrol.offsets.get(remaining.id)!)).toBeGreaterThan(0);
  expect(run.ceres.Empire.Order(patrol.id)?.Duty).toBe(eDuty.Ambush);
  loseLeader(2);
  expect(run.ceres.Empire.Order(patrol.id)?.Duty).toBe(eDuty.Return);
});

it('stations both garrisons by their bases and keeps the detached Martian patrol clear', () => {
  const run = fullWatch(7);
  const pos = (id: number) => run.duel.encounter.ships.find(s => s.id === id)!.helm.s.pos;
  const range = (a: number,b: number) => Math.hypot(pos(a).x - pos(b).x, pos(a).y - pos(b).y);
  for (const [fleet, port] of [[run.republic, eCeresPort.Khiva], [run.command, eCeresPort.Crown]] as const) {
    const guard = fleet.groups.find(g => g.template === eGroupTemplate.Garrison)!;
    expect(guard.members).toHaveLength(2);
    for (const id of guard.members) expect(length(sub(pos(id), run.map.bases[port].pos))).toBeLessThan(CERES.stationRadius);
    expect(range(guard.leader, guard.members[1])).toBeLessThan(500);
  }
  const detached = run.republic.groups.find(g => g !== run.playerGroup && g.members.length === 1)!;
  expect(range(detached.leader, run.duel.player.id)).toBeGreaterThan(3000);
  const guard = run.republic.groups.find(g => g.template === eGroupTemplate.Garrison)!;
  expect(range(detached.leader, guard.leader)).toBeGreaterThan(3000);
});

it('keeps the patrol on its current leg until the wing finishes braking before a routine change of post', () => {
  const { run, group, leader, wings } = formation(2);
  const task = run.ceres.Empire.Order(group.id)!;
  expect(task.Offer.Voyage).toBeNull();
  const wing = wings[2];
  for (const s of [leader, wing]) {
    s.helm.s.pos = { ...task.Offer.Point };
    s.helm.s.vel = { x: 0, y: 1.9 };
  }
  for (let t = 1; t <= task.Watch; t++) task.Attend(t, true);
  run.ceres.Update(task.Watch + 1);
  expect(task.CanComplete).toBe(true);
  expect(run.ceres.Empire.Order(group.id)?.Id).toBe(task.Id);
  leader.helm.s.vel = { x: 0, y: 0 };
  run.ceres.Update(task.Watch + 2);
  expect(run.ceres.Empire.Order(group.id)?.Id).toBe(task.Id);
  wing.helm.s.vel = { x: 0, y: 0 };
  run.ceres.Update(task.Watch + 3);
  expect(run.ceres.Empire.Order(group.id)?.Id).not.toBe(task.Id);
});

function assertClear(hulls: readonly SpaceShip[], point: (ship: SpaceShip) => Vec2) {
  for (const [i, a] of hulls.entries()) for (const b of hulls.slice(i + 1)) {
    const gap = length(sub(point(a), point(b))) - a.Pds.Range - b.Pds.Range;
    expect(gap, a.blueprint.name + ' and ' + b.blueprint.name).toBeGreaterThanOrEqual(12 - 1e-6);
  }
}

it('separates the full firing zones at commissioning and on every assigned station', () => {
  for (const build of [createSectorRun, createCeresRun]) for (const seed of [7, 14, 29]) {
    const run = build(undefined, seed);
    for (const net of [run.command, run.republic]) for (const group of net.groups) {
      const ids = group.guarded === null ? group.members : [group.guarded, ...group.members];
      const ships = ids.map(id => run.duel.encounter.ships.find(s => s.id === id)!);
      assertClear(ships, ship => ship.helm.s.pos);
      assertClear(ships, ship => group.offsets.get(ship.id) ?? { x: 0, y: 0 });
    }
  }
});

it('fits a full six-ship reserve inside the yard without compressing its defensive spacing', () => {
  const run = createCeresRun(undefined, 19);
  const home = run.map.bases[eCeresPort.Crown].pos;
  const [reserve] = run.ceres.Moored(eSide.Red);
  expect(reserve).toHaveLength(6);
  for (const ship of reserve) expect(length(sub(ship.helm.s.pos, home))).toBeLessThan(CERES.stationRadius);
  assertClear(reserve, ship => ship.helm.s.pos);
});

it('keeps the same safe V through turns and does not move the ships to their new orders', () => {
  const { leader, wings, course, group } = exercise(SHIPS.herald, SHIPS.sentinel, SHIPS.swift, SHIPS.burevestnik);
  const ships = [leader, ...wings];
  const start = ships.map(s => ({ ...s.helm.s.pos }));
  assertClear(ships, ship => ship.helm.s.pos);
  for (const delta of [{ x: 1e5, y: 0 }, { x: -1e5, y: 0 }, { x: -1e5, y: 4e4 }]) {
    course(delta);
    assertClear(ships, ship => group.offsets.get(ship.id)!);
    expect(ships.map(s => s.helm.s.pos)).toEqual(start);
  }
});

it('allows for the first armed burst even when a launcher sails without its PDS', () => {
  const noPds = { ...SHIPS.trader, pds: PDS_SETS.none };
  const bare = { ...SHIPS.herald, pds: PDS_SETS.none };
  const step = (bp: ShipBlueprint) => {
    const rows = new Formation({ x: 0, y: 1 }, 1, [bp, noPds]);
    return length(rows.Offset(1));
  };
  // Every S2 fit uses the same 75 km field. Only the size changes clearance.
  expect(step(bare)).toBeGreaterThanOrEqual(75 + 75 + 12);
  expect(step({ ...bare, loadout: { sarh: 1, arm: 0 } })).toBe(step(bare));
  const smaller = step({ ...bare, tubeSize: SHIPS.burevestnik.tubeSize });
  expect(smaller).toBeGreaterThanOrEqual(50 + 50 + 12);
  expect(smaller).toBeLessThan(step(bare));
});

it.each([45, 90, 135, 180])('flies the %i degree pair turn clear of the leader', degrees => {
  const { leader, wings: [wing], course, tick, errors } = exercise(SHIPS.burevestnik, SHIPS.burevestnik);
  course({ x: 0, y: 150000 });
  for (let t = 0; t < 2500; t++) tick();
  const angle = degrees * Math.PI / 180;
  course({ x: -150000 * Math.sin(angle), y: 150000 * Math.cos(angle) });
  let closest = Infinity;
  for (let t = 0; t < 3500; t++) {
    tick();
    closest = Math.min(closest, length(sub(leader.helm.s.pos, wing.helm.s.pos)));
  }
  expect(closest).toBeGreaterThan(leader.Pds.Range + wing.Pds.Range);
  expect(errors()[0]).toBeLessThan(5);
});

it.each([60, -60, 89, 120])('keeps all stations clear in a %i degree mixed turn', degrees => {
  const { leader, wings, course, tick, errors } = exercise(SHIPS.herald, SHIPS.sentinel, SHIPS.swift, SHIPS.pike);
  const ships = [leader, ...wings];
  for (const ship of ships) {
    ship.helm.s.heading = Math.PI / 2;
    ship.helm.s.vel = { x: 0, y: 0 };
    ship.helm.s.propellant = ship.blueprint.propellant.capacity_t;
  }
  course({ x: 0, y: 150000 });
  for (let t = 0; t < 2500; t++) tick();
  const angle = degrees * Math.PI / 180;
  course({ x: -150000 * Math.sin(angle), y: 150000 * Math.cos(angle) });
  let gap = Infinity;
  for (let t = 0; t < 5200; t++) {
    tick();
    for (const [i, a] of ships.entries()) for (const b of ships.slice(i + 1)) {
      gap = Math.min(gap, length(sub(a.helm.s.pos, b.helm.s.pos)) - a.Pds.Range - b.Pds.Range);
    }
  }
  expect(gap).toBeGreaterThan(0);
  expect(Math.max(...errors())).toBeLessThan(5);
});

it.each([
  [0, 2500], [60, 2500], [90, 2500], [135, 2500], [-125, 2500],
  // Issue the next leg during departure while the wing is still reversing thrust.
  [110, 1000], [15, 1050],
])('keeps a cruiser group clear on a %i degree turn ordered at %i s and through braking', (degrees, orderedAt) => {
  const { leader, wings, course, errors } = exercise(SHIPS.herald, SHIPS.sentinel, SHIPS.sentinel, SHIPS.sentinel);
  const ships = [leader, ...wings];
  const pairs = ships.flatMap((a, i) => ships.slice(i + 1).map(b => [a, b]));
  for (const ship of ships) {
    ship.helm.s.heading = Math.PI / 2;
    ship.helm.s.vel = { x: 0, y: 0 };
    ship.helm.s.propellant = ship.blueprint.propellant.capacity_t;
  }
  let gap = Infinity;
  function fly(seconds: number) {
    for (let t = 0; t < seconds; t++) {
      tickGroup(ships, 1, CRUISE_DISTANCE_km);
      for (const [a, b] of pairs) gap = Math.min(gap, length(sub(a.helm.s.pos, b.helm.s.pos)) - a.Pds.Range - b.Pds.Range);
    }
  }
  const leg = 14500;
  let goal = course({ x: 0, y: leg });
  fly(orderedAt);
  if (degrees) {
    const angle = degrees * Math.PI / 180;
    goal = course({ x: -leg * Math.sin(angle), y: leg * Math.cos(angle) });
  }
  fly(12500);
  expect(gap).toBeGreaterThan(2);
  expect(length(sub(goal, leader.helm.s.pos))).toBeLessThan(5);
  expect(length(leader.helm.s.vel)).toBeLessThan(0.001);
  expect(Math.max(...errors())).toBeLessThan(5);
});

it('holds back a guide for slow-turning escorts and restores its pace on the next straight leg', () => {
  for (const quick of [true, false]) {
    const wing = quick ? SHIPS.swift : SHIPS.sentinel;
    const { leader, course } = exercise(SHIPS.herald, wing, wing);
    const along = { x: 0, y: 50000 };
    const across = { x: -50000, y: 0 };
    course(along);
    const normal = leader.helm.accelLimit;
    course(across);
    if (quick) expect(leader.helm.accelLimit).toBe(normal);
    else expect(leader.helm.accelLimit).toBeLessThan(normal);
    course(across);
    expect(leader.helm.accelLimit).toBe(normal);
  }
});
