// Statistical receiver checks and complete encounter lifecycles retain their original sample counts and step.
import { expect, test } from 'vitest';
import { shipView } from '../../src/sim/ship/view';
import { SIM_DT } from '../../src/sim/clock';
import type { Environment } from '../../src/sim/environment';
import { createRng } from '../../src/sim/rng';
import { createEncounter, emptyEnvironment, stepEncounter } from '../../src/sim/ship/encounter';
import { createFlightState } from '../../src/sim/ship/flightState';
import { createSpaceShip, PlayerHelm, type SpaceShip } from '../../src/sim/ship/spaceShip';
import { createRadar, stepRadar } from '../../src/sim/sensors/radar';
import type { Signature } from '../../src/sim/sensors/signature';
import { trackMode, updateTracker, type Track } from '../../src/sim/sensors/tracker';
import { SENSOR_TUNING } from '../../src/sim/sensors/tuning';
import { sub } from '../../src/sim/vec';
import { REFERENCE_RADAR } from '../fixtures/radar';
import { at, duel, illumination } from '../fixtures/sensors';
import { eSide } from '../../src/sim/ship/enums';
import { eEmitterKind, eRangeSensor, eObjectKind, eTrackMode, eTrackSource, eTrackStatus } from '../../src/sim/sensors/enums';
import { eFlightModelId, ePilotKind } from '../../src/sim/flight/enums';
const SCAN = SENSOR_TUNING.radar.scan_s;


/** Run a lone radar for some frames against fixed signatures; return its plots. */
function frames(count: number, others: Signature[], environment: Environment = emptyEnvironment(), setup = {}) {
  const radar = { ...createRadar(0, REFERENCE_RADAR), on: true, ...setup };
  const random = createRng(5);
  const plots = [];
  for (let k = 0; k < Math.round(count * SCAN / SIM_DT); k++) {
    plots.push(...stepRadar(radar, at(1, 0, 0), others, environment, 1, SIM_DT, random));
  }
  return plots;
}

test('thermal false alarms: N_cells · Pfa per frame on average, within 10 % over 5000 frames (§10.2)', () => {
  const radar = { ...createRadar(0, REFERENCE_RADAR), on: true };
  const random = createRng(5);
  let count = 0;
  for (let k = 0; k < 4 * 5000; k++) count += stepRadar(radar, at(1, 0, 0), [], emptyEnvironment(), 1, SCAN / 4, random).length;
  const expected = 5000 * SENSOR_TUNING.radar.cells * SENSOR_TUNING.radar.pfa;
  expect(Math.abs(count - expected)).toBeLessThan(0.1 * expected);
});

test('a radar on our channel throws plots along its bearing; another channel removes them (§10.5)', () => {
  const beacon = at(9, 0, 20_000, { kind: eObjectKind.Beacon, rcs: 0, aspectDependent: false, radar: { power: 1, channel: 0, ...illumination() } });
  const along = (plots: ReturnType<typeof frames>) => plots.filter((p) => Math.abs(p.bearing - Math.PI / 2) < 0.02).length;
  expect(along(frames(100, [beacon]))).toBeGreaterThan(300);
  expect(along(frames(100, [beacon], emptyEnvironment(), { channel: 1 }))).toBeLessThan(10);
});

test('a jammer hides a target behind its noise and paints a strobe along its bearing', () => {
  const target = at(2, 25_000, 0);
  const jammer = at(3, 40_000, 0, { kind: eObjectKind.JammerBuoy, rcs: 0, aspectDependent: false, jammer: 1 });
  const seen = (plots: ReturnType<typeof frames>) => plots.filter((p) => p.objectId === 2).length;
  expect(seen(frames(200, [target]))).toBeGreaterThan(100);
  expect(seen(frames(200, [target, jammer]))).toBeLessThan(10);
  expect(frames(200, [jammer]).filter((p) => p.objectId === null && Math.abs(p.bearing) < 0.03).length).toBeGreaterThan(200);
});

test('clutter fills a debris field; MTI notches it out, and the asteroid moving with it', () => {
  const environment: Environment = {
    fields: [{ center: { x: 5_000, y: 0 }, radius_km: 1_000, vel: { x: 0.3, y: 0 }, clutterPerFrame: 30 }],
    objects: [], nextId: 1000,
  };
  const rock = at(1001, 5_000, 300, { kind: eObjectKind.Asteroid, aspectDependent: false, vel: { x: 0.3, y: 0 } });
  const inField = (plots: ReturnType<typeof frames>) => plots.filter((p) => Math.hypot(p.pos.x - 5_000, p.pos.y) < 1_100);
  const plain = inField(frames(50, [rock], environment));
  expect(plain.length).toBeGreaterThan(1000);
  expect(plain.some((p) => p.objectId === 1001)).toBe(true);
  const notched = inField(frames(50, [rock], environment, { mti: true }));
  expect(notched.length).toBeLessThan(20);
  expect(notched.some((p) => p.objectId === 1001)).toBe(false);
});

/** Step a frame at a time until the CMS tracks the contact (ACQ → TRK), at most `frames` frames. */
function untilTracked(step: (seconds: number) => void, find: () => Track | undefined, frames = 40): Track {
  for (let i = 0; i < frames && (find()?.acquiring ?? true); i++) step(SCAN);
  const track = find()!;
  expect(trackMode(track, Infinity)).not.toBe(eTrackMode.Acquiring);
  return track;
}

test('radar confirms a target in three frames; ESM adds its bearing; IFF names it only when it answers', () => {
  const { player, raider, step, order } = duel();
  order({ kind: 'radar', on: true });
  step(4 * SCAN);
  let track = player.sensors.tracker.tracks.find((t) => t.key === raider.id)!;
  expect(track.status).toBe('confirmed');
  // Its radar is off: nothing on ESM. (Its radiators may already show faintly on IR.)
  expect(track.sources[0]).toBe('R');
  expect(track.sources).not.toContain('E');
  // ACQ: something may be there. IFF asks it at once; silence says only that it is not ours.
  expect(track.acquiring).toBe(true);
  expect(track.iff).toBeNull();
  // A steady echo takes it to TRK.
  track = untilTracked(step, () => player.sensors.tracker.tracks.find((t) => t.key === raider.id));
  const truth = raider.helm.s.pos;
  expect(Math.hypot(track.pos!.x - truth.x, track.pos!.y - truth.y)).toBeLessThan(3 * Math.hypot(track.errAlong, track.errCross));
  raider.sensors.radar.on = true;
  raider.sensors.radar.channel = 1;
  raider.transponder.on = true;
  step(5);
  track = player.sensors.tracker.tracks.find((t) => t.key === raider.id)!;
  expect(track.sources).toContain('E');
  expect(track.emitter).toBe('radar');
  expect(track.iff).toEqual({ name: 'East Reach Raider', fleetClass: 'corvette', side: 'red', pennant: 'F72', prefix: 'FS', rank: 'III' });
});

test('passive radar ranges a third ship only by an illuminator whose position we know', () => {
  const player = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, createFlightState(eFlightModelId.M8, ePilotKind.BangBang), new PlayerHelm());
  const raider = createSpaceShip(2, { side: eSide.Red, hullNumber: 72 }, createFlightState(eFlightModelId.M8, ePilotKind.BangBang), { orders: () => [] });
  raider.helm.s = { ...raider.helm.s, pos: { x: 6_000, y: 2_500 } };
  raider.sensors.radar.on = true;
  raider.sensors.radar.channel = 1;
  const third = createSpaceShip(3, { side: eSide.Red, hullNumber: 73 }, createFlightState(eFlightModelId.M8, ePilotKind.BangBang), { orders: () => [] });
  // Well off the baseline: an echo right behind the illuminator's direct pulse gives no range.
  third.helm.s = { ...third.helm.s, pos: { x: 6_000, y: 750 } };
  const encounter = createEncounter(4, [player, raider, third]);
  const step = (seconds: number) => { for (let k = 0; k < Math.round(seconds / SIM_DT); k++) stepEncounter(encounter, SIM_DT); };
  // Heard only as a bearing (ESM), the raider gives us no ranges: an echo's delay is only a sum of legs.
  step(300);
  expect(player.sensors.radar.on).toBe(false);
  expect(player.sensors.tracker.tracks.find((t) => t.key === raider.id)?.pos).toBeNull();
  expect(player.sensors.tracker.tracks.find((t) => t.key === third.id)?.sources ?? []).not.toContain('P');
  // While our own radar sees the raider, its pulses range the third ship for us: it lights it once
  // a frame, and our receiver needs its integration time, so give it several minutes.
  for (let look = 0; look < 10; look++) {
    const time = encounter.tick * SIM_DT;
    const offset = { x: raider.helm.s.pos.x - player.helm.s.pos.x, y: raider.helm.s.pos.y - player.helm.s.pos.y };
    updateTracker(player.sensors.tracker, [{
      kind: eRangeSensor.Radar, objectId: raider.id, pos: { ...raider.helm.s.pos }, radial: 0, errRadial: 0.01, amplitude: 1_010, perRcs: 1_000,
      bearing: Math.atan2(offset.y, offset.x), range: Math.hypot(offset.x, offset.y), errAlong: 1, errCross: 1, snr: 1_000, accuracy_km: 1, refinement: 0.1,
    }], [], time, player.helm.s.pos);
    step(60);
  }
  expect(player.sensors.tracker.tracks.some((t) => t.key === third.id && t.sources.includes(eTrackSource.Passive))).toBe(true);
  // Once our radar no longer sees it, the raider is not a known illuminator: the echoes stop ranging.
  // (The third ship's radiators may still give IRST a bearing: no range.)
  step(300);
  expect(player.sensors.tracker.tracks.find((t) => t.key === third.id && t.status !== eTrackStatus.Lost && t.pos !== null)).toBeUndefined();
});

test('a confirmed passive contact cannot query IFF; radar shutdown preserves only the last signed reply', () => {
  const { player, raider, step, order } = duel();
  raider.sensors.radar.on = true;
  raider.transponder.on = true;
  step(60);
  const number = player.sensors.tracker.tracks.find(t => t.key === raider.id && t.status === eTrackStatus.Confirmed)!.number;
  const contact = () => shipView(player).tracks.find(t => t.number === number)!;
  expect(contact().sources).toContain('E');
  expect(contact().iff).toBeUndefined();
  expect(contact().lastIff).toBeUndefined();
  order({ kind: 'radar', on: true });
  // The radar track takes over the ESM track and its number; IFF asks it once confirmed.
  step(4 * SCAN);
  const reply = { name: 'East Reach Raider', fleetClass: 'corvette', side: 'red', pennant: 'F72', prefix: 'FS', rank: 'III' };
  expect(contact().iff).toEqual(reply);
  order({ kind: 'radar', on: false });
  step(SIM_DT);
  expect(contact().iff).toBeUndefined();
  expect(contact().lastIff).toEqual(reply);
});

test('only the designated receiver hears fire control on ESM, without range or identification', () => {
  const { encounter, player, raider, step, order } = duel();
  const observer = createSpaceShip(3, { side: eSide.Neutral, hullNumber: 31 }, createFlightState(eFlightModelId.M8, ePilotKind.BangBang), new PlayerHelm());
  observer.helm.s.pos = { x: 6000, y: 3000 };
  encounter.ships.push(observer);
  order({ kind: 'radar', on: true });
  step(4 * SCAN);
  const number = player.sensors.tracker.tracks.find(t => t.key === raider.id && t.status === eTrackStatus.Confirmed)!.number;
  order({ kind: 'radar', on: false });
  order({ kind: 'fireControl', on: true });
  const interval = SENSOR_TUNING.esm.update_s;
  const contactOn = (receiver: SpaceShip) => receiver.sensors.tracker.tracks.find(t => t.key === player.id)!;
  // When each receiver last heard fire control from us; our IFF bursts are heard by all.
  const fcHeard = (receiver: SpaceShip) => contactOn(receiver).emitters?.find(e => e.kind === eEmitterKind.FireControl)?.heard;
  step(2 * interval);
  expect(fcHeard(raider)).toBeUndefined();
  expect(fcHeard(observer)).toBeUndefined();
  expect(raider.rwr.radarSignal || observer.rwr.radarSignal).toBe(false);
  order({ kind: 'lock', track: number });
  step(SIM_DT);
  expect(raider.rwr).toMatchObject({ lock: true, radarSignal: false });
  // The receiver gives the direction of the locking radar: the bearing from the raider to us.
  const toPlayer = Math.atan2(player.helm.s.pos.y - raider.helm.s.pos.y, player.helm.s.pos.x - raider.helm.s.pos.x);
  expect(raider.rwr.lockBearings).toHaveLength(1);
  expect(raider.rwr.lockBearings[0]).toBeCloseTo(toPlayer, 6);
  expect(raider.rwr.seekerBearings).toEqual([]);
  step(2 * interval);
  const lastHeard = fcHeard(raider);
  expect(lastHeard).toBeDefined();
  const heard = shipView(raider).tracks.find(t => t.number === contactOn(raider).number);
  // Heard as a fire-control set by its pulse pattern.
  expect(heard).toMatchObject({ pos: null, emitter: 'fc', iff: undefined, lastIff: undefined });
  expect(heard!.sources).toContain('E');
  expect(raider.rwr.radarSignal).toBe(true);
  expect(fcHeard(observer)).toBeUndefined();
  expect(observer.rwr).toMatchObject({ lock: false, radarSignal: false });
  order({ kind: 'fireControl', on: false });
  step(2 * interval);
  expect(raider.rwr).toMatchObject({ lock: false, radarSignal: false });
  expect(fcHeard(raider)).toBe(lastHeard);
});

test('DRFM grows three false tracks next to the raider, silent to IFF, for its active period', () => {
  const { player, raider, step, order } = duel();
  order({ kind: 'radar', on: true });
  raider.ew.drfm.requested = true;
  step(5 * SCAN);
  const ghosts = player.sensors.tracker.tracks.filter((t) => t.key >= 1_000_000 && t.status === eTrackStatus.Confirmed);
  expect(ghosts).toHaveLength(raider.blueprint.ew.drfmGhosts);
  for (const ghost of ghosts) {
    expect(ghost.iff).toBeNull();
    const offset = sub(ghost.pos!, raider.helm.s.pos);
    expect(Math.hypot(offset.x, offset.y)).toBeLessThan(SENSOR_TUNING.drfm.rangeSpread_km + 1_000);
  }
  step(raider.blueprint.ew.drfmActive_s + SENSOR_TUNING.tracker.coast_s + 10);
  expect(raider.ew.drfm.ghosts).toHaveLength(0);
  expect(player.sensors.tracker.tracks.filter((t) => t.key >= 1_000_000 && t.status === eTrackStatus.Confirmed)).toHaveLength(0);
});

test('a kit fades from release: the flare over its life, the chaff over its longer one, both drifting', () => {
  const { encounter, player, step, order } = duel();
  player.helm.s.vel = { x: 0.18, y: -0.26 };
  order({ kind: 'chaff' });
  step(SIM_DT);
  const objects = () => encounter.environment.objects;
  const reflector = objects().find(object => object.kind === eObjectKind.Chaff)!;
  const flare = objects().find(object => object.kind === eObjectKind.Flare)!;
  const release = { ...reflector.pos };
  const velocity = { ...reflector.vel };
  const flareVelocity = { ...flare.vel };
  expect(reflector.pos).toEqual(player.helm.s.pos);
  expect(velocity).not.toEqual(player.helm.s.vel);
  expect(flare.pos).toEqual(reflector.pos);
  // One mixed kit: the flare and the chaff leave together at the eject speed relative to the ship.
  expect(flareVelocity).toEqual(velocity);
  expect(Math.hypot(velocity.x - player.helm.s.vel.x, velocity.y - player.helm.s.vel.y)).toBeCloseTo(SENSOR_TUNING.decoyEject_kms, 9);
  const kitRcs = reflector.rcs;
  expect(kitRcs).toBeGreaterThanOrEqual(SENSOR_TUNING.chaff.rcsMin);
  expect(kitRcs).toBeLessThanOrEqual(SENSOR_TUNING.chaff.rcsMax);
  expect(flare.ir).toBe(SENSOR_TUNING.flare.ir);
  const flareLife = SENSOR_TUNING.flare.life_s;
  const chaffLife = SENSOR_TUNING.chaff.life_s;
  step(flareLife / 2);
  expect(flare.ir).toBeCloseTo(SENSOR_TUNING.flare.ir / 2, 6);
  expect(reflector.rcs).toBeCloseTo(kitRcs * (1 - flareLife / 2 / chaffLife), 6);
  expect(flare.vel).toEqual(flareVelocity);
  expect(flare.pos.x).toBeCloseTo(release.x + flareVelocity.x * flareLife / 2, 6);
  expect(flare.pos.y).toBeCloseTo(release.y + flareVelocity.y * flareLife / 2, 6);
  step(flareLife / 2);
  expect(objects()).not.toContain(flare);
  // The chaff outlives the flare, fading, still drifting with the kit.
  expect(objects()).toContain(reflector);
  expect(reflector.vel).toEqual(velocity);
  expect(reflector.pos.x).toBeCloseTo(release.x + velocity.x * flareLife, 6);
  step(chaffLife - flareLife + 1);
  expect(objects()).not.toContain(reflector);
});

test('raw radar plots glow for two game minutes', () => {
  const { player, step, order } = duel();
  order({ kind: 'radar', on: true });
  step(200);
  for (const plot of player.sensors.radar.afterglow) expect(200 - plot.time).toBeLessThanOrEqual(SENSOR_TUNING.radar.afterglow_s + SIM_DT);
  expect(player.sensors.radar.afterglow.some((plot) => 200 - plot.time > 100)).toBe(true);
});

test('a still asteroid seen from a ship flying at 1 km/s gets a still track, not our speed reversed', () => {
  const player = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, createFlightState(eFlightModelId.M8, ePilotKind.BangBang), new PlayerHelm());
  player.helm.s = { ...player.helm.s, vel: { x: 1, y: 0 } };
  player.sensors.radar.on = true;
  const environment = emptyEnvironment();
  environment.objects.push({ id: 1000, kind: eObjectKind.Asteroid, pos: { x: 3_000, y: 4_000 }, vel: { x: 0, y: 0 }, rcs: 256, ir: 0 });
  const encounter = createEncounter(2, [player], environment);
  for (let k = 0; k < Math.round(12 * SCAN / SIM_DT); k++) stepEncounter(encounter, SIM_DT);
  const track = player.sensors.tracker.tracks.find((t) => t.key === 1000)!;
  expect(Math.hypot(track.vel.x, track.vel.y)).toBeLessThan(0.1);
  expect(track.radial).toBeLessThan(-0.3);
});
