import { expect, test, vi } from 'vitest';
import { eStreamPurpose } from '../src/sim/enums';
import { eSide } from '../src/sim/ship/enums';
import { eStandardIdentity, eDefenceReason } from '../src/sim/sensors/enums';
import { createSpaceShip, PlayerHelm } from '../src/sim/ship/spaceShip';
import { createEncounter } from '../src/sim/ship/encounter';
import { shipView } from '../src/sim/ship/view';
import { DefencePattern } from '../src/sim/encounter/DefencePattern';
import { defend } from '../src/sim/encounter/weaponPhases';
import { duel, placedRound } from './fixtures/weapons';
import { inbound, target, twinDefence, watchApproach } from './fixtures/defence';

test('the pattern checks reach and angular radius inclusively, then minimises offset and breaks ties by round ID', () => {
  const at = (id: number, x: number) => ({ id, pos: { x, y: 0 } });
  const spread = Math.atan(1 / 79) * 180 / Math.PI;
  const pattern = new DefencePattern(at(0, 0).pos, at(0, 79).pos, { range_km: 80, patternSpread_deg: spread });
  expect(pattern.Radius).toBeCloseTo(1, 12);
  const a = at(80, 78), b = at(79, 80), c = at(90, 79.2);
  expect(pattern.Resolve([a, b])).toBe(b);
  expect(pattern.Resolve([b, a])).toBe(b);
  expect(pattern.Resolve([b, c, a])).toBe(c);
  expect(pattern.Resolve([at(1, 77.99), at(2, 80.01)])).toBeNull();
  const edge = new DefencePattern(at(0, 0).pos, at(0, 80).pos, { range_km: 80, patternSpread_deg: spread });
  expect(edge.Resolve([at(1, 80.01)])).toBeNull();
  // CIWS cone radius scales linearly with engagement range: 1.5° at 120 km covers > 3 km.
  expect(DefencePattern.Radius_km(at(0, 0).pos, at(0, 40).pos, 1.5)).toBeCloseTo(40 * Math.tan(1.5 * Math.PI / 180), 9);
  expect(DefencePattern.Radius_km(at(0, 0).pos, at(0, 120).pos, 1.5)).toBeGreaterThan(3);
});

test('the very same false plot costs the same fire in an empty world and over a friendly crossing', () => {
  const plot = target(7);
  const run = (x: number | null) => {
    const { player, encounter } = duel();
    player.helm.s.pos = { x: 0, y: 0 };
    vi.spyOn(player.Cms, 'Defence', 'get').mockReturnValue([plot]);
    const round = x === null ? null : placedRound(encounter, player.id, { x, y: 0 }, 0, { completedAt: 1 });
    const draw = vi.fn(() => 0);
    encounter.streams.set(player.id + ':' + eStreamPurpose.Weapons, draw);
    defend(encounter, 1, 1);
    expect(draw).toHaveBeenCalledTimes(2);
    expect(player.Pds.Total).toBe(player.Pds.Capacity - 2);
    expect(encounter.intercepts).toHaveLength(x === 40 ? 1 : 0);
    if (x === 40) expect(encounter.intercepts[0]).toMatchObject({ id: round!.id, ownerId: player.id, defender: player.id });
    return player.Pds.Engagement;
  };
  const empty = run(null);
  expect(run(40)).toEqual(empty);
  expect(run(60)).toEqual(empty);
});

test('a recognised friendly and an expired local sample cannot debit a magazine', () => {
  const { player } = duel();
  const none = () => { throw new Error('No fire expected'); };
  expect(player.Pds.Update(1, 1, [target(7, 22, { identity: eStandardIdentity.Friend, reason: eDefenceReason.Friendly })], none)).toHaveLength(0);
  expect(player.Pds.Update(4, 1, [target(8)], none)).toHaveLength(0);
  expect(player.Pds.Total).toBe(player.Pds.Capacity);
});

test.each([false, true])('two committed successes pay twice, remove once and never retarget (reverse %s)', reverse => {
  const ships = [1, 2, 3].map(id => createSpaceShip(id, { side: id === 1 ? eSide.Red : eSide.Blue, hullNumber: id },
    new PlayerHelm()));
  const [owner, first, second] = ships;
  const world = createEncounter(2, reverse ? [...ships].reverse() : ships);
  const hit = placedRound(world, owner.id, { x: 40, y: 0 }, 0, { completedAt: 1 });
  const survivor = placedRound(world, owner.id, { x: 40.1, y: 0 }, 0, { launchNumber: 2, completedAt: 1 });
  for (const ship of [first, second]) {
    ship.helm.s.pos = { x: 0, y: 0 };
    vi.spyOn(ship.Cms, 'Defence', 'get').mockReturnValue([target(ship.id + 12)]);
    world.streams.set(ship.id + ':' + eStreamPurpose.Weapons, () => {
      expect(world.torpedoes).toHaveLength(2);
      return 0;
    });
  }
  defend(world, 1, 1);
  expect(world.intercepts).toHaveLength(1);
  expect(world.intercepts[0]).toMatchObject({ id: hit.id, defender: first.id });
  expect(world.torpedoes).toEqual([survivor]);
  for (const ship of [first, second]) expect(ship.Pds.Total).toBe(ship.Pds.Capacity - 2);
  expect(world.combatReports.get(first.id)?.filter(r => r.kind === 'defence')).toHaveLength(1);
  expect(world.combatReports.get(second.id) ?? []).toHaveLength(0);
  expect(world.combatReports.get(owner.id)?.filter(r => r.kind === 'intercepted')).toHaveLength(1);
});

test.each([1, 1 / 60])('ordinary inbound echoes reach PDS and the bridge together with dt=%s', dt => {
  const { raider, player, encounter } = duel();
  watchApproach(raider);
  const shot = inbound(encounter, raider, player);
  encounter.streams.set(raider.id + ':' + eStreamPurpose.Weapons, () => 0);
  for (let i = 1; i <= 5 / dt; i++) {
    encounter.Step(dt);
    if (!raider.Pds.Firing) continue;
    // One look a second at this step, and the second one tells what it is.
    if (dt === 1) expect(i).toBe(2);
    const picture = raider.PublishPicture(i * dt);
    const plots = picture.DefenceContacts.filter(t => t.reason === eDefenceReason.Inbound);
    expect(plots).toHaveLength(1);
    expect(plots[0].reference).not.toBe(shot.id);
    expect(raider.Pds.Engagement?.Nearest).toBe(plots[0]);
    expect(shipView(raider).defenceContacts).toBe(picture.DefenceContacts);
    if (!plots[0].number) expect(picture.PreliminaryPlots).toContain(plots[0]);
    expect(encounter.intercepts[0]?.id).toBe(shot.id);
    return;
  }
  throw new Error('No firing attempt against the measured approach');
});

test.each([false, true])('a powered defence waits for a fresh classified inbound after CMS recovery (IRST %s)', infrared => {
  const { raider, player, encounter } = duel();
  watchApproach(raider);
  if (!infrared) raider.Cms.Irst.SetSwitchedOff(true);
  // The first visit measures range. The second supplies enough evidence of ordnance.
  raider.Cms.Controls.phase = 0.1;
  inbound(encounter, raider, player, 66, 1);
  const draw = vi.fn(() => .99);
  encounter.streams.set(raider.id + ':' + eStreamPurpose.Weapons, draw);
  encounter.Step(1);
  expect(raider.Cms.Defence).toContainEqual(expect.objectContaining({ measuredAt: 1, reason: eDefenceReason.Unclassified }));
  expect(draw).not.toHaveBeenCalled();
  encounter.Step(1);
  expect(draw).toHaveBeenCalledTimes(2);
  expect(raider.Pds.Engagement?.Nearest.measuredAt).toBe(2);
  raider.Cms.SetSwitchedOff(true);
  encounter.Step(1);
  expect(raider.Cms.Defence).toEqual([]);
  raider.ApplyOrder({ kind: 'radar', on: false });
  raider.Cms.SetSwitchedOff(false);
  encounter.Step(1);
  expect(draw).toHaveBeenCalledTimes(2);
  raider.ApplyOrder({ kind: 'radar', on: true });
  // The first echo after the outage is measured afresh. The preliminary plot may authorise defence until the new run completes.
  encounter.Step(1);
  expect(raider.Cms.Defence).toContainEqual(expect.objectContaining({ measuredAt: 5, number: null }));
  let attempts = draw.mock.calls.length;
  for (const second of [6, 7]) {
    encounter.Step(1);
    const plot = raider.Cms.Defence.find(row => row.measuredAt === second);
    expect(plot).toBeDefined();
    if (second === 6) expect(plot?.number).toBeNull();
    else expect(plot?.number).toBeGreaterThan(0);
    expect(plot?.reason).toBe(eDefenceReason.Inbound);
    attempts += 2;
    expect(raider.Pds.Engagement?.Nearest.measuredAt).toBe(second);
    expect(draw).toHaveBeenCalledTimes(attempts);
  }
});

test.each([false, true])('two real observers can both commit and claim only one intercept (reversed %s)', reverse => {
  const { player, raider, world, defenders, round } = twinDefence(reverse);
  // The first look does not tell what it is.
  world.Step(1);
  for (const ship of defenders) expect(ship.Pds.Total).toBe(ship.Pds.Capacity);
  world.Step(1);
  expect(world.torpedoes).toEqual([round]);
  for (const ship of defenders) expect(ship.Pds.Total).toBe(ship.Pds.Capacity - 2);
  world.Step(1);
  expect(world.intercepts).toHaveLength(1);
  expect(world.intercepts[0]).toMatchObject({ id: round.id, defender: raider.id, time: 3 });
  expect(world.torpedoes).toHaveLength(0);
  for (const ship of defenders) {
    const log = ship.Pds.Engagement!;
    expect(log.Paid_s).toBeCloseTo(4);
    expect(ship.Pds.Total).toBe(ship.Pds.Capacity - 4);
    expect(log.Nearest.reason).toBe(eDefenceReason.Inbound);
    const { x, y } = log.Nearest.centre;
    expect(Math.hypot(x - round.pos.x, y - round.pos.y)).toBeLessThan(DefencePattern.Radius_km(ship.helm.s.pos, log.Nearest.centre, ship.Pds.spec.set.patternSpread_deg));
  }
  expect(world.combatReports.get(player.id)?.filter(r => r.kind === 'intercepted')).toHaveLength(1);
  expect(defenders.flatMap(s => world.combatReports.get(s.id) ?? []).filter(r => r.kind === 'defence')).toHaveLength(1);
});
