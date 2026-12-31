import { WEAPON_TUNING } from '../src/sim/weapons/tuning';
import { expect, test, vi } from 'vitest';
import { advanceSectorFrame, createSectorRun } from '../src/game/sector';
import { eStreamPurpose } from '../src/sim/enums';
import { eCategory, eDefenceReason, eObjectKind } from '../src/sim/sensors/enums';
import { createEncounter } from '../src/sim/ship/encounter';
import { createSpaceShip, PlayerHelm } from '../src/sim/ship/spaceShip';
import { eSide } from '../src/sim/ship/enums';
import { shipView } from '../src/sim/ship/view';
import { eRoundEnd, eWeaponSignal } from '../src/sim/weapons/enums';
import { COMBAT_REPORT_LIMIT, reportCombat } from '../src/sim/weapons/reports/combatReport';
import { applyIntercept, defend } from '../src/sim/encounter/weaponPhases';
import { duel, placedRound } from './fixtures/weapons';
import { target } from './fixtures/defence';

test('a burst on chaff reaches the owner between frames even when the contact and CMS are gone', () => {
  const run = createSectorRun();
  const { player, encounter } = run.duel;
  player.Cms.SetSwitchedOff(true);
  const pos = { x: -50_000, y: -50_000 };
  const round = placedRound(encounter, player.id, pos, 0, { armed: true });
  encounter.environment.objects.push({ id: encounter.environment.nextId++, kind: eObjectKind.Chaff,
    pos: { x: pos.x + 3, y: pos.y }, vel: { x: 0, y: 0 }, rcs: 25, ir: 0, expires: 999, born: 0, initial: 1 });
  const signals = advanceSectorFrame(run, 4);
  expect(encounter.torpedoes).not.toContain(round);
  expect(signals).toHaveLength(1);
  expect(signals[0]).toMatchObject({
    sequence: 1, time: round.Outcome!.time, kind: eWeaponSignal.Flash, pos: round.Outcome!.pos,
    own: { weapon: 1, result: eRoundEnd.Burst }, damaged: false, defended: false,
  });
  expect(player.WeaponSignals).toHaveLength(0);
  expect(advanceSectorFrame(run, 0)).toEqual([]);
  expect(advanceSectorFrame(run, 1)).toEqual([]);
});

test('the launch and an immediate interception need no previously drawn round or report history', () => {
  const { player, raider, encounter } = duel();
  const at = { x: 40, y: 10 };
  player.Cms.SetSwitchedOff(true);
  const round = placedRound(encounter, player.id, at, 0, { completedAt: 1 });
  applyIntercept(encounter, raider.id, round, 1);
  applyIntercept(encounter, raider.id, round, 1);
  for (let n = 0; n <= COMBAT_REPORT_LIMIT; n++) reportCombat(encounter.combatReports, player.id, 1, { kind: 'power', state: player.power, from: player.power });
  expect(encounter.combatReports.get(player.id)?.some(e => e.kind === 'intercepted')).toBe(false);
  const signals = player.WeaponSignals;
  expect(Object.isFrozen(signals)).toBe(true);
  expect(Object.isFrozen(signals[0])).toBe(true);
  expect(signals).toHaveLength(1);
  expect(signals[0]).toMatchObject({ sequence: 1, time: 1, pos: at, own: { weapon: 1, result: eRoundEnd.Intercepted }, defended: false });
  expect(raider.WeaponSignals).toEqual([{ kind: eWeaponSignal.Flash, sequence: 1, time: 1,
    pos: at, own: null, damaged: false, defended: true }]);
  expect(shipView(player).weapons.signals).toBe(signals);
  expect(signals[0]).not.toHaveProperty('id');
  encounter.Step(1);
  expect(player.WeaponSignals).toHaveLength(0);
  expect(signals).toHaveLength(1);
});

test('two defenders receive their own onsets and a single physical credit with no automatic witness', () => {
  const vessels = [1, 2, 3].map(id => createSpaceShip(id, { side: id === 1 ? eSide.Red : eSide.Blue, hullNumber: id }, new PlayerHelm()));
  const [owner, a, b] = vessels;
  const world = createEncounter(29, vessels);
  placedRound(world, owner.id, { x: 40, y: 0 }, 0, { completedAt: 1 });
  b.Cms.Irst.SetSwitchedOff(true);
  for (const ship of [a, b]) {
    ship.helm.s.pos = { x: 0, y: 0 };
    vi.spyOn(ship.Cms, 'Defence', 'get').mockReturnValue([target(1), target(2, 30)]);
    world.streams.set(ship.id + ':' + eStreamPurpose.Weapons, () => 0);
  }
  defend(world, 1, 1);
  expect(a.WeaponSignals.map(s => s.kind)).toEqual([eWeaponSignal.Fire, eWeaponSignal.Flash]);
  expect(b.WeaponSignals.map(s => s.kind)).toEqual([eWeaponSignal.Fire]);
  expect(owner.WeaponSignals).toHaveLength(1);
  expect(a.Pds.Total).toBe(a.Pds.Capacity - 2);
  expect(b.Pds.Total).toBe(b.Pds.Capacity - 2);
  defend(world, 2, 1);
  expect(a.WeaponSignals).toHaveLength(2);
  expect(b.WeaponSignals).toHaveLength(1);
});

test('a false indication may send the ship its own loss and interception in one flash', () => {
  const { player, encounter } = duel();
  const round = placedRound(encounter, player.id, { x: 10, y: 10 }, 0, { completedAt: 1 });
  applyIntercept(encounter, player.id, round, 1);
  expect(player.WeaponSignals).toHaveLength(1);
  expect(player.WeaponSignals[0]).toMatchObject({ kind: eWeaponSignal.Flash, own: { result: eRoundEnd.Intercepted }, defended: true });
});

test('a bystander only locates a visible flash against one fresh ranged ordnance estimate', () => {
  const { player, raider, encounter } = duel();
  const witness = createSpaceShip(3, { side: eSide.Neutral, hullNumber: 33 }, new PlayerHelm());
  witness.helm.s.pos = { x: 0, y: 0 };
  encounter.Join(witness);
  const plots = vi.spyOn(witness.Cms, 'Defence', 'get');
  const show = () => {
    const round = placedRound(encounter, player.id, { x: 40, y: 0 }, 0, { completedAt: 1 });
    applyIntercept(encounter, raider.id, round, 1);
  };
  const observed = target(12, 39.9);
  for (const list of [[], [target(1, 40, { centre: null })], [target(1, 40, { measuredAt: null })],
    [target(1, 40, { measuredAt: 0, validUntil: 1 })], [target(1, 40, { reason: eDefenceReason.Stale })],
    [target(1, 40, { category: eCategory.Vessel })], [target(1, 40, { centre: { x: -40, y: 0 } })],
    [observed, target(2, 80)]]) {
    plots.mockReturnValue(list);
    show();
  }
  plots.mockReturnValue([observed]);
  witness.Cms.SetSwitchedOff(true);
  show();
  witness.Cms.SetSwitchedOff(false);
  witness.Cms.Irst.SetSwitchedOff(true);
  show();
  witness.Cms.Irst.SetSwitchedOff(false);
  encounter.environment.objects.push({ id: encounter.environment.nextId++, kind: eObjectKind.Asteroid,
    pos: { x: 20, y: 0 }, vel: { x: 0, y: 0 }, radius_km: 2, rcs: 1, ir: 1 });
  show();
  encounter.environment.objects.pop();
  expect(witness.WeaponSignals).toEqual([]);
  show();
  expect(witness.WeaponSignals).toEqual([{ kind: eWeaponSignal.Flash, sequence: 1, time: 1,
    pos: observed.centre, own: null, damaged: false, defended: false }]);
  expect(witness.Cms.Defence).toEqual([observed]);
  expect(encounter.combatReports.get(witness.id) ?? []).toEqual([]);
});

test('a clone retains its completed notices and advances the sequence independently', () => {
  const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 1 }, new PlayerHelm());
  const world = createEncounter(29, [ship]);
  const spent = placedRound(world, ship.id, { x: 40, y: 0 }, 0, { completedAt: 1 });
  applyIntercept(world, ship.id, spent, 1);
  const copy = world.Clone();
  const captain = copy.FindShip(ship.id)!;
  expect(captain.WeaponSignals).toEqual(ship.WeaponSignals);
  copy.Step(1);
  expect(ship.WeaponSignals).toHaveLength(1);
  expect(captain.WeaponSignals).toHaveLength(0);
  applyIntercept(copy, ship.id, placedRound(copy, ship.id, { x: 50, y: 0 }, 0, { completedAt: 2 }), 2);
  expect(captain.WeaponSignals[0].sequence).toBe(2);
  expect(ship.WeaponSignals[0].sequence).toBe(1);
});

test('fuel exhaustion can safe a weapon without creating a flash or a loss cue', () => {
  const { player, encounter } = duel();
  const round = placedRound(encounter, player.id, { x: -50_000, y: -50_000 }, 0, { type: 'cmd' });
  for (let i = 0; i < WEAPON_TUNING.lifetime.TTL_s + 2; i++) {
    encounter.Step(1);
    expect(player.WeaponSignals).toHaveLength(0);
  }
  expect(round.Outcome?.kind).toBe(eRoundEnd.Expired);
  expect(encounter.disarmed).toContain(round.id);
});

test('an independent observer gets a false bearing match at its own estimate without learning a kill', () => {
  const { player, raider, encounter } = duel();
  const witness = createSpaceShip(3, { side: eSide.Neutral, hullNumber: 55 }, new PlayerHelm());
  witness.helm.s.pos = { x: 0, y: 0 };
  encounter.Join(witness);
  vi.spyOn(witness.Cms, 'Defence', 'get').mockReturnValue([target(1, 68)]);
  const actual = placedRound(encounter, player.id, { x: 22, y: 0 }, 0, { completedAt: 1 });
  applyIntercept(encounter, raider.id, actual, 1);
  expect(witness.WeaponSignals[0]).toMatchObject({ pos: { x: 68, y: 0 }, own: null, defended: false, damaged: false });
  expect(shipView(witness).tracks).toHaveLength(0);
});
