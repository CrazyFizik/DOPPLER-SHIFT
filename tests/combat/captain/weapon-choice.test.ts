import { CmsTuning } from '../../../src/sim/sensors/units/CmsTuning';
import { expect, test } from 'vitest';
import { erf, fireOptions, loaderPlan, seekerChance } from '../../../src/sim/ai/weaponChoice';
import type { TrackView } from '../../../src/sim/ship/view';
import { fragmentDamage } from '../../../src/sim/weapons/physics/fragmentation';
import { TORPEDOES } from '../../../src/sim/weapons/catalog/TorpedoCatalogue';
import { activeReach_km, semiActiveReach_km } from '../../../src/sim/weapons/physics/seekerSignals';
import { createSpaceShip, PlayerHelm } from '../../../src/sim/ship/spaceShip';
import { SensorSuite } from '../../../src/sim/sensors/catalog/SensorSuite';
import { KESTREL_BLUEPRINT, SHIPS } from '../../../src/sim/blueprints';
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
/** A mark lies on the two-sigma ellipse, so along one axis it is off by this many deviations, root mean square. */
const Spread = CmsTuning.ErrorSigmas / Math.SQRT2;

test.each([0.25, 2, 5, 20, 65, 150, 5000])('CMD credits the actual fragment curve over a pass at σ=%s km', sigma => {
  const spec = TORPEDOES.cmd;
  // Independent midpoint integral of the damage applied in the encounter.
  const limit = Math.min(10 * sigma, spec.fuse.closestApproach_km);
  const dx = limit / 20000;
  let value = 0;
  for (let x = dx / 2; x < limit; x += dx) {
    const mass = Math.sqrt(2 / Math.PI) * dx / sigma * Math.exp(-0.5 * (x / sigma) ** 2);
    value += mass * fragmentDamage(spec, x) / spec.warhead.damage;
  }
  const track = view({ errAlong: 0, errCross: sigma / Spread, uncertainty: sigma / Spread, rangeHeld: true,
    rangePeriod: 1, velocitySigma: 0, manoeuvreSigma: 0 });
  expect(seekerChance('cmd', track, shooter())).toBeCloseTo(value, 6);
});

test('CMD weighs a transverse miss at encounter, using the ranging cadence only while held', () => {
  const ship = shooter();
  const shot = (changes: Partial<TrackView>) => seekerChance('cmd', view({
    rangePeriod: 8, rangeHeld: true, errAlong: 2, errCross: 4, uncertainty: Math.hypot(2,4),
    velocitySigma: 0.2, manoeuvreSigma: 0.005, ...changes,
  }), ship);
  const active = shot({});
  expect(shot({ velocitySigma: undefined })).toBe(0);
  expect(shot({ rangePeriod: 1 })).toBeGreaterThan(active);
  expect(shot({ velocitySigma: 1 })).toBeLessThan(active);
  expect(shot({ manoeuvreSigma: 0.02 })).toBeLessThan(active);
  expect(shot({ uncertainty: 50 })).toBeLessThan(active); // display lag
  expect(shot({ errAlong: 4, errCross: 2 })).toBeGreaterThan(active);
  expect(shot({ errAxis: Math.PI / 2 })).toBeCloseTo(shot({ errAlong: 4, errCross: 2 }));
  const coast = shot({ rangeHeld: false });
  expect(coast).toBeLessThan(active);
  expect(shot({ rangeHeld: false, rangePeriod: 1 })).toBe(coast);
  expect(shot({ rangeHeld: false, pos: { x: 300, y: 0 } })).toBeGreaterThan(coast);
  expect(shot({ pos: null })).toBe(0);
  expect(shot({ status: eTrackStatus.Lost })).toBe(0);
});

test('the captain evaluates the fitted illuminated receiver independently of the DUAL transmitter', () => {
  const ship = shooter();
  const { semiActive, active } = TORPEDOES.dual.seeker;
  const half = 7.5;
  expect(seekerChance('sarh', view({ uncertainty: 10 }), ship)).toBeGreaterThan(0.999);
  expect(seekerChance('sarh', view({ pos: null, sources: [eTrackSource.Esm], emitter: eEmitterKind.Radar }), ship)).toBe(0);
  const rcs = 20;
  const reach = activeReach_km(active!, rcs);
  const lit = semiActiveReach_km(semiActive!, ship.sensors.radar.spec.fireControl, 1, rcs, 5_000);
  expect(lit).toBeGreaterThan(reach);
  const u = 200;
  const p = (look: number, fov: number) => 1 - Math.exp(-((look * Math.tan(fov * DEG) / u) ** 2));
  for (const fit of ['sarh', 'dual'] as const)
    expect(seekerChance(fit, view({ uncertainty: u / Spread, rcs }), ship))
      .toBeCloseTo(p(Math.min(5000, lit), half), 6);
  expect(seekerChance('sarh', view({ pos: { x: 100, y: 0 }, uncertainty: u / Spread, rcs }), ship))
    .toBeCloseTo(p(100, half), 6);
  // Beyond fire-control range there is no LOCK to ride: the active radar alone.
  const far = ship.units.avionics.fireControl.spec.range_km + 1_000;
  const beyond = view({ pos: { x: far, y: 0 }, uncertainty: u / Spread, rcs });
  expect(seekerChance('sarh', beyond, ship)).toBe(0);
  expect(seekerChance('dual', beyond, ship)).toBeCloseTo(p(reach, half), 6);
});

test('an ARM finds a transmitter or a plume within its field of view with erf', () => {
  const ship = shooter();
  const half = 7.5 * DEG;
  const heard = view({ pos: null, sources: [eTrackSource.Esm], activeEmitters: [eEmitterKind.Jammer], errCross: half / Spread });
  expect(seekerChance('arm', heard, ship)).toBeCloseTo(erf(1 / Math.SQRT2), 6);
  // A plume seen, nothing heard: the infrared component alone.
  const seen = view({ pos: null, sources: [eTrackSource.Infrared], activeInfrared: true, errCross: half / Spread });
  expect(seekerChance('arm', seen, ship)).toBeCloseTo(erf(1 / Math.SQRT2), 6);
  // Neither heard nor seen: nothing to home on.
  expect(seekerChance('arm', view({ pos: null, sources: [eTrackSource.Radar], errCross: half / Spread }), ship)).toBe(0);
  // A ranged radar contact: its position error seen from our range.
  expect(seekerChance('arm', view({ sources: [eTrackSource.Radar, eTrackSource.Esm], activeEmitters: [eEmitterKind.Radar], uncertainty: 50 }), ship)).toBeGreaterThan(0.99);
});

test('loaders are shared by the mix aboard, largest remainder first', () => {
  expect(loaderPlan(4, { sarh: 1, arm: 1, cmd: 2 })).toEqual(['sarh', 'arm', 'cmd', 'cmd']);
  expect(loaderPlan(4, { sarh: 12, arm: 4 })).toEqual(['sarh', 'sarh', 'sarh', 'arm']);
  expect(loaderPlan(4, { sarh: 0, arm: 3 })).toEqual(['arm', 'arm', 'arm', 'arm']);
  expect(loaderPlan(8, { sarh: 10, arm: 6 })).toEqual(['sarh', 'sarh', 'sarh', 'sarh', 'sarh', 'arm', 'arm', 'arm']);
  expect(loaderPlan(4, { sarh: 0, arm: 0 })).toEqual([]);
});

test('the captain still waits for a confirmed ARM cue even though a silent search is possible', () =>
{
    const ship = shooter();
    ship.Bay.Issue({ arm: 1 });
    const heard = view({ pos: null, sources: [eTrackSource.Esm], activeEmitters: [eEmitterKind.Jammer] });
    const options = (track: TrackView) => fireOptions(ship, 0, ship.helm.s.pos, [track], 12_000);
    expect(options(heard)).toMatchObject([{ type: 'arm' }]);
    expect(options({ ...heard, activeEmitters: [] })).toEqual([]);
    expect(options({ ...heard, status: eTrackStatus.Tentative })).toEqual([]);
    expect(options({ ...heard, status: eTrackStatus.Lost, hasBearingHistory: true })).toEqual([]);
});

test('fireOptions enforces supportedRange_km on linked CMD rounds as well as SARH', () => {
  const ship = shooter();
  ship.Bay.Issue({ cmd: 2 });
  const near = view({ pos: { x: 5_000, y: 0 }, rangeHeld: true, rangePeriod: 8, velocitySigma: 0.05, manoeuvreSigma: 0.005 });
  const far = view({ pos: { x: 20_000, y: 0 }, rangeHeld: true, rangePeriod: 8, velocitySigma: 0.05, manoeuvreSigma: 0.005 });
  expect(fireOptions(ship, 0, { x: 0, y: 0 }, [near], 12_000).some(opt => opt.type === 'cmd')).toBe(true);
  expect(fireOptions(ship, 0, { x: 0, y: 0 }, [far], 12_000).some(opt => opt.type === 'cmd')).toBe(false);
});

test('self-screening jamming reduces DUAL capture chance to burn-through and scales with confirmed jammer class', () => {
  const ship = shooter();
  const clear = seekerChance('dual', view({ pos: { x: 5_000, y: 0 }, uncertainty: 10 }), ship);
  const jammed = seekerChance('dual', view({ pos: { x: 5_000, y: 0 }, uncertainty: 10, activeEmitters: [eEmitterKind.Jammer] }), ship);
  const frigateJammed = seekerChance('dual', view({
    pos: { x: 5_000, y: 0 }, uncertainty: 10, activeEmitters: [eEmitterKind.Jammer], designSure: true, designGuess: SHIPS.sentinel.id,
  }), ship);
  expect(clear).toBeGreaterThan(0.99);
  expect(jammed).toBeLessThan(0.5);
  expect(frigateJammed).toBeLessThan(jammed);
  // Meanwhile ARM homes on the jammer directly.
  const hoj = seekerChance('arm', view({ pos: { x: 5_000, y: 0 }, uncertainty: 10, activeEmitters: [eEmitterKind.Jammer] }), ship);
  expect(hoj).toBeGreaterThan(jammed);
});

test('ARM discounts distant targets beyond seeker IR or RF pickup reach by blind-transit handover drift', () => {
  const ship = shooter();
  // Distant cold radiator (pickup ~600 km << 25,000 km) drifts out of handover FOV during ~1 hour blind flight.
  const coldFar = seekerChance('arm', view({
    pos: { x: 25_000, y: 0 }, sources: [eTrackSource.Radar, eTrackSource.Infrared], activeInfrared: true, irRadiant: 0.01, uncertainty: 50,
  }), ship);
  // Hot burning plume (pickup 60,000 km > 25,000 km) locks immediately at launch.
  const hotFar = seekerChance('arm', view({
    pos: { x: 25_000, y: 0 }, sources: [eTrackSource.Radar, eTrackSource.Infrared], activeInfrared: true, irRadiant: 100, uncertainty: 50,
  }), ship);
  // Same cold radiator at close range (1,000 km, short blind transit) stays viable.
  const coldNear = seekerChance('arm', view({
    pos: { x: 1_000, y: 0 }, sources: [eTrackSource.Radar, eTrackSource.Infrared], activeInfrared: true, irRadiant: 0.01, uncertainty: 10,
  }), ship);
  expect(coldFar).toBeLessThan(0.01);
  expect(hotFar).toBeGreaterThan(0.99);
  expect(coldNear).toBeGreaterThan(0.4);

  // Faint distant RF emitter whose ARM pickup sits inside launch range is discounted vs a loud emitter.
  const esmShip = createSpaceShip(2, { side: eSide.Blue, hullNumber: 2, receivers: { esm: SensorSuite.Models.esm100 } }, new PlayerHelm());
  const faintRf = seekerChance('arm', view({
    pos: { x: 25_000, y: 0 }, sources: [eTrackSource.Radar, eTrackSource.Esm], activeEmitters: [eEmitterKind.Radar],
    emitters: [{ kind: eEmitterKind.Radar, carrier_GHz: 1.3, prf_kHz: 0.2, pulse_us: 20, weight: 100, heard: 0, since: 0, snr: 0.002 }],
    uncertainty: 50,
  }), esmShip);
  const loudRf = seekerChance('arm', view({
    pos: { x: 25_000, y: 0 }, sources: [eTrackSource.Radar, eTrackSource.Esm], activeEmitters: [eEmitterKind.Radar],
    emitters: [{ kind: eEmitterKind.Radar, carrier_GHz: 1.3, prf_kHz: 0.2, pulse_us: 20, weight: 100, heard: 0, since: 0, snr: 10 }],
    uncertainty: 50,
  }), esmShip);
  expect(faintRf).toBeLessThan(0.2);
  expect(loudRf).toBeGreaterThan(0.99);
});
