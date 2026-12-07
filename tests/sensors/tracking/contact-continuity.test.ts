import { expect, test } from 'vitest';
import { contact } from '../../fixtures/hunter';
import { createTracker, updateTracker } from '../../../src/sim/sensors/tracker';
import type { BearingPlot } from '../../../src/sim/sensors/observation';
import { eBearingSensor, eEmitterKind, eTrackSource, eTrackStatus } from '../../../src/sim/sensors/enums';

const origin = { x: 0, y: 0 };
const bearing = (kind: eBearingSensor, angle: number): BearingPlot => ({
  kind, objectId: 7, bearing: angle, err: .001, radial: 0, origin, snr: 100,
  emitter: kind === eBearingSensor.Ir ? 'plume' : eEmitterKind.Radar,
  ...(kind === eBearingSensor.Ir ? { intensity: 1 } : {}),
});

test('a fresh passive bearing prevents a broad ranged gate from absorbing a resolved hostile contact', () => {
  const tracker = createTracker();
  const ranged = contact(2, { pos: { x: 1000, y: 0 }, cov: { pp: 1, pv: 0, vv: 400 },
    lastRange: 0, lastUpdate: 10, lastBearing: 10, createdAt: 5 });
  const hostile = contact(1, { pos: null, bearing: .5, errCross: .001, lastBearing: 10,
    lastUpdate: 10, hostileAct: 1, sources: [eTrackSource.Esm], glow: 1, glowAt: 10 });
  tracker.tracks = [ranged, hostile];
  updateTracker(tracker, [], [bearing(eBearingSensor.Ir, 0)], 10, origin);
  expect(ranged.bearingFix?.time).toBe(10);
  expect(tracker.tracks).toContain(hostile);
  expect(ranged.hostileAct).toBeUndefined();
});

test.each([
  { name: 'compatible fresh fix', time: 10, fixTime: 10, fixBearing: 0, observer: origin, variance: 1 },
  { name: 'expired contradictory fix', time: 31, fixTime: 0, fixBearing: .5, observer: origin, variance: 1 },
  { name: 'observer parallax', time: 10, fixTime: 10, fixBearing: 0, observer: { x: 0, y: 100 }, variance: 1 },
  { name: 'uncertain range including observer', time: 10, fixTime: 10, fixBearing: .5, observer: { x: 0, y: 100 }, variance: 1e6 },
])('fusion remains possible with $name', ({ time, fixTime, fixBearing, observer, variance }) => {
  const tracker = createTracker();
  const ranged = contact(2, { createdAt: 5, pos: { x: 1000, y: 0 }, lastRange: time, lastUpdate: time,
    cov: { pp: variance, pv: 0, vv: 0 }, bearingFix: {
      bearing: fixBearing, err: .001, rate: 0, rateError: 0, time: fixTime, origin,
    } });
  const angular = contact(1, { pos: null, bearing: Math.atan2(-observer.y, 1000 - observer.x),
    origin: observer, errCross: .001, lastBearing: time, lastUpdate: time,
    sources: [eTrackSource.Infrared], glow: 1, glowAt: time });
  tracker.tracks = [ranged, angular];
  // An unrelated report triggers the normal post-batch fusion without replacing the saved fix.
  updateTracker(tracker, [], [bearing(eBearingSensor.Ir, Math.PI)], time, origin);
  expect(tracker.tracks).toContain(ranged);
  expect(tracker.tracks).not.toContain(angular);
  expect(ranged.pos).toEqual({ x: 1000, y: 0 });
});

test.each([false, true])('simultaneous ESM and IR initiate one contact independent of input order (%s)', reverse => {
  const tracker = createTracker();
  const plots = [bearing(eBearingSensor.Esm, .2), bearing(eBearingSensor.Ir, .2)];
  updateTracker(tracker, [], reverse ? plots.reverse() : plots, 0, origin);
  expect(tracker.tracks).toHaveLength(1);
  expect(tracker.tracks[0].sources).toEqual(expect.arrayContaining([eTrackSource.Esm, eTrackSource.Infrared]));
  expect(tracker.tracks[0].status).toBe(eTrackStatus.Tentative);
  expect(tracker.tracks[0].bearingPlots).toEqual([0]);
});

test('resolved ESM and IR directions still initiate separate contacts', () => {
  const tracker = createTracker();
  updateTracker(tracker, [], [bearing(eBearingSensor.Esm, .2), bearing(eBearingSensor.Ir, .5)], 0, origin);
  expect(tracker.tracks).toHaveLength(2);
});

test('ambiguous fusion candidates do not inherit activity before a merge is chosen', () => {
  const tracker = createTracker();
  const first = contact(2, { pos: { x: 1000, y: 0 }, lastRange: 10, lastUpdate: 10 });
  const second = contact(3, { pos: { x: 2000, y: 0 }, lastRange: 10, lastUpdate: 10 });
  const angular = contact(1, { pos: null, errCross: .001, lastBearing: 10, lastUpdate: 10,
    emitterSeen: { [eEmitterKind.Jammer]: 10 }, sources: [eTrackSource.Esm], glow: 1, glowAt: 10 });
  tracker.tracks = [first, second, angular];
  updateTracker(tracker, [], [bearing(eBearingSensor.Ir, Math.PI)], 10, origin);
  expect(tracker.tracks).toContain(angular);
  expect(first.emitterSeen).toBeUndefined();
  expect(second.emitterSeen).toBeUndefined();
});

test('fusion references survive several simulation updates and cannot bind to a recycled number', () => {
  const tracker = createTracker();
  const ranged = contact(2, { createdAt: 10, lastRange: 10, lastUpdate: 10 });
  const angular = contact(1, { pos: null, errCross: .001, lastBearing: 10, lastUpdate: 10,
    sources: [eTrackSource.Infrared], glow: 1, glowAt: 10 });
  tracker.tracks = [ranged, angular];
  const original = angular.reference;
  expect(original).toBeTypeOf('number');
  updateTracker(tracker, [], [bearing(eBearingSensor.Ir, 0)], 11, origin);
  for (let time = 12; time < 60; time++) updateTracker(tracker, [], [], time, origin);
  expect(tracker.referenceAliases.get(original!)).toBe(ranged.reference);
  // A later fusion may change the surviving object as well as its display number.
  ranged.pos = null;
  ranged.bearing = 0;
  ranged.errCross = .001;
  ranged.lastBearing = 60;
  ranged.lastUpdate = 60;
  ranged.glow = 1;
  ranged.glowAt = 60;
  const nextSurvivor = contact(3, { createdAt: 60, lastRange: 60, lastUpdate: 60 });
  tracker.addTrack(nextSurvivor);
  updateTracker(tracker, [], [bearing(eBearingSensor.Ir, 0)], 60, origin);
  expect(tracker.tracks).not.toContain(ranged);
  expect(tracker.referenceAliases.get(original!)).toBe(nextSurvivor.reference);
  expect(tracker.referenceAliases.get(ranged.reference!)).toBe(nextSurvivor.reference);
  tracker.retainTracks(() => false);
  const replacement = contact(1, {});
  tracker.addTrack(replacement);
  expect(replacement.reference).not.toBe(original);
  expect(tracker.referenceAliases.has(original!)).toBe(false);
  const lastReference = replacement.reference;
  tracker.tracks = [];
  const afterClear = contact(1, {});
  tracker.addTrack(afterClear);
  expect(afterClear.reference).toBeGreaterThan(lastReference!);
});
