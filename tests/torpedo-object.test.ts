import { eRoundFormat, eGuidanceMode } from '../src/sim/weapons/enums';
import { direction, point } from './fixtures/guidance';
import { expect, test } from 'vitest';
import { eTubeSize } from '../src/sim/ship/enums';
import { Torpedo } from '../src/sim/weapons/torpedo/Torpedo';
import { TorpedoCatalogue } from '../src/sim/weapons/catalog/TorpedoCatalogue';
import type { LaunchRecord } from '../src/sim/weapons/guidance/GuidanceMessages';
import type { TorpedoType } from '../src/sim/weapons/catalog/TorpedoBlueprint';

function launch(type: TorpedoType = 'sarh', size = eTubeSize.Standard): LaunchRecord {
  return { ownerId: 1, launchNumber: 1, trackNumber: 24, type, size,
    launched: 4, pos: { x: 1, y: 0 }, vel: { x: 1, y: 0 },
    aim: type === 'cmd' ? { pos: { x: 5000, y: 0 }, vel: { x: 0, y: 0 }, time: 4 } : direction(0, 4) };
}

const empty = { ships: [], objects: [] };
const noDraw = (): never => { throw new Error('Unexpected draw'); };
const coast = { signatures: [], update: null, beam: null };

test('a launch owns its motion and has a single update at birth with no flight segment', () => {
  const release = launch();
  const round = Torpedo.Launch(100, release);
  expect(round.pos).not.toBe(release.pos);
  expect(Object.isFrozen(round.pos)).toBe(true);
  expect(Object.isFrozen(round.aim.bearing)).toBe(true);
  expect(round.AdvanceFlight(4, 1)).toBe(false);
  round.Update(4, 1, coast, empty, noDraw);
  expect(round.pos).toEqual(release.pos);
  expect(() => round.Update(4, 1, coast, empty, noDraw)).toThrow();
  expect(round.AdvanceFlight(5, 1)).toBe(true);
  const after = round.pos;
  const budget = round.deltaVLeft;
  expect(budget).toBeLessThan(TorpedoCatalogue.ForRound(round).motor.deltaV_kms);
  expect(() => round.AdvanceFlight(5, 1)).toThrow();
  expect(() => round.AdvanceFlight(6, 1)).toThrow();
  expect(round.deltaVLeft).toBe(budget);
  expect(round.pos).toBe(after);
  expect(() => round.Update(6, 1, coast, empty, noDraw)).toThrow();
  expect(round.Update(5, 1, coast, empty, noDraw)).toBeNull();
  expect(round.Intercept(999, 5)).toBeNull();
  expect(round.Intercept(100, 4)).toBeNull();
  expect(round.Intercept(100, 5)?.pos).toEqual(after);
  expect(round.Intercept(100, 5)).toBeNull();
  expect(() => round.AdvanceFlight(6, 1)).toThrow();
});

test('an invalid release or restored load cannot create a flying weapon', () => {
  expect(() => Torpedo.Launch(1, { ...launch(), pos: { x: NaN, y: 0 } })).toThrow();
  expect(() => Torpedo.Launch(1, { ...launch(), size: eTubeSize.None })).toThrow();
  expect(() => Torpedo.Launch(1, { ...launch(), launchNumber: 0 })).toThrow();
  const valid = Torpedo.Launch(2, launch()).Snapshot();
  expect(() => Torpedo.Restore({ ...valid, deltaVLeft: -1 })).toThrow();
  expect(() => Torpedo.Restore({ ...valid, deltaVLeft: 999 })).toThrow();
  expect(() => Torpedo.Restore({ ...valid, homing: 8, virtualHoming: 3, virtualSourceId: 4 })).toThrow();
});

test('an echo may move only the semi-active assignment of the same launcher', () => {
  for (const type of ['sarh', 'dual', 'cmd', 'arm'] as const) {
    const round = Torpedo.Launch(20, { ...launch(type), trackReference: 124 });
    const transfer = { From: { number: 24, reference: 124 }, To: { number: 50, reference: 150 } };
    round.FollowEcho(2, transfer);
    round.FollowEcho(1, { ...transfer, From: { number: 12, reference: 124 } });
    round.FollowEcho(1, { ...transfer, From: { number: 24, reference: 121 } });
    expect(round.trackNumber).toBe(24);
    round.FollowEcho(1, transfer);
    expect(round.trackReference).toBe(type === 'sarh' || type === 'dual' ? 150 : 124);
    round.FollowEcho(1, { From: transfer.To, To: { number: 50, reference: 1500 } });
    expect(round.trackReference).toBe(type === 'sarh' || type === 'dual' ? 1500 : 124);
    expect(round.trackNumber).toBe(type === 'sarh' || type === 'dual' ? 50 : 24);
    const request = round.Request();
    expect(request).not.toHaveProperty('homing');
    expect(request).not.toHaveProperty('aim');
  }
});

test('a delayed packet for a previous contact on the same number is rejected in flight', () => {
  const round = Torpedo.Launch(3, { ...launch('cmd'), trackReference: 44 });
  round.Update(4, 1, { ...coast, update: { ...point(round.aim), observedAt: 3, rangedAt: 3, rangeHeld: true,
    roundId: round.id, ownerId: round.ownerId, trackNumber: round.trackNumber, trackReference: 99 } }, empty, noDraw);
  expect(round.LastShipUpdate).toBeNull();
});

test('an interval boundary restores the computer, fitted motor and fuse without sharing mutable data', () => {
  const a = Torpedo.Launch(3, launch());
  a.Update(4, 1, { ...coast, update: { time: 4, angle: 0, observedAt: 3, roundId: a.id, ownerId: a.ownerId, trackNumber: a.trackNumber } }, empty, noDraw);
  a.AdvanceFlight(5, 1);
  expect(() => a.Snapshot()).toThrow();
  a.Update(5, 1, coast, empty, noDraw);
  const checkpoint = a.Snapshot();
  const b = Torpedo.Restore(checkpoint);
  expect(b.LastShipUpdate).toBe(4);
  expect(b.SourceTime).toBe(3);
  expect(b.aim).not.toBe(a.aim);
  expect(b.vel).not.toBe(a.vel);
  expect(b.armed).toBe(true);
  for (const round of [a, b]) {
    round.AdvanceFlight(6, 1);
    round.Update(6, 1, coast, empty, noDraw);
  }
  expect(a.Snapshot()).toEqual(b.Snapshot());
  expect(a.pos).not.toEqual(checkpoint.pos);
});

test('a swept burst consumes the flight once, including when another system attempts to intercept', () => {
  const base = Torpedo.Launch(3, launch()).Snapshot();
  const a = Torpedo.Restore({ ...base, deltaVLeft: 0, armed: true, pos: { x: -40, y: 0 }, vel: { x: 80, y: 0 } });
  const origin = { x: 0, y: 0 };
  const path = { ships: [{ id: 2, start: origin, end: origin, destroyed: false }], objects: [] };
  a.AdvanceFlight(5, 1);
  const result = a.Update(5, 1, coast, path, noDraw)!;
  expect(result.kind).toBe('burst');
  expect(result.time).toBeGreaterThan(4);
  expect(result.time).toBeLessThan(5);
  expect(result.pos.x).toBeCloseTo(-40 + result.fraction * 80);
  expect(a.Intercept(a.id, 5)).toBeNull();
  expect(() => a.Update(5, 1, coast, path, noDraw)).toThrow();
  expect(a.Outcome).toBe(result);
});

test('a radar snapshot requires a known family format and preserves the available channels', () => {
  const pure = Torpedo.Launch(7, launch()).Snapshot();
  const combined = Torpedo.Launch(8, launch('dual')).Snapshot();
  expect(pure.format).toBe(eRoundFormat.Split);
  expect(Torpedo.Restore(structuredClone(pure)).type).toBe('sarh');
  const saved = { ...combined, format: eRoundFormat.Combined, type: 'sarh' as const, mode: eGuidanceMode.Active };
  const restored = Torpedo.Restore(saved);
  expect(restored.type).toBe('dual');
  expect(restored.mode).toBe(eGuidanceMode.Active);
  expect(restored.Snapshot().format).toBe(eRoundFormat.Split);
  expect(saved.type).toBe('sarh');
  expect(() => Torpedo.Restore({ ...pure, format: undefined })).toThrow(/ambiguous/i);
  expect(() => Torpedo.Restore({ ...pure, mode: eGuidanceMode.Active })).toThrow(/channel/i);
  expect(() => Torpedo.Restore({ ...combined, format: eRoundFormat.Combined })).toThrow(/format/i);
  expect(() => Torpedo.Restore({ ...pure, format: 73 as eRoundFormat })).toThrow(/format/i);
});
