import { expect, test } from 'vitest';
import { erf, loaderPlan, seekerChance } from '../../../src/sim/ai/weaponChoice';
import type { TrackView } from '../../../src/sim/ship/view';
import { TORPEDOES } from '../../../src/sim/weapons/torpedoBlueprints';
import { activeReach_km, semiActiveReach_km } from '../../../src/sim/weapons/seeker';
import { createSpaceShip, PlayerHelm } from '../../../src/sim/ship/spaceShip';
import { KESTREL_BLUEPRINT } from '../../../src/sim/blueprints';
import { eSide } from '../../../src/sim/ship/enums';
import { eEmitterKind, eTrackSource, eTrackStatus } from '../../../src/sim/sensors/enums';

const view = (changes: Partial<TrackView>): TrackView => ({
  number: 1, status: eTrackStatus.Confirmed, sources: [eTrackSource.Radar], pos: { x: 5_000, y: 0 }, vel: { x: 0, y: 0 }, radial: 0, errAlong: 1, errCross: 1,
  bearing: 0, origin: { x: 0, y: 0 }, age: 0, uncertainty: 10, mature: true, ...changes,
} as TrackView);

test('erf matches its tabulated values', () => {
  expect(erf(0)).toBeCloseTo(0, 6);
  expect(erf(1)).toBeCloseTo(0.842701, 6);
  expect(erf(-2)).toBeCloseTo(-0.995322, 6);
});

// The firing ship: a corvette at the origin, its fire control working.
const shooter = () => createSpaceShip(1, { side: eSide.Red, hullNumber: 1, blueprint: KESTREL_BLUEPRINT }, new PlayerHelm());
const DEG = Math.PI / 180;

test('a SARH chance is its components footprints, each 1 − exp(−R²/U²), missed one after another', () => {
  const ship = shooter();
  const sarh = TORPEDOES.sarh;
  const { semiActive, active } = sarh.seeker;
  // No radar has measured the echo yet: both footprints are taken at the handover.
  const footprint = sarh.midcourse!.handover_km * Math.tan(semiActive!.fov_deg * DEG);
  expect(active!.fov_deg).toBe(semiActive!.fov_deg);
  expect(seekerChance('sarh', view({ uncertainty: footprint }), ship)).toBeCloseTo(1 - Math.exp(-2), 6);
  expect(seekerChance('sarh', view({ uncertainty: 10 }), ship)).toBeGreaterThan(0.999);
  expect(seekerChance('sarh', view({ pos: null, sources: [eTrackSource.Esm], emitter: eEmitterKind.Radar }), ship)).toBe(0);
  // A small echo: the active radar detects it only nearer than the handover, a smaller footprint;
  // the LOCK's reflection still reaches the handover.
  const rcs = 2;
  const reach = activeReach_km(active!, rcs);
  expect(reach).toBeLessThan(sarh.midcourse!.handover_km);
  const lit = semiActiveReach_km(semiActive!, ship.sensors.radar.spec.fireControl, 1, rcs, 5_000);
  expect(lit).toBeGreaterThan(sarh.midcourse!.handover_km);
  const u = 200;
  const p = (look: number, fov: number) => 1 - Math.exp(-((look * Math.tan(fov * DEG) / u) ** 2));
  expect(seekerChance('sarh', view({ uncertainty: u, rcs }), ship))
    .toBeCloseTo(1 - (1 - p(sarh.midcourse!.handover_km, semiActive!.fov_deg)) * (1 - p(reach, active!.fov_deg)), 6);
  // Beyond fire-control range there is no LOCK to ride: the active radar alone.
  const far = ship.units.avionics.fireControl.spec.range_km + 1_000;
  expect(seekerChance('sarh', view({ pos: { x: far, y: 0 }, uncertainty: u, rcs }), ship)).toBeCloseTo(p(reach, active!.fov_deg), 6);
});

test('an ARM finds a transmitter or a plume within its field of view with erf', () => {
  const ship = shooter();
  const { antiRadiation, infrared } = TORPEDOES.arm.seeker;
  const half = antiRadiation!.fov_deg * DEG;
  const heard = view({ pos: null, sources: [eTrackSource.Esm], emitter: eEmitterKind.Jammer, errCross: half });
  expect(seekerChance('arm', heard, ship)).toBeCloseTo(erf(1 / Math.SQRT2), 6);
  // A plume seen, nothing heard: the infrared component alone.
  const seen = view({ pos: null, sources: [eTrackSource.Infrared], errCross: half });
  expect(seekerChance('arm', seen, ship)).toBeCloseTo(erf(infrared!.fov_deg / antiRadiation!.fov_deg / Math.SQRT2), 6);
  // Neither heard nor seen: nothing to home on.
  expect(seekerChance('arm', view({ pos: null, sources: [eTrackSource.Radar], errCross: half }), ship)).toBe(0);
  // A ranged radar contact: its position error seen from our range.
  expect(seekerChance('arm', view({ sources: [eTrackSource.Radar, eTrackSource.Esm], emitter: eEmitterKind.Radar, uncertainty: 50 }), ship)).toBeGreaterThan(0.99);
});

test('loaders are shared by the mix aboard, largest remainder first', () => {
  expect(loaderPlan(4, { sarh: 1, arm: 1, cmd: 2 })).toEqual(['sarh', 'arm', 'cmd', 'cmd']);
  expect(loaderPlan(4, { sarh: 12, arm: 4 })).toEqual(['sarh', 'sarh', 'sarh', 'arm']);
  expect(loaderPlan(4, { sarh: 0, arm: 3 })).toEqual(['arm', 'arm', 'arm', 'arm']);
  expect(loaderPlan(8, { sarh: 10, arm: 6 })).toEqual(['sarh', 'sarh', 'sarh', 'sarh', 'sarh', 'arm', 'arm', 'arm']);
  expect(loaderPlan(4, { sarh: 0, arm: 0 })).toEqual([]);
});
