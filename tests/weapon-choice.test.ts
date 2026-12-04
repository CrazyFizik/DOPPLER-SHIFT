import { expect, test } from 'vitest';
import { erf, loaderPlan, seekerChance } from '../src/sim/ai/weaponChoice';
import type { TrackView } from '../src/sim/ship/view';
import { TORPEDOES } from '../src/sim/weapons/torpedoBlueprints';
import { eEmitterKind, eTrackSource, eTrackStatus } from '../src/sim/sensors/enums';

const view = (changes: Partial<TrackView>): TrackView => ({
  number: 1, status: eTrackStatus.Confirmed, sources: [eTrackSource.Radar], pos: { x: 5_000, y: 0 }, vel: { x: 0, y: 0 }, radial: 0, errAlong: 1, errCross: 1,
  bearing: 0, origin: { x: 0, y: 0 }, age: 0, uncertainty: 10, mature: true, ...changes,
} as TrackView);

test('erf matches its tabulated values', () => {
  expect(erf(0)).toBeCloseTo(0, 6);
  expect(erf(1)).toBeCloseTo(0.842701, 6);
  expect(erf(-2)).toBeCloseTo(-0.995322, 6);
});

test('a FAST seeker finds a target inside its basket with 1 − exp(−R²/U²)', () => {
  const basket = TORPEDOES.fast.seeker.basket_km;
  expect(seekerChance('fast', view({ uncertainty: basket }), { x: 0, y: 0 })).toBeCloseTo(1 - Math.exp(-1), 6);
  expect(seekerChance('fast', view({ uncertainty: 10 }), { x: 0, y: 0 })).toBeGreaterThan(0.999);
  expect(seekerChance('fast', view({ pos: null, sources: [eTrackSource.Esm], emitter: eEmitterKind.Radar }), { x: 0, y: 0 })).toBe(0);
});

test('an ARM needs a transmitter and finds it within half its gate with erf', () => {
  const half = TORPEDOES.arm.seeker.gate_deg / 2 * Math.PI / 180;
  const heard = view({ pos: null, sources: [eTrackSource.Esm], emitter: eEmitterKind.Jammer, errCross: half });
  expect(seekerChance('arm', heard, { x: 0, y: 0 })).toBeCloseTo(erf(1 / Math.SQRT2), 6);
  expect(seekerChance('arm', view({ pos: null, sources: [eTrackSource.Infrared], errCross: half }), { x: 0, y: 0 })).toBe(0);
  // A ranged radar contact: its position error seen from our range.
  expect(seekerChance('arm', view({ sources: [eTrackSource.Radar, eTrackSource.Esm], emitter: eEmitterKind.Radar, uncertainty: 50 }), { x: 0, y: 0 })).toBeGreaterThan(0.99);
});

test('loaders are shared by the mix aboard, largest remainder first', () => {
  expect(loaderPlan(4, { fast: 12, arm: 4 })).toEqual(['fast', 'fast', 'fast', 'arm']);
  expect(loaderPlan(4, { fast: 0, arm: 3 })).toEqual(['arm', 'arm', 'arm', 'arm']);
  expect(loaderPlan(8, { fast: 10, arm: 6 })).toEqual(['fast', 'fast', 'fast', 'fast', 'fast', 'arm', 'arm', 'arm']);
  expect(loaderPlan(4, { fast: 0, arm: 0 })).toEqual([]);
});
