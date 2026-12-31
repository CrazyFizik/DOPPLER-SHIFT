import { expect, test } from 'vitest';
import { eUnitStatus, eSide } from '../src/sim/ship/enums';
import { createSpaceShip, PlayerHelm } from '../src/sim/ship/spaceShip';
import { eStreamPurpose } from '../src/sim/enums';
import { applyIntercept } from '../src/sim/encounter/weaponPhases';
import { inbound, target, watchApproach } from './fixtures/defence';
import { PDS_SETS } from '../src/sim/weapons/catalog/pdsBlueprints';
import { PointDefence } from '../src/sim/weapons/defence/PointDefence';
import { sharpen } from './fixtures/radar';
import { duel, placedRound } from './fixtures/weapons';

const noDraw = (): never => { throw new Error('Unpaid shot'); };

test('the installed defence spends each ready mount in TTI, range and reference order, doubling up round-robin', () => {
  const { player } = duel();
  const pds = player.Pds;
  expect(pds).toBeInstanceOf(PointDefence);
  expect(player.units.weapons.pds).toBe(pds);
  const before = pds.Total;
  const draws = [0.99, 0];
  const targets = [target(4, 65), target(3), target(1), target(1), target(2, pds.Range + 1)];
  const attempts = pds.Update(1, 1, targets, () => draws.shift()!);
  expect(attempts.map(a => [a.mount, a.target.reference, a.paid, a.success])).toEqual([[0, 1, 1, false], [1, 3, 1, true]]);
  expect(draws).toEqual([]);
  expect(pds.Total).toBe(before - 2);
  expect(targets[0].reference).toBe(4);
  const single = pds.Update(2, 1, [target(17, pds.Range)], () => 0);
  expect(single.map(a => [a.mount, a.target.reference])).toEqual([[0, 17], [1, 17]]);
});

test('empty mounts share a deadline and the first takes the last partial reserve at equality', () => {
  const { player } = duel();
  const pds = player.Pds;
  const empty = { ammo_s: 0, reloadUntil: 0 };
  pds.RestoreLoad({ reserve_s: 3, mounts: [empty, empty] });
  pds.Update(10, 1, [], noDraw);
  const due = 10 + pds.spec.set.reload_s;
  expect(pds.State.mounts.map(m => m.reloadUntil)).toEqual([due, due]);
  expect(pds.Reserve).toBe(3);
  const snapshot = pds.State;
  const branch = pds.copy();
  expect(branch.State).toEqual(snapshot);
  expect(branch.State.mounts[0]).not.toBe(snapshot.mounts[0]);
  expect(Object.isFrozen(snapshot.mounts[0])).toBe(true);
  pds.Update(due - 1, 1, [], noDraw);
  expect(pds.Loaded).toBe(0);
  pds.Update(due, 1, [], noDraw);
  expect(pds.State).toEqual({ reserve_s: 0, mounts: [{ ammo_s: 3, reloadUntil: 0 }, empty] });
  expect(branch.State).toEqual(snapshot);
  expect(branch.Supply(1.5)).toBe(1.5);
  expect(branch.State).toEqual({ reserve_s: 0, mounts: [{ ammo_s: 4.5, reloadUntil: 0 }, empty] });
  expect(branch.Supply(2 * branch.Capacity)).toBe(branch.Capacity - 4.5);
  expect(branch.Total).toBe(branch.Capacity);
  expect(branch.Supply(1)).toBe(0);
});

test('an absent, failed, disabled or unpowered group takes no draw even with stores', () => {
  const pds = duel().player.Pds;
  const absent = new PointDefence({ ...pds.spec, fitted: false, set: { ...pds.spec.set, mounts: 0, reserve_s: 0 } });
  expect(absent.Capacity).toBe(0);
  expect(absent.Update(1, 1, [target(2)], noDraw)).toHaveLength(0);
  const full = pds.State;
  pds.powered = false;
  expect(pds.Update(1, 1, [target(1)], noDraw)).toHaveLength(0);
  pds.powered = true;
  pds.SetSwitchedOff(true);
  expect(pds.Update(2, 1, [target(1)], noDraw)).toHaveLength(0);
  pds.SetSwitchedOff(false);
  pds.ApplyFault(60);
  expect(pds.Update(3, 1, [target(1)], noDraw)).toHaveLength(0);
  expect(pds.State).toEqual(full);
  expect(pds.copy().repair_s).toBe(60);
});

test('a fractional last magazine charges and samples only its paid fraction', () => {
  const pds = duel().player.Pds;
  pds.Issue(.25);
  const draw = 1 - Math.exp(-pds.spec.set.killRate_s * .5);
  expect(pds.Update(1, 1, [target(1)], () => draw)).toMatchObject([{ mount: 0, paid: .25, success: false }]);
  expect(pds.Total).toBe(0);
  expect(pds.Update(2, 1, [target(1)], noDraw)).toHaveLength(0);
  expect(() => pds.Update(2, -1, [], noDraw)).toThrow();
  expect(() => pds.Issue(-1)).toThrow();
  expect(() => pds.RestoreLoad({ reserve_s: 0, mounts: [] })).toThrow();
  expect(pds.Total).toBe(0);
});

test.each([[1, 20], [60, 20], [60, 10], [60, 5], [60, .25]])('exhaustion at %s Hz leaves no phantom shot after %s s', (rate, duration) => {
  const pds = duel().player.Pds;
  pds.Issue(duration);
  const dt = 1 / rate;
  let paid = 0;
  let draws = 0;
  for (let i = 1; i <= duration * rate; i++) {
    const now = i / rate;
    const [shot] = pds.Update(now, dt, [target(1, 20, { measuredAt: now, validUntil: now + 1 })], () => { draws++; return .99; });
    paid += shot.paid;
  }
  expect(paid).toBeCloseTo(duration, 9);
  expect(draws).toBe(duration * rate);
  expect(pds.Total).toBe(0);
  expect(pds.Update(duration + dt, dt, [target(1, 20, { measuredAt: duration, validUntil: duration + 1 })], noDraw)).toHaveLength(0);
  expect(pds.Firing).toBe(false);
});

test('two defences can pay against a survivor but a terminal round can never be credited twice', () => {
  const { player, raider, encounter } = duel();
  const escort = createSpaceShip(3, { side: eSide.Red, hullNumber: 31 }, new PlayerHelm());
  encounter.Join(escort);
  escort.helm.s.pos = { ...raider.helm.s.pos };
  escort.ApplyOrder({ kind: 'channel', channel: 1 });
  watchApproach(raider);
  watchApproach(escort);
  // Start just past the line of approach, with one visit in each second.
  for (const ship of [raider, escort])
  {
    sharpen(ship);
    ship.Cms.Controls.phase = 0.1;
  }
  const round = inbound(encounter, raider, player);
  encounter.streams.set(`${raider.id}:${eStreamPurpose.Weapons}`, () => .99);
  encounter.streams.set(`${escort.id}:${eStreamPurpose.Weapons}`, () => 0);
  encounter.Step(1);
  for (const ship of [raider, escort]) expect(ship.Pds.Total).toBe(ship.Pds.Capacity);
  // The raider's mounts miss by their draws and the escort's hit. Both ships have spent both ready mounts for the same second.
  encounter.Step(1);
  for (const ship of [raider, escort]) expect(ship.Pds.Total).toBe(ship.Pds.Capacity - 2);
  expect(encounter.torpedoes).toHaveLength(0);
  applyIntercept(encounter, raider.id, round, 2);
  expect(encounter.intercepts).toEqual([{ id: round.id, ownerId: player.id, defender: escort.id, time: 2, pos: round.pos }]);
});

test('a burst disabling a mount takes effect before same-interval defensive fire', () => {
  const { encounter, player, raider } = duel();
  const { pos, vel } = player.helm.s;
  player.helm.s.heading = 0;
  player.units.hull.structure.SetIntegrityFraction(.8);
  const attack = placedRound(encounter, raider.id, { x: pos.x - 3.5, y: pos.y + 4 }, 0,
    { armed: true, vel: { x: vel.x + 7, y: vel.y } });
  watchApproach(player);
  const next = inbound(encounter, player, raider, 64);
  encounter.streams.set(`${player.id}:${eStreamPurpose.Damage}`, () => 0);
  encounter.streams.set(`${player.id}:${eStreamPurpose.Weapons}`, noDraw);
  encounter.Step(1);
  expect(attack.Outcome?.kind).toBe('burst');
  expect(player.Destroyed).toBe(false);
  expect(player.Pds.status).toBe(eUnitStatus.Failure);
  expect(player.Pds.Total).toBe(player.Pds.Capacity);
  expect(encounter.torpedoes).toEqual([next]);
});

test('the fitted project sets inclusive opening range without lending a mount to an unarmed hull', () => {
  const spec = duel().player.Pds.spec;
  const limits = { civilian: 80, boat: 80, corvette: 120, frigate: 120, destroyer: 120, cruiser: 160, battlecruiser: 160, none: 0 };
  for (const id of Object.keys(limits) as (keyof typeof limits)[]) {
    const pds = new PointDefence({ ...spec, set: PDS_SETS[id] });
    const edge = limits[id];
    const expected = edge ? pds.spec.set.mounts : 0;
    const before = pds.Total;
    expect(pds.Update(1, 1, [target(1, edge + 0.001)], noDraw), id).toHaveLength(0);
    expect(pds.Update(2, 1, [target(1, edge)], () => 0), id).toHaveLength(expected);
    expect(pds.Total, id).toBe(before - expected);
  }
});

test('mounts prioritise shortest time-to-impact over raw range and split round-robin across threats', () => {
  const spec = duel().player.Pds.spec;
  const slowClose = target(1, 40, { radial: -2 }); // TTI = 20 s
  const fastFar = target(2, 80, { radial: -8 });   // TTI = 10 s
  const civilian = new PointDefence({ ...spec, set: PDS_SETS.civilian });
  expect(civilian.Update(1, 1, [slowClose, fastFar], () => 0).map(a => a.target.reference)).toEqual([2]);
  const cruiser = new PointDefence({ ...spec, set: PDS_SETS.cruiser });
  const assigned = cruiser.Update(1, 1, [slowClose, fastFar], () => 0);
  expect(assigned).toHaveLength(PDS_SETS.cruiser.mounts);
  expect(assigned.map(a => a.target.reference)).toEqual([2, 1, 2, 1, 2, 1, 2, 1]);
});

test('a corvette can spend both magazines on two false returns before the next wave', () => {
  const pds = duel().player.Pds;
  const interval = pds.spec.set.reload_s;
  const wave = (t: number, range: number) => [1, 2].map(id =>
    target(id, range, { measuredAt: t, validUntil: t + 1 }));
  for (let t = 1; t <= 20; t++) {
    expect(pds.Update(t, 1, wave(t, 126 - 6 * t), () => .999)).toHaveLength(2);
  }
  expect(pds.Loaded).toBe(0);
  const reserve = pds.Reserve;
  const next = 21 + interval; // The service pass after the last shot starts the timer.
  for (let t = 21; t < next; t++) {
    expect(pds.Update(t, 1, t === 50 ? wave(t, 72) : [], noDraw)).toHaveLength(0);
  }
  expect(pds.Update(next, 1, wave(next, 72), () => 0)).toHaveLength(2);
  expect(pds.Reserve).toBe(reserve - 40);
  expect(pds.Loaded).toBe(38);
});
