// The commander (fleetCommand.ts) works at the macro level: it forms groups, gives each one
// general order and recalls whole groups; captains report up and act on the situation.
import { expect, test } from 'vitest';

import { AiCaptain, HUNTER_TUNING, postPull } from '../src/sim/ai/hunter';
import { FleetCommand } from '../src/sim/ai/fleetCommand';
import { fleetProject } from '../src/sim/fleetBlueprints';
import { SIM_DT } from '../src/sim/clock';
import { createRng } from '../src/sim/rng';
import { createDefaultFlight } from '../src/sim/ship/flightState';
import { createSpaceShip, stockTorpedoes } from '../src/sim/ship/spaceShip';
import type { Track } from '../src/sim/sensors/tracker';
import { eNavy, eShipTypeCode, eSide, eUnitStatus, eFleetClass } from '../src/sim/ship/enums';
import { eGroupRole } from '../src/sim/ai/enums';
import { eTrackSource, eTrackStatus } from '../src/sim/sensors/enums';

function captainShip(id: number, pos = { x: 0, y: 0 }) {
  const flight = createDefaultFlight();
  flight.s.pos = { ...pos };
  return createSpaceShip(id, { side: eSide.Red, hullNumber: id }, flight, new AiCaptain([pos], 0, id));
}

const enemy = (pos: { x: number; y: number }): Track => ({
  createdAt: 0,
  number: 9, key: 1, status: eTrackStatus.Confirmed, sources: [eTrackSource.Radar], sourceSeen: {}, cov: { pp: 0.5, pv: 0, vv: 0 }, pos, vel: { x: 0, y: 0 },
  radial: 0, errAlong: 1, errCross: 1, bearing: 0, origin: { x: 0, y: 0 }, rangePlots: [], bearingPlots: [], lastRange: 0,
  lastBearing: 0, lastUpdate: 0, updates: 3, iff: { name: 'Kestrel', fleetClass: eFleetClass.Corvette, prefix: eShipTypeCode.FS, pennant: 'F11', side: eSide.Blue },
});

type Ship = ReturnType<typeof captainShip>;
const decide = (ships: Ship[]) => { for (const ship of ships) ship.controller.orders(ship, SIM_DT); };
const order = (ship: Ship) => (ship.controller as AiCaptain).currentOrder;
const patrol = (at: { x: number; y: number }) => ({ kind: 'patrol' as const, route: [at] });

test('a CONTACT from one captain sends a free hunter group to ATTACK; its escort keeps station', () => {
  const scout = captainShip(2);
  const leader = captainShip(3, { x: 20_000, y: 0 });
  const wing = captainShip(4, { x: 20_060, y: 0 });
  const command = new FleetCommand(eSide.Red, { x: 90_000, y: 0 }, createRng(1));
  command.form([scout], eGroupRole.Patrol, patrol(scout.helm.s.pos));
  const hunters = command.form([leader, wing], eGroupRole.Hunter, patrol(leader.helm.s.pos), [{ x: 0, y: 0 }, { x: 60, y: 0 }]);
  scout.sensors.tracker.tracks = [enemy({ x: 3_000, y: 0 })];
  decide([scout, leader, wing]);
  const reports = command.step([scout, leader, wing], 0);
  expect(reports.map(report => report.kind)).toContain('contact');
  expect(hunters.task).toEqual({ kind: 'attack', point: { x: 3_000, y: 0 } });
  expect(order(leader)).toBe('attack');
  expect(order(wing)).toBe('escort');
  expect(command.lastReport?.pos).toEqual({ x: 3_000, y: 0 });
});

test('a lost contact is reported LOST and a free hunter group goes to look where it was', () => {
  const scout = captainShip(2);
  const hunter = captainShip(3, { x: 20_000, y: 0 });
  const command = new FleetCommand(eSide.Red, { x: 90_000, y: 0 }, createRng(1));
  command.form([scout], eGroupRole.Patrol, patrol(scout.helm.s.pos));
  scout.sensors.tracker.tracks = [enemy({ x: 3_000, y: 0 })];
  decide([scout, hunter]);
  command.step([scout, hunter], 0);
  command.form([hunter], eGroupRole.Hunter, patrol(hunter.helm.s.pos));
  scout.sensors.tracker.tracks = [];
  for (let i = 0; i < 300; i++) decide([scout, hunter]);
  const reports = command.step([scout, hunter], 5);
  expect(reports.some(report => report.kind === 'lost')).toBe(true);
  expect(order(hunter)).toBe('recon');
});

test('WINCHESTER recalls the whole group; a lost leader is replaced by the next member with the group order', () => {
  const leader = captainShip(2, { x: 5_000, y: 0 });
  const wing = captainShip(3, { x: 5_060, y: 0 });
  const command = new FleetCommand(eSide.Red, { x: 90_000, y: 0 }, createRng(1));
  const group = command.form([leader, wing], eGroupRole.Hunter, { kind: 'attack', point: { x: 0, y: 0 } }, [{ x: 0, y: 0 }, { x: 60, y: 0 }]);
  leader.units.hull.structure.condition = { status: eUnitStatus.Destroyed, health: 0 };
  command.step([leader, wing], 0);
  expect(group.leader).toBe(wing.id);
  expect(order(wing)).toBe('attack');
  stockTorpedoes(wing, {});
  decide([wing]);
  command.step([leader, wing], 5);
  expect(group.recalled).toBe(true);
  expect(group.task).toMatchObject({ kind: 'patrol', route: [{ x: 90_000, y: 0 }] });
});

test('DAMAGE recalls a group by roulette: with half the hull lost, about half the time', () => {
  let recalled = 0;
  const runs = 400;
  for (let seed = 1; seed <= runs; seed++) {
    const ship = captainShip(2);
    const command = new FleetCommand(eSide.Red, { x: 90_000, y: 0 }, createRng(seed));
    const group = command.form([ship], eGroupRole.Hunter, patrol(ship.helm.s.pos));
    decide([ship]);
    ship.units.hull.structure.condition = { status: eUnitStatus.Damaged, health: 0.5 };
    for (let i = 0; i < 300; i++) decide([ship]);
    command.step([ship], 5);
    if (group.recalled) recalled++;
  }
  expect(recalled / runs).toBeGreaterThan(0.42);
  expect(recalled / runs).toBeLessThan(0.58);
});

const radarOn = (ship: Ship, dt = HUNTER_TUNING.decide_s) => ship.controller.orders(ship, dt).some(o => o.kind === 'radar' && o.on);

test('a formation-service type never forms a group alone; an independent type may', () => {
  const command = new FleetCommand(eSide.Red, { x: 90_000, y: 0 }, createRng(1));
  const swift = (id: number) => createSpaceShip(id, { side: eSide.Red, hullNumber: id, blueprint: fleetProject(eNavy.Royal, eFleetClass.Boat, 1) }, new AiCaptain([{ x: 0, y: 0 }], 0, id));
  expect(() => command.form([swift(2)], eGroupRole.Patrol, patrol({ x: 0, y: 0 }))).toThrow(RangeError);
  expect(command.form([swift(3), swift(4)], eGroupRole.Patrol, patrol({ x: 0, y: 0 })).members).toEqual([3, 4]);
  expect(command.form([captainShip(5)], eGroupRole.Hunter, patrol({ x: 0, y: 0 })).members).toEqual([5]);
});

test('radar discipline: a group leader always searches; the escort lights up once the leader is engaged', () => {
  const leader = captainShip(3);
  const wing = captainShip(4, { x: 60, y: 0 });
  const command = new FleetCommand(eSide.Red, { x: 90_000, y: 0 }, createRng(1));
  command.form([leader, wing], eGroupRole.Hunter, patrol(leader.helm.s.pos), [{ x: 0, y: 0 }, { x: 60, y: 0 }]);
  command.step([leader, wing], 0);
  // Nothing about: the leader searches all the same, the wing stays dark.
  expect(radarOn(leader)).toBe(true);
  expect(radarOn(wing)).toBe(false);
  for (const ship of [leader, wing]) ship.sensors.tracker.tracks = [enemy({ x: 20_000, y: 0 })];
  const captain = leader.controller as AiCaptain;
  // The leader goes out at the crew's pace (mean `reaction_s`); until then the wing stays dark.
  let decisions = 0;
  while (!captain.engaged && decisions < 2_000) {
    expect(radarOn(wing)).toBe(false);
    radarOn(leader);
    decisions++;
  }
  expect(captain.engaged).toBe(true);
  expect(radarOn(wing)).toBe(true);
});

test('a ship on its own lights its radar only while an enemy or an unknown is about', () => {
  const ship = captainShip(3);
  const command = new FleetCommand(eSide.Red, { x: 90_000, y: 0 }, createRng(1));
  command.form([ship], eGroupRole.Hunter, patrol(ship.helm.s.pos));
  command.step([ship], 0);
  expect(radarOn(ship)).toBe(false);
  ship.sensors.tracker.tracks = [enemy({ x: 20_000, y: 0 })];
  expect(radarOn(ship)).toBe(true);
});

// A patrol leader at the centre of its post (the route's circle, radius 1,000 km), one target held.
const POST_ROUTE = [{ x: 1_000, y: 0 }, { x: -1_000, y: 0 }];
const postCaptain = (seed: number, at = { x: 0, y: 0 }, reaction_s: number = HUNTER_TUNING.reaction_s) => {
  const flight = createDefaultFlight();
  flight.s.pos = { ...at };
  const ship = createSpaceShip(3, { side: eSide.Red, hullNumber: 3 }, flight, new AiCaptain([at], 0, seed, { reaction_s }));
  const command = new FleetCommand(eSide.Red, { x: 90_000, y: 0 }, createRng(seed));
  command.form([ship], eGroupRole.Patrol, { kind: 'patrol', route: POST_ROUTE });
  command.step([ship], 0);
  return ship;
};
const decisions = (s: number) => Math.round(s / HUNTER_TUNING.decide_s);

test.each([
  // [target's distance outside the post, km; seconds watched; crew's reaction, s]. The far case
  // takes a quick crew: the rate is the same law, and the trial stays short.
  [0, 600, HUNTER_TUNING.reaction_s],
  [12_000, 600, HUNTER_TUNING.reaction_s],
  [24_000, 720, 60],
])('the post pulls: a target %i km outside it draws the captain out at w/reaction_s', (outside, watched, reaction_s) => {
  const expected = 1 - Math.exp(-watched * Math.exp(-((outside / HUNTER_TUNING.fireRange_km) ** 2)) / reaction_s);
  expect(postPull({ center: { x: 0, y: 0 }, radius_km: 1_000 }, { x: 1_000 + outside, y: 0 })).toBeCloseTo(Math.exp(-((outside / HUNTER_TUNING.fireRange_km) ** 2)), 12);
  const runs = 300;
  let out = 0;
  for (let seed = 1; seed <= runs; seed++) {
    const ship = postCaptain(seed, undefined, reaction_s);
    ship.sensors.tracker.tracks = [enemy({ x: 1_000 + outside, y: 0 })];
    for (let i = 0; i < decisions(watched) && !(ship.controller as AiCaptain).engaged; i++) radarOn(ship);
    if ((ship.controller as AiCaptain).engaged) out++;
  }
  // Binomial spread over 300 runs is at most 0.03; 0.08 is well over two and a half of it.
  expect(Math.abs(out / runs - expected)).toBeLessThan(0.08);
});

test('a target far beyond a torpedo shot almost never draws the captain from its post; a LOCK on it does', () => {
  let out = 0;
  let locked = 0;
  for (let seed = 1; seed <= 100; seed++) {
    const free = postCaptain(seed);
    free.sensors.tracker.tracks = [enemy({ x: 37_000, y: 0 })];
    for (let i = 0; i < decisions(3_600) && !(free.controller as AiCaptain).engaged; i++) radarOn(free);
    if ((free.controller as AiCaptain).engaged) out++;
    // Under a LOCK the post's pull is gone: the crew's pace alone (10 min: 1 − e⁻² of the time).
    const fired = postCaptain(seed);
    fired.rwr.lock = true;
    fired.sensors.tracker.tracks = [enemy({ x: 37_000, y: 0 })];
    for (let i = 0; i < decisions(600) && !(fired.controller as AiCaptain).engaged; i++) radarOn(fired);
    if ((fired.controller as AiCaptain).engaged) locked++;
  }
  expect(out).toBeLessThanOrEqual(2);
  expect(locked / 100).toBeGreaterThan(0.75);
});

test('away from its post a captain breaks off at (1 − w(own))/dwell_s; at its post it never does', () => {
  const brokeOff = (at: { x: number; y: number }, seed: number) => {
    const ship = postCaptain(seed, at);
    // A target close by: the captain goes out to it.
    ship.sensors.tracker.tracks = [enemy({ x: at.x + 500, y: 0 })];
    const captain = ship.controller as AiCaptain;
    for (let i = 0; i < decisions(7_200) && !captain.engaged; i++) radarOn(ship);
    expect(captain.engaged).toBe(true);
    for (let i = 0; i < decisions(HUNTER_TUNING.dwell_s + 600); i++) {
      radarOn(ship);
      if (!captain.engaged) return true;
    }
    return false;
  };
  let far = 0;
  let home = 0;
  for (let seed = 1; seed <= 100; seed++) {
    // 12,000 km outside the post: a break-off about every 190 s once the dwell has passed.
    if (brokeOff({ x: 13_000, y: 0 }, seed)) far++;
    if (brokeOff({ x: 0, y: 0 }, seed)) home++;
  }
  expect(far / 100).toBeGreaterThan(0.85);
  expect(home).toBe(0);
});
