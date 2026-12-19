import { expect, it } from 'vitest';
import { Passage } from '../src/game/ceres/Passage';
import { Astrogation } from '../src/game/ceres/Astrogation';
import { eCeresPort, eCeresRequest, eDuty } from '../src/game/ceres/enums';
import { eShipLoss, eUnitStatus } from '../src/sim/ship/enums';
import { shipLost } from '../src/sim/ship/encounter';
import { ShipRating } from '../src/sim/ai/ShipRating';
import { createCeresRun, stepSectorRun } from '../src/game/sector';
import { CeresChart } from '../src/game/ceres/CeresChart';

it('hands a mark to NAV for confirmation without flying it, changing ship state or affecting the clock', () => {
  const run = createCeresRun(undefined, 7);
  const nav = new Astrogation(run);
  const player = run.duel.player;
  nav.SelectOrder();
  expect(nav.Selected.Point).toEqual(run.ceres.Current.Offer.Point);
  nav.Transfer();
  expect(nav.Pending?.Point).toEqual(run.ceres.Current.Offer.Point);
  expect(player.helm.orderKind).toBe('coast');
  expect(run.duel.encounter.timeTicks).toBe(0);
  expect(nav.Confirm()).toBe(true);
  expect(nav.Pending).toBeNull();
  expect(nav.Confirm()).toBe(false);
  stepSectorRun(run);
  expect(player.helm.orderKind).toBe('goTo');
  expect(player.helm.route?.points[0]).toEqual(run.ceres.Current.Offer.Point);
  expect(Math.hypot(player.helm.s.pos.x, player.helm.s.pos.y)).toBeLessThan(1);
});

it('will not silently fly an obsolete objective or commandeer an existing route on cancel', () => {
  const run = createCeresRun(undefined, 7);
  const nav = new Astrogation(run);
  nav.Transfer();
  run.ceres.Request(eCeresRequest.Retask);
  stepSectorRun(run);
  expect(nav.Confirm()).toBe(false);
  nav.SelectPoint({ x: 31, y: 42 });
  nav.Transfer();
  nav.Cancel();
  expect(nav.Pending).toBeNull();
  stepSectorRun(run);
  expect(run.duel.player.helm.orderKind).toBe('coast');
});

it('leads an orbital berth using the time-optimal passage estimate, without moving the chart', () => {
  const run = createCeresRun(undefined, 9);
  const nav = new Astrogation(run);
  const station = eCeresPort.Occator;
  const start = { ...run.map.bases[station].pos };
  nav.SelectPort(station);
  const mark = nav.Selected;
  expect(mark.Seconds).toBeGreaterThan(12_000);
  expect(mark.Seconds).toBeLessThan(25_000);
  const predicted = new CeresChart(9);
  predicted.Update(mark.Seconds);
  expect(mark.Point.x).toBeCloseTo(predicted.Map.bases[station].pos.x, 0);
  expect(mark.Point.y).toBeCloseTo(predicted.Map.bases[station].pos.y, 0);
  expect(run.map.bases[station].pos).toEqual(start);
});

it('checks each fitted unit locally. A failed terminal does not disable a working flight computer', () => {
  const run = createCeresRun(undefined, 9);
  const ship = run.duel.player;
  const nav = new Astrogation(run);
  ship.units.avionics.comms.ApplyFault(eUnitStatus.Failure, () => 300);
  expect(run.ceres.Connected).toBe(false);
  nav.Transfer();
  expect(nav.CanConfirm).toBe(true);
  const prior = ShipRating.Available(ship);
  ship.units.avionics.irst.ApplyFault(eUnitStatus.Failure, () => 300);
  expect(ShipRating.Available(ship)).toBeLessThan(prior);
  ship.units.flight.computer.ApplyFault(eUnitStatus.Failure, () => 300);
  expect(nav.CanConfirm).toBe(false);
  expect(nav.Confirm()).toBe(false);
  expect(ShipRating.Available(ship)).toBe(0);
});

it('shows a low reserve on long manual legs and prices them at the level ceiling', () => {
  const run = createCeresRun(undefined, 7);
  const astro = new Astrogation(run);
  expect(astro.Selected.Short).toBe(false);
  run.duel.player.helm.s.propellant *= 0.05;
  astro.SelectPort(eCeresPort.Crown);
  expect(astro.Selected.Short).toBe(true);
  astro.Transfer();
  expect(astro.CanConfirm).toBe(true);
  // A capped rest-to-rest leg accelerates to the ceiling and brakes from it.
  expect(astro.Pending?.DeltaV).toBeCloseTo(2 * Passage.Ceiling, 1);
});

it('keeps a selected sailing distinct from an arbitrary chart position after settlement', () => {
  const run = createCeresRun(undefined, 7);
  const nav = new Astrogation(run);
  const trip = run.ceres.Sailings[1];
  expect(nav.SelectSailing(trip.Id)).toBe(true);
  expect(nav.Selected.Point).toEqual(trip.Crossing);
  nav.Transfer();
  run.ceres.Market.Lose(trip.Id);
  expect(nav.Pending?.Stale).toBe(true);
  expect(nav.Confirm()).toBe(false);
  expect(nav.SelectSailing(trip.Id)).toBe(false);
  nav.SelectPoint(trip.Crossing);
  nav.Transfer();
  expect(nav.Confirm()).toBe(true);
});

it('lets the navigator plot an allied post without accepting its commission or tracking a ship', () => {
  const run = createCeresRun(undefined, 7);
  const nav = new Astrogation(run);
  const mine = run.ceres.Current;
  const other = run.ceres.AlliedOrders[0];
  expect(nav.SelectPost(other.Id)).toBe(true);
  const mark = nav.Selected;
  expect(mark.Point).toEqual(other.Offer.Point);
  expect(mark.Label).toContain(other.Title);
  const group = run.imperial.groups.find(g => g.id === other.Group)!;
  const leader = run.duel.encounter.ships.find(s => s.id === group.leader)!;
  expect(mark.Label).toContain(leader.identity.pennant);
  const patrol = run.ceres.AlliedOrders.find(o => o.Duty === eDuty.Patrol)!;
  expect(patrol.Unit).toEqual({ Call: expect.stringMatching(/^F\d+$/), Roster: '1 FS' });
  expect(nav.SelectPost(patrol.Id)).toBe(true);
  expect(nav.Selected.Label).toContain(patrol.Unit!.Call);
  expect(nav.Selected.Label).toContain('1 FS');
  expect(nav.SelectPost(other.Id)).toBe(true);
  nav.Transfer();
  expect(nav.CanConfirm).toBe(true);
  run.ceres.Imperial.Close(other.Group, 10, false);
  expect(nav.CanConfirm).toBe(false);
  expect(run.ceres.Current).toBe(mine);
  expect(run.duel.playerHelm.orders()).toHaveLength(0);
});

it('blocks a pending draft while the ship is lost and leaves no command in the helm queue', () => {
  const run = createCeresRun(undefined, 7);
  const nav = new Astrogation(run);
  nav.Transfer();
  shipLost(run.duel.encounter, run.duel.player, eShipLoss.Derelict, 0);
  expect(nav.Confirm()).toBe(false);
  expect(run.duel.playerHelm.orders()).toHaveLength(0);
});
