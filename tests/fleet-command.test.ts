// The commander (fleetCommand.ts) works at the macro level: it forms groups, gives each one
// general order and recalls whole groups; captains report up and act on the situation.
import { expect, test } from 'vitest';

import { AiCaptain, HUNTER_TUNING } from '../src/sim/ai/hunter';
import { COMMAND_TUNING, FleetCommand } from '../src/sim/ai/fleetCommand';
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

test('radar discipline: the leader searches for the group; the escort lights up once the leader is engaged', () => {
  const leader = captainShip(3);
  const wing = captainShip(4, { x: 60, y: 0 });
  const command = new FleetCommand(eSide.Red, { x: 90_000, y: 0 }, createRng(1));
  command.form([leader, wing], eGroupRole.Hunter, patrol(leader.helm.s.pos), [{ x: 0, y: 0 }, { x: 60, y: 0 }]);
  command.step([leader, wing], 0);
  for (const ship of [leader, wing]) ship.sensors.tracker.tracks = [enemy({ x: 20_000, y: 0 })];
  // The wing decides first: the leader is not yet engaged, so the wing stays dark.
  expect(radarOn(wing)).toBe(false);
  expect(radarOn(leader)).toBe(true);
  expect((leader.controller as AiCaptain).engaged).toBe(true);
  expect(radarOn(wing)).toBe(true);
});

test('a patrol group holds its area: its captains do not chase an enemy far outside it', () => {
  const leader = captainShip(3);
  const command = new FleetCommand(eSide.Red, { x: 90_000, y: 0 }, createRng(1));
  command.form([leader], eGroupRole.Patrol, { kind: 'patrol', route: [{ x: 1_000, y: 0 }, { x: -1_000, y: 0 }] });
  command.step([leader], 0);
  const captain = leader.controller as AiCaptain;
  leader.sensors.tracker.tracks = [enemy({ x: 1_000 + COMMAND_TUNING.holdMargin_km + 2_000, y: 0 })];
  radarOn(leader);
  expect(captain.engaged).toBe(false);
  leader.sensors.tracker.tracks = [enemy({ x: 2_500, y: 0 })];
  radarOn(leader);
  expect(captain.engaged).toBe(true);
});
