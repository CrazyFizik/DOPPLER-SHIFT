import { expect, test } from 'vitest';
import type { IVessel } from '../src/sim/IVessel';
import { eSection, eTubeSize } from '../src/sim/ship/enums';
import { eRoundEnd, eTorpedoComponent } from '../src/sim/weapons/enums';
import { TORPEDO_TYPES } from '../src/sim/weapons/catalog/TorpedoCatalogue';
import type { TorpedoType } from '../src/sim/weapons/catalog/TorpedoBlueprint';
import { Torpedo } from '../src/sim/weapons/torpedo/Torpedo';
import { duel, placedRound } from './fixtures/weapons';

const origin = { x: 0, y: 0 };
const part = eTorpedoComponent;

function shot(size = eTubeSize.Standard) {
  const { player, encounter } = duel(8000);
  const round = placedRound(encounter, player.id, { x: 1000, y: 0 }, 0, { size, type: 'cmd', armed: true });
  return { player, encounter, round };
}

test.each([
  [eTubeSize.Standard, 1.8],
  [eTubeSize.Medium, 3],
  [eTubeSize.Heavy, 4.4],
] as const)('one frame on a round and three frames on a ship, fit %s', (size, expected) => {
  const { player, round } = shot(size);
  const vessels: readonly IVessel[] = [player, round];
  expect(vessels.map(body => body.Sections.length)).toEqual([3, 1]);
  expect(vessels[0].Sections.map(section => section.Maximum))
    .toEqual(Object.values(player.units.hull.structure.spec.sectionIntegrity));
  expect(vessels[1].Sections[0]).toMatchObject({ Integrity: expected, Maximum: expected });
});

test('the same fractional hit breaches a damaged torpedo and ship section by the same fraction', () => {
  const { player, round } = shot();
  const hull = player.units.hull.structure;
  const maximum = hull.SectionMaximum(eSection.Bow);
  const frame = round.Sections[0];
  for (const fraction of [0.5, 0.25]) {
    const impact = hull.TakeHit(eSection.Bow, maximum * fraction, 0.5);
    const hit = round.ApplyDamage(frame.Maximum * fraction, () => 0.5)!;
    expect(hit.structural / frame.Maximum).toBeCloseTo(impact.structural / maximum, 12);
    expect(hit.internal / frame.Maximum).toBeCloseTo(impact.internal / maximum, 12);
    expect(hit.failureProbability).toBeCloseTo(impact.failureProbability, 12);
    expect(frame.Integrity / frame.Maximum).toBeCloseTo(hull.sections.bow! / maximum, 12);
  }
});

test('a first hit cannot disable equipment on an intact, surviving frame. Restores own their state', () => {
  const { round } = shot();
  let draws = 0;
  const hit = round.ApplyDamage(0.9, () => { draws++; return 0; })!;
  expect(draws).toBe(1);
  expect(hit).toMatchObject({ structural: 0.9, internal: 0, failureProbability: 0 });
  const state = round.Snapshot();
  const copy = Torpedo.Restore(state);
  expect(copy.Sections[0].Integrity).toBe(0.9);
  const next = copy.ApplyDamage(.45, () => 0)!;
  expect(next.failureProbability).toBeCloseTo(1 / 6, 12);
  expect(copy.Sections[0].Integrity).toBeCloseTo(0.675);
  expect(round.Sections[0].Integrity).toBe(0.9);
  for (const invalid of [0, -1, 2, Infinity, NaN]) {
    expect(() => Torpedo.Restore({ ...state, frameIntegrity: invalid })).toThrow(/integrity/i);
  }
});

function fault(which: eTorpedoComponent, type: TorpedoType = 'sarh') {
  const { player, encounter } = duel(8000);
  const round = placedRound(encounter, player.id, { x: 1000, y: 0 }, 3, { type, armed: true });
  round.ApplyDamage(0.9, () => 0);
  const installed = round.InstalledComponents;
  expect(installed).toContain(which);
  const draws = [0, ...installed.map(key => key === which ? 0 : 0.99)];
  const hit = round.ApplyDamage(0.45, () => draws.shift()!, 0)!;
  expect(draws).toHaveLength(0);
  expect(round.FailedComponents).toEqual([which]);
  return { hit, round };
}

test('no ghost fittings on a command round or a passive seeker', () => {
  const { player, encounter } = duel(8000);
  for (const type of TORPEDO_TYPES) {
    const round = placedRound(encounter, player.id, origin, 1, { type });
    expect(round.InstalledComponents.includes(part.Seeker)).toBe(type !== 'cmd');
    expect(round.InstalledComponents.includes(part.Link)).toBe(type !== 'arm');
    expect(round.InstalledComponents).toHaveLength(type === 'sarh' || type === 'dual' ? 8 : 7);
    expect(new Set(round.InstalledComponents).size).toBe(round.InstalledComponents.length);
  }
});

test.each([part.Battery, part.Fuse, part.Warhead])('%s loss disables the charge', which => {
  const { hit, round } = fault(which);
  expect(hit.lost).toBe(true);
  expect(round.armed).toBe(false);
  expect(() => round.Snapshot()).toThrow();
});

test.each([part.Motor, part.Tank, part.Computer])('%s loss leaves an armed ballistic round', which => {
  const { hit, round } = fault(which);
  expect(hit.lost).toBe(false);
  const copy = Torpedo.Restore(round.Snapshot());
  expect(copy.FailedComponents).toEqual([which]);
  expect(copy.deltaVLeft).toBe(which === part.Tank ? 0 : 3);
  expect(copy.dryAt).toBe(which === part.Tank ? 0 : undefined);
  copy.AdvanceFlight(1, 1);
  expect(copy.vel).toEqual(origin);
  expect(copy.burning).toBe(false);
  const target = { x: 1004, y: 0 };
  const end = copy.Update(1, 1, { signatures: [], update: null, beam: null },
    { ships: [{ id: 3, start: target, end: target, destroyed: false }], objects: [] }, () => .5);
  expect(end?.kind).toBe(eRoundEnd.Burst);
});

test('a dead link drops commands and a dead head drops the local track independently', () => {
  const command = fault(part.Link, 'cmd').round;
  expect(command.Linked).toBe(false);
  const unlinked = fault(part.Link).round;
  expect(unlinked.HasSeeker).toBe(true);
  expect(unlinked.Linked).toBe(false);
  const blind = fault(part.Seeker).round;
  expect(blind.Linked).toBe(true);
  expect(blind.seekerOn).toBe(false);
  expect(blind.homing).toBeNull();
  const copy = Torpedo.Restore(blind.Snapshot());
  expect(copy.FailedComponents).toEqual([part.Seeker]);
  expect(() => Torpedo.Restore({ ...command.Snapshot(), FailedComponents: [part.Seeker] })).toThrow();
});

test.each([1, 1 / 60])('fragment exposure at the event leaves a surviving round or a loss without a second burst, dt=%s', dt => {
  for (const y of [25, 45, 50, 50.001]) {
    const { player, raider, encounter } = duel(8000);
    player.Pds.Issue(0);
    raider.Pds.Issue(0);
    raider.helm.s.pos = { x: 1000, y: 0 };
    raider.helm.s.vel = origin;
    const source = placedRound(encounter, player.id, { x: 995 - 7 * dt / 2, y: 0 }, 0,
      { type: 'sarh', armed: true, vel: { x: 7, y: 0 } });
    const victim = placedRound(encounter, player.id, { x: 995, y }, 0, { type: 'cmd', armed: true, launchNumber: 2 });
    encounter.Step(dt);
    expect(source.Outcome?.fraction).toBeCloseTo(.5, 9);
    expect(encounter.detonations.map(event => event.id)).toEqual([source.id]);
    expect(encounter.detonations[0].affected.includes(victim.id)).toBe(y <= 50);
    const loss = Math.min(1.8, y <= 50 ? 100 * (5 / y) ** 2 : 0);
    expect(victim.Sections[0].Integrity).toBeCloseTo(1.8 - loss, 10);
    if (y === 25) {
      expect(victim.Outcome?.kind).toBe(eRoundEnd.Intercepted);
      expect(victim.Outcome?.time).toBeCloseTo(source.Outcome!.time, 10);
      expect(encounter.intercepts).toMatchObject([{ id: victim.id, defender: null }]);
    } else {
      expect(victim.Outcome).toBeNull();
      expect(encounter.torpedoes).toContain(victim);
    }
  }
});

test('an engine fault cannot re-credit the previous interval when a later pass ends early', () => {
  const { player, encounter } = duel();
  const round = placedRound(encounter, player.id, origin, 3, { type: 'cmd', armed: true });
  const empty = { signatures: [], update: null, beam: null };
  round.AdvanceFlight(1, 1);
  round.Update(1, 1, empty, { ships: [], objects: [] }, () => .5);
  const remaining = round.deltaVLeft;
  expect(remaining).toBeLessThan(3);
  round.ApplyDamage(.9, () => 0);
  const faultDraws = [0, ...round.InstalledComponents.map(kind => kind === part.Motor ? 0 : .99)];
  round.ApplyDamage(.45, () => faultDraws.shift()!);
  const target = { x: round.pos.x + 5 + round.vel.x / 2, y: 0 };
  round.AdvanceFlight(2, 1);
  const end = round.Update(2, 1, empty,
    { ships: [{ id: 2, start: target, end: target, destroyed: false }], objects: [] }, () => .5);
  expect(end?.fraction).toBeCloseTo(.5, 10);
  expect(round.deltaVLeft).toBe(remaining);
});

test('a second breach never spends a draw on a failed part or grants repairs', () => {
  const { round } = fault(part.Link);
  const copy = Torpedo.Restore(round.Snapshot());
  let draws = 0;
  copy.ApplyDamage(.1, () => { draws++; return .9; });
  expect(draws).toBe(copy.InstalledComponents.length); // Frame plus all remaining parts.
  expect(copy.FailedComponents).toEqual([part.Link]);
  expect(copy.Linked).toBe(false);
  expect(round.Sections[0].Integrity).toBeGreaterThan(copy.Sections[0].Integrity);
});
