import { expect, it } from 'vitest';
import { CeresCommand } from '../src/game/ceres/CeresCommand';
import { CeresMarket } from '../src/game/ceres/CeresMarket';
import { CeresChart } from '../src/game/ceres/CeresChart';
import { eDuty } from '../src/game/ceres/enums';
import { SHIPS } from '../src/sim/blueprints';
import { eSide } from '../src/sim/ship/enums';

function planning() {
  const chart = new CeresChart(4);
  const market = new CeresMarket(chart, 4);
  const command = new CeresCommand(eSide.Blue, chart, market);
  const member = { Id: 3, Rating: 90, Pos: { x: 0, y: 0 }, Project: SHIPS.burevestnik,
    Speed: 7.8, Fuel: 1, Detached: true, Recovering: false };
  return { command, member };
}

it('assigns a verified incident only to a group strong enough and forgets stale evidence', () => {
  const { command, member } = planning();
  // Within the distance a ship covers at cruise speed before the report goes stale.
  const reported = { x: 80_000, y: -60_000 };
  command.Sighting(7, 119, 4, reported, 180, 20);
  expect(command.Choose(member, 200).Duty).not.toBe(eDuty.Search);
  const strong = { ...member, Rating: 250 };
  expect(command.Choose(strong, 200).Duty).toBe(eDuty.Search);
  expect(command.Choose(strong, 200).Point).toEqual(reported);
  expect(command.Choose(strong, 90_000).Duty).not.toBe(eDuty.Search);
});

it('prefers an uncovered route when the first group is sufficient', () => {
  const { command, member } = planning();
  const initial = command.Choose(member, 0);
  command.Issue(member.Id, initial, 0, member.Rating);
  const other = command.Choose({ ...member, Id: 4 }, 0);
  expect([initial.Port, initial.Duty, initial.Voyage]).not.toEqual([other.Port, other.Duty, other.Voyage]);
});

it('concentrates units on valuable reports until the estimated local deficit is filled', () => {
  const { command, member } = planning();
  const point = { x: 90_000, y: 0 };
  command.Sighting(4, 120, 3, point, 170, 10);
  const lead = command.Choose({ ...member, Rating: 180 }, 50);
  expect(lead.Duty).toBe(eDuty.Search);
  // The lead group lost much of its strength before relief arrived.
  command.Issue(2, lead, 50, 85);
  const relief = command.Choose(member, 60);
  expect(relief.Duty).toBe(eDuty.Search);
  command.Issue(3, relief, 60, 90);
  const enough = command.Choose({ ...member, Id: 4 }, 70);
  expect(enough.Duty).not.toBe(eDuty.Search);
});

it('sends a depleted or orphaned group for service even during a crisis', () => {
  const { command, member } = planning();
  command.Sighting(1, 22, 3, { x: 0, y: 10 }, 25, 10);
  for (const group of [{ ...member, Fuel: 0.1 }, { ...member, Recovering: true }]) {
    expect(command.Choose(group, 100).Duty).toBe(eDuty.Return);
  }
});

it('reserves enough for the slowest member to reach a berth after another posting', () => {
  const { command, member } = planning();
  const group = { ...member, Pos: { x: 68000, y: 71000 }, Detached: false,
    Project: SHIPS.swift, Speed: 4.83, Fuel: 0.4, DeltaV: 18.46 };
  expect(command.Choose(group, 10_000).Duty).toBe(eDuty.Return);
  expect(command.Choose({ ...group, Fuel: 1, DeltaV: 35.25 }, 10_000).Duty).not.toBe(eDuty.Return);
});
