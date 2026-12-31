import { expect, test } from 'vitest';
import { combatFeedback } from '../../../src/game/combatFeedback';
import { applyIntercept } from '../../../src/sim/encounter/weaponPhases';
import { eRoundEnd } from '../../../src/sim/weapons/enums';
import { duel, placedRound, resumeRound } from '../../fixtures/weapons';

function scene() {
  const { player, raider, encounter } = duel(8000);
  for (const ship of [player, raider]) {
    ship.Pds.Issue(0);
    ship.helm.s.vel = { x: 0, y: 0 };
  }
  player.helm.s.pos = { x: 0, y: 0 };
  raider.helm.s.pos = { x: 8000, y: 0 };
  function round(owner: number, x: number, vx: number, y = 0, armed = true, launchNumber = 1) {
    return placedRound(encounter, owner, { x, y }, 0, {
      type: 'cmd', vel: { x: vx, y: 0 }, armed, launchNumber,
    });
  }
  return { player, raider, encounter, round };
}

test.each([1, 1 / 60])('two armed flights cross both rims and burst together before a later hull hit at %s s', dt => {
  const { player, raider, encounter, round } = scene();
  const a = round(player.id, 85, 20);
  const b = round(raider.id, 250, -300);
  for (let i = 0; i < Math.round(1 / dt); i++) encounter.Step(dt);
  expect(encounter.torpedoes).toHaveLength(0);
  expect(encounter.detonations.map(d => d.id)).toEqual([a.id, b.id]);
  for (const r of [a, b]) {
    expect(r.Outcome?.time).toBeCloseTo(0.5, 10);
    expect(r.Outcome?.kind).toBe(eRoundEnd.Burst);
  }
  expect(a.pos.x).toBeCloseTo(95);
  expect(b.pos.x).toBeCloseTo(100);
  expect(player.lastHit).toBeNull();
  expect(encounter.intercepts).toHaveLength(0);
  expect(combatFeedback(encounter, player.id).filter(e => e.weapon === 1).map(e => e.text)).toEqual(['W01 HIT']);
});

test('a SAFE follower can be destroyed by a friendly field without triggering its own charge or scoring a PDS kill', () => {
  const { player, encounter, round } = scene();
  const armed = round(player.id, 55, -20);
  const follower = round(player.id, 40, 5, 0, false, 2);
  encounter.Step(1);
  expect(armed.Outcome?.kind).toBe(eRoundEnd.Burst);
  expect(follower.Outcome?.kind).toBe(eRoundEnd.Intercepted);
  expect(follower.armed).toBe(false);
  expect(follower.Outcome?.time).toBeCloseTo(0.4);
  expect(follower.pos.x).toBeCloseTo(42);
  expect(encounter.detonations).toHaveLength(1);
  expect(encounter.intercepts).toMatchObject([{ id: follower.id, defender: null }]);
  expect(player.lastHit).toBeTruthy();
  const calls = combatFeedback(encounter, player.id).map(e => e.text);
  expect(calls).toContain('W02 SHOT DOWN');
  expect(calls).not.toContain('PD KILL');
});

test('two unarmed rounds can pass during separation without a retrospective detonation', () => {
  const { player, encounter, round } = scene();
  const a = round(player.id, 1, 100, 0, false);
  const b = round(player.id, 31, 0, 0, false, 2);
  encounter.Step(1);
  expect(a.armed).toBe(true);
  expect(b.armed).toBe(false);
  expect(encounter.torpedoes).toHaveLength(2);
  expect(encounter.detonations).toHaveLength(0);
});

test('a close parallel pass outside the core survives', () => {
  const { player, raider, encounter, round } = scene();
  round(player.id, 1000, 11);
  round(raider.id, 1000, 11, 5.001);
  encounter.Step(1);
  expect(encounter.torpedoes).toHaveLength(2);
});

test('an earlier crossing removes a later trigger, leaving the third flight to meet the hull', () => {
  const { player, raider, encounter, round } = scene();
  const a = round(player.id, 501, 100);
  const b = round(raider.id, 526, -100);
  const c = round(raider.id, 900, -1000, 0, true, 2);
  encounter.Step(1);
  expect(encounter.detonations.map(d => d.id)).toEqual([a.id, b.id, c.id]);
  expect(a.Outcome?.time).toBeCloseTo(0.1);
  expect(c.Outcome?.time).toBeCloseTo(0.895);
  expect(player.lastHit).toBeTruthy();
});

test('simultaneous triggers survive an insertion reversal with the same flight IDs', () => {
  function replay(reverse: boolean) {
    const { player, raider, encounter, round } = scene();
    const a = round(player.id, 500, 5);
    const b = round(raider.id, 510, -5);
    const c = round(raider.id, 490, 15, 0, true, 2);
    if (reverse) {
      for (const r of [a, b, c]) encounter.RemoveRound(r);
      encounter.AddRounds(c, b, a);
    }
    encounter.Step(1);
    expect(encounter.detonations.map(d => d.id)).toEqual([a.id, b.id, c.id]);
    expect(encounter.detonations.map(d => d.time)).toEqual([0.5, 0.5, 0.5]);
    return [encounter.detonations, encounter.intercepts, ...[a, b, c].map(r => r.Outcome)];
  }
  expect(replay(true)).toEqual(replay(false));
});

test('the follower is vulnerable before its own predicted clearance in the same step', () => {
  const { player, encounter, round } = scene();
  const lead = round(player.id, 45, 0);
  const follower = round(player.id, 0, 130, 0, false, 2);
  expect(follower.ArmingDistance).toBeGreaterThan(40);
  encounter.Step(1);
  expect(lead.Outcome?.kind).toBe(eRoundEnd.Burst);
  expect(follower.Outcome?.kind).toBe(eRoundEnd.Intercepted);
  expect(follower.armed).toBe(false);
  expect(follower.Outcome?.time).toBeCloseTo(40 / 130, 10);
  expect(follower.pos.x).toBeCloseTo(40);
});

test('an independent hull burst can also remove a SAFE neighbour without an early fuse event', () => {
  const { player, raider, encounter, round } = scene();
  const attacker = round(raider.id, 10, -10);
  const safe = round(player.id, 0, 0, 0, false, 2);
  encounter.Step(1);
  expect(attacker.Outcome?.time).toBeCloseTo(0.5);
  expect(safe.Outcome).toMatchObject({ kind: eRoundEnd.Intercepted, time: 0.5 });
  applyIntercept(encounter, raider.id, safe, 1);
  expect(raider.WeaponSignals).toHaveLength(1);
  expect(raider.WeaponSignals[0]).toMatchObject({ own: { result: eRoundEnd.Burst } });
  expect(player.WeaponSignals).toHaveLength(2);
  expect(combatFeedback(encounter, raider.id).some(e => e.kind === 'defence')).toBe(false);
  expect(encounter.intercepts).toHaveLength(1);
  expect(encounter.detonations).toHaveLength(1);
  expect(player.lastHit).toBeTruthy();
});

test.each([5, 10])('a new release only participates at the endpoint, incoming speed %s km/s', speed => {
  const { player, raider, encounter, round } = scene();
  const attacker = round(raider.id, 10, -speed);
  const safe = placedRound(encounter, player.id, { x: 0, y: 0 }, 0, { type: 'cmd', launched: 1, armed: false });
  encounter.Step(1);
  expect(attacker.Outcome?.time).toBeCloseTo(5 / speed);
  if (speed === 5) {
    expect(safe.Outcome).toMatchObject({ kind: eRoundEnd.Intercepted, time: 1 });
    expect(encounter.intercepts).toHaveLength(1);
  } else {
    expect(safe.Outcome).toBeNull();
    expect(encounter.intercepts).toHaveLength(0);
  }
});

test.each([1, 1 / 60])('the same CPA boundary governs two armed rounds of either side at %s s', dt => {
  for (const y of [5.001, 20, 20.001]) {
    for (const friendly of [true, false]) {
      const { player, raider, encounter, round } = scene();
      const a = round(player.id, 1000, 2 / dt);
      const b = round(friendly ? player.id : raider.id, 1002, -2 / dt, y, true, 2);
      encounter.Step(dt);
      if (y > 20) {
        expect(encounter.detonations).toHaveLength(0);
        expect(encounter.torpedoes).toHaveLength(2);
      } else {
        expect(encounter.detonations.map(event => event.id)).toEqual([a.id, b.id]);
        expect(a.Outcome?.fraction).toBeCloseTo(0.5, 10);
        expect(b.Outcome?.fraction).toBeCloseTo(0.5, 10);
      }
    }
  }
});

test.each([1, 1 / 60])('a boundary CPA survives a round snapshot at %s s', dt => {
  const { player, raider, encounter, round } = scene();
  const a = round(player.id, 1000, 1 / dt);
  const b = round(raider.id, 1002, -1 / dt, 15);
  encounter.Step(dt);
  expect(encounter.detonations).toHaveLength(0);
  const shot = resumeRound(encounter, a, {});
  encounter.Step(dt);
  expect(encounter.detonations.map(event => event.id)).toEqual([shot.id, b.id]);
  expect(shot.Outcome?.time).toBeCloseTo(dt, 10);
  expect(b.Outcome?.time).toBeCloseTo(dt, 10);
});

test('parallel rounds straddling a world coordinate binade have no physical turn', () => {
  const { player, raider, encounter, round } = scene();
  round(player.id, 65531, .1);
  round(raider.id, 65541, .1);
  for (let i = 0; i < 100; ++i) encounter.Step(1);
  expect(encounter.torpedoes).toHaveLength(2);
  expect(encounter.torpedoes.every(shot => !shot.closest?.length)).toBe(true);
});
