import { expect, test } from 'vitest';
import { duel, placedRound } from '../../fixtures/weapons';
import { eRoundEnd } from '../../../src/sim/weapons/enums';
import { WEAPON_TUNING } from '../../../src/sim/weapons/tuning';

const noDraw = (): never => { throw new Error('No cloud in this pass'); };
const coast = { signatures: [], update: null, beam: null };

test.each([1, 1 / 60])('an earlier physical end can replace a pending hull burst at %s s', dt => {
  const { encounter, player } = duel();
  const round = placedRound(encounter, player.id, { x: 0, y: 0 }, 1, { type: 'cmd', armed: true });
  const initial = round.deltaVLeft;
  round.AdvanceFlight(dt, dt);
  const paid = initial - round.deltaVLeft;
  expect(paid).toBeGreaterThan(0);
  const full = round.pos.x;
  const ship = { x: 5 + full * 0.75, y: 0 };
  const pass = round.Prepare(dt, dt, coast, {
    ships: [{ id: 2, start: ship, end: ship, destroyed: false }], objects: [],
  }, noDraw)!;
  expect(pass.BurstAt).toBeCloseTo(0.75, 7);
  expect(round.Outcome).toBeNull();
  expect(round.ClaimBurst()).toBeNull();
  expect(() => round.Snapshot()).toThrow();
  expect(round.Intercept(round.id, dt)).toBeNull();
  expect(() => round.Finish(eRoundEnd.Intercepted, -0.1)).toThrow();
  const end = round.Finish(eRoundEnd.Intercepted, 0.25)!;
  expect(end.time).toBeCloseTo(dt / 4, 12);
  expect(end.pos.x).toBeCloseTo(full / 4, 12);
  expect(end.vel.x).toBeCloseTo(paid / 4, 12);
  expect(round.deltaVLeft).toBeCloseTo(initial - paid / 4, 12);
  expect(round.ClaimBurst()).toBeNull();
  expect(() => round.Finish()).toThrow();
});

test.each([true, false])('report a swept burst before a later expiry, expired round first = %s', expiryFirst => {
  const { player, raider, encounter } = duel();
  raider.helm.s.pos = { x: 1000, y: 0 };
  raider.helm.s.vel = { x: 0, y: 0 };
  const expiry = () => placedRound(encounter, player.id, { x: 2000, y: 0 }, 0, {
    type: 'cmd', launchNumber: 2, launched: 1 - WEAPON_TUNING.lifetime.TTL_max_s, armed: true,
  });
  const burst = () => placedRound(encounter, player.id, { x: 990, y: 0 }, 0, {
    type: 'cmd', launchNumber: 1, vel: { x: 20, y: 0 }, armed: true,
  });
  if (expiryFirst) { expiry(); burst(); }
  else { burst(); expiry(); }
  encounter.Step(1);
  expect(encounter.detonations[0].time).toBeCloseTo(0.25);
  expect(encounter.combatReports.get(player.id)?.filter(r => 'weapon' in r).map(r => r.kind))
    .toEqual(['hit', 'expired']);
  expect(encounter.torpedoes).toHaveLength(0);
});
