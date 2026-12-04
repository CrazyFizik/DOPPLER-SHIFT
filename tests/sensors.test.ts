import { expect, test } from 'vitest';
import { ShipTypeCode } from '../src/sim/ship/registry';
import { bearingColor, CONTACT_COLORS, drawTracks, SOURCE_COLORS } from '../src/render/tracks';
import { RWR_COLORS } from '../src/render/receiverWarning';
import { MISSION_COLOR } from '../src/render/missionMarks';
import { shipView, type TrackView } from '../src/sim/ship/view';
import { contactRows } from '../src/ui/hud';
import { SIM_DT } from '../src/sim/clock';
import type { Environment } from '../src/sim/environment';
import { createRng } from '../src/sim/rng';
import { createEncounter, emptyEnvironment, stepEncounter, type Encounter } from '../src/sim/ship/encounter';
import { createFlightState } from '../src/sim/ship/flightState';
import { applyOrder, createSpaceShip, PlayerHelm, type Order, type SpaceShip } from '../src/sim/ship/spaceShip';
import { stepEsm, stepInfrared } from '../src/sim/sensors/passive';
import { createRadar, stepRadar, lockInterval, type RadarPlot } from '../src/sim/sensors/radar';
import { detectionProbability, esmSnr, radarSnr, thresholdFor, type Signature } from '../src/sim/sensors/signature';
import { createTracker, trackMode, TrackMode, updateTracker, type Track } from '../src/sim/sensors/tracker';
import { SENSOR_TUNING } from '../src/sim/sensors/tuning';
import { sub } from '../src/sim/vec';
import { REFERENCE_RADAR } from './fixtures/radar';

const R_REF = SENSOR_TUNING.radar.rangeRef_km;
const SCAN = SENSOR_TUNING.radar.scan_s;
const T = thresholdFor(SENSOR_TUNING.radar.pfa);

const at = (id: number, x: number, y: number, extra: Partial<Signature> = {}): Signature => ({
  id, kind: 'ship', pos: { x, y }, vel: { x: 0, y: 0 }, heading: Math.PI / 2, rcs: 1, aspectDependent: true, ir: 0,
  throttle: 0, radar: null, jammer: 0, drfm: null, ...extra,
});

/** A search radar on the air, as ESM hears it: the reference corvette set at `power`. */
const searching = (power = 1): Partial<Signature> => ({
  radar: { power, channel: 0, frame_s: SCAN },
  transmissions: [{ kind: 'radar', power, params: { carrier_GHz: 9.4, prf_kHz: 1.2, pulse_us: 20 } }],
});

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

test('Pd curve: 50 % at R_ref and about 83.8 % at 0.7 R_ref for the reference target (§10.1)', () => {
  expect(detectionProbability(radarSnr(R_REF, 1, 1), T)).toBeCloseTo(0.5, 12);
  expect(detectionProbability(radarSnr(0.7 * R_REF, 1, 1), T)).toBeCloseTo(0.838, 3);
});

test('thermal false alarms: N_cells · Pfa per frame on average, within 10 % over 5000 frames (§10.2)', () => {
  const radar = { ...createRadar(0, REFERENCE_RADAR), on: true };
  const random = createRng(5);
  let count = 0;
  for (let k = 0; k < 4 * 5000; k++) count += stepRadar(radar, at(1, 0, 0), [], emptyEnvironment(), 1, SCAN / 4, random).length;
  const expected = 5000 * SENSOR_TUNING.radar.cells * SENSOR_TUNING.radar.pfa;
  expect(Math.abs(count - expected)).toBeLessThan(0.1 * expected);
});

test('a radar on our channel throws plots along its bearing; another channel removes them (§10.5)', () => {
  const beacon = at(9, 0, 20_000, { kind: 'beacon', rcs: 0, aspectDependent: false, radar: { power: 1, channel: 0, frame_s: SCAN } });
  const along = (plots: ReturnType<typeof frames>) => plots.filter((p) => Math.abs(p.bearing - Math.PI / 2) < 0.02).length;
  expect(along(frames(100, [beacon]))).toBeGreaterThan(300);
  expect(along(frames(100, [beacon], emptyEnvironment(), { channel: 1 }))).toBeLessThan(10);
});

test('fire control in standby produces no plots; a held contact is the only source of plots with search off', () => {
  const radar = { ...createRadar(0, REFERENCE_RADAR), fireControlOn: true };
  const own = at(1, 0, 0);
  const contacts = [at(2, 4000, 500), at(3, 3000, 0, { radar: { power: 1, channel: 0, frame_s: SCAN } })];
  const environment = emptyEnvironment();
  const random = createRng(5);
  const observe = (lockKey: number | null) => {
    const plots = [];
    for (let k = 0; k < SCAN / SIM_DT; k++) plots.push(...stepRadar(radar, own, contacts, environment, 1, SIM_DT, random, lockKey));
    return plots;
  };
  expect(observe(null)).toHaveLength(0);
  const lock = observe(2);
  expect(lock.length).toBeGreaterThan(20);
  expect(lock.every(plot => plot.objectId === 2)).toBe(true);
  expect(radar.phase).toBe(0);
  radar.fireControlOn = false;
  expect(observe(2)).toHaveLength(0);
  radar.on = true;
  expect(observe(null).some(plot => plot.objectId === 3)).toBe(true);
});

test('a jammer hides a target behind its noise and paints a strobe along its bearing', () => {
  const target = at(2, 25_000, 0);
  const jammer = at(3, 40_000, 0, { kind: 'jammerBuoy', rcs: 0, aspectDependent: false, jammer: 1 });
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
  const rock = at(1001, 5_000, 300, { kind: 'asteroid', aspectDependent: false, vel: { x: 0.3, y: 0 } });
  const inField = (plots: ReturnType<typeof frames>) => plots.filter((p) => Math.hypot(p.pos.x - 5_000, p.pos.y) < 1_100);
  const plain = inField(frames(50, [rock], environment));
  expect(plain.length).toBeGreaterThan(1000);
  expect(plain.some((p) => p.objectId === 1001)).toBe(true);
  const notched = inField(frames(50, [rock], environment, { mti: true }));
  expect(notched.length).toBeLessThan(20);
  expect(notched.some((p) => p.objectId === 1001)).toBe(false);
});

test('the navigation MTI switch filters the search plot even when fire control measures the same contact on the same tick', () => {
  const own = at(1, 0, 0);
  const target = at(2, 5_000, 0);
  const environment = emptyEnvironment();
  environment.fields.push({ center: target.pos, radius_km: 1_000, vel: target.vel, clutterPerFrame: 0 });
  const sample = (search: boolean, fc: boolean, mti: boolean) => {
    const { player } = duel();
    applyOrder(player, { kind: 'radar', on: search });
    applyOrder(player, { kind: 'fireControl', on: fc });
    applyOrder(player, { kind: 'mti', on: mti });
    const radar = player.sensors.radar;
    radar.lockPhase = lockInterval(radar);
    return stepRadar(radar, own, [target], environment, 1, SIM_DT, createRng(5), target.id)
      .filter(plot => plot.objectId === target.id);
  };
  expect(sample(true, false, false)).toHaveLength(1);
  expect(sample(true, false, true)).toHaveLength(0);
  const fcOnly = sample(false, true, false);
  expect(fcOnly).toHaveLength(1);
  expect(sample(false, true, true)).toEqual(fcOnly);
  const both = sample(true, true, false);
  expect(both).toHaveLength(2);
  expect(sample(true, true, true)).toEqual([both[1]]);
});

test('a radar is heard three times farther than it sees, not through our own plume, and plumes show on IR', () => {
  expect(esmSnr(3 * R_REF, 1)).toBeCloseTo(1, 12);
  const emitter = at(2, 0, -50_000, searching());
  const facingAway = at(1, 0, 0, { heading: Math.PI / 2 });
  expect(stepEsm(facingAway, [emitter], 1, createRng(1))).toHaveLength(1);
  expect(stepEsm({ ...facingAway, throttle: 1 }, [emitter], 1, createRng(1))).toHaveLength(0);
  const burning = at(3, 30_000, 0, { ir: 1 });
  const hits = Array.from({ length: 50 }, (_, i) => stepInfrared(facingAway, [burning], 1, createRng(i)).length);
  expect(hits.filter((n) => n > 0).length).toBeGreaterThan(45);
  expect(stepInfrared(facingAway, [at(4, 30_000, 0)], 1, createRng(2))).toHaveLength(0);
});

function duel(seed = 9): { encounter: Encounter; player: SpaceShip; raider: SpaceShip; step: (seconds: number) => void; order: (o: Order) => void } {
  const player = createSpaceShip(1, { side: 'blue', hullNumber: 11 }, createFlightState('m8', 'bangBang'), new PlayerHelm());
  const raiderFlight = createFlightState('m8', 'bangBang');
  raiderFlight.s = { ...raiderFlight.s, pos: { x: 12_000, y: 5_000 }, vel: { x: -0.5, y: 0 } };
  const raider = createSpaceShip(2, { side: 'red', hullNumber: 72, name: 'East Reach Raider' }, raiderFlight, { orders: () => [] });
  raider.transponder.on = false;
  const encounter = createEncounter(seed, [player, raider]);
  const step = (seconds: number): void => {
    for (let k = 0; k < Math.round(seconds / SIM_DT); k++) stepEncounter(encounter, SIM_DT);
  };
  return { encounter, player, raider, step, order: (o) => (player.controller as PlayerHelm).push(o) };
}

/** Step a frame at a time until the CMS tracks the contact (ACQ → TRK), at most `frames` frames. */
function untilTracked(step: (seconds: number) => void, find: () => Track | undefined, frames = 40): Track {
  for (let i = 0; i < frames && (find()?.acquiring ?? true); i++) step(SCAN);
  const track = find()!;
  expect(trackMode(track, Infinity)).not.toBe(TrackMode.Acquiring);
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
  const player = createSpaceShip(1, { side: 'blue', hullNumber: 11 }, createFlightState('m8', 'bangBang'), new PlayerHelm());
  const raider = createSpaceShip(2, { side: 'red', hullNumber: 72 }, createFlightState('m8', 'bangBang'), { orders: () => [] });
  raider.helm.s = { ...raider.helm.s, pos: { x: 12_000, y: 5_000 } };
  raider.sensors.radar.on = true;
  raider.sensors.radar.channel = 1;
  const third = createSpaceShip(3, { side: 'red', hullNumber: 73 }, createFlightState('m8', 'bangBang'), { orders: () => [] });
  // Well off the baseline: an echo right behind the illuminator's direct pulse gives no range.
  third.helm.s = { ...third.helm.s, pos: { x: 12_000, y: 1_500 } };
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
      kind: 'radar', objectId: raider.id, pos: { ...raider.helm.s.pos }, radial: 0, errRadial: 0.01, amplitude: 1_010, perRcs: 1_000,
      bearing: Math.atan2(offset.y, offset.x), range: Math.hypot(offset.x, offset.y), errAlong: 1, errCross: 1, snr: 1_000, accuracy_km: 1, refinement: 0.1,
    }], [], time, player.helm.s.pos);
    step(60);
  }
  expect(player.sensors.tracker.tracks.some((t) => t.key === third.id && t.sources.includes('P'))).toBe(true);
  // Once our radar no longer sees it, the raider is not a known illuminator: the echoes stop ranging.
  // (The third ship's radiators may still give IRST a bearing: no range.)
  step(300);
  expect(player.sensors.tracker.tracks.find((t) => t.key === third.id && t.status !== 'lost' && t.pos !== null)).toBeUndefined();
});

test('a confirmed passive contact cannot query IFF; radar shutdown preserves only the last signed reply', () => {
  const { player, raider, step, order } = duel();
  raider.sensors.radar.on = true;
  raider.transponder.on = true;
  step(60);
  const number = player.sensors.tracker.tracks.find(t => t.key === raider.id && t.status === 'confirmed')!.number;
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
  const observer = createSpaceShip(3, { side: 'neutral', hullNumber: 31 }, createFlightState('m8', 'bangBang'), new PlayerHelm());
  observer.helm.s.pos = { x: 6000, y: 3000 };
  encounter.ships.push(observer);
  order({ kind: 'radar', on: true });
  step(4 * SCAN);
  const number = player.sensors.tracker.tracks.find(t => t.key === raider.id && t.status === 'confirmed')!.number;
  order({ kind: 'radar', on: false });
  order({ kind: 'fireControl', on: true });
  const interval = SENSOR_TUNING.esm.update_s;
  const contactOn = (receiver: SpaceShip) => receiver.sensors.tracker.tracks.find(t => t.key === player.id)!;
  const lastAtTarget = contactOn(raider).lastBearing;
  const lastAtObserver = contactOn(observer).lastBearing;
  step(2 * interval);
  expect(contactOn(raider).lastBearing).toBe(lastAtTarget);
  expect(contactOn(observer).lastBearing).toBe(lastAtObserver);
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
  const lastHeard = contactOn(raider).lastBearing;
  expect(lastHeard).toBeGreaterThan(lastAtTarget);
  const heard = shipView(raider).tracks.find(t => t.number === contactOn(raider).number);
  // Heard as a fire-control set by its pulse pattern.
  expect(heard).toMatchObject({ pos: null, emitter: 'fc', iff: undefined, lastIff: undefined });
  expect(heard!.sources).toContain('E');
  expect(raider.rwr.radarSignal).toBe(true);
  expect(contactOn(observer).lastBearing).toBe(lastAtObserver);
  expect(observer.rwr).toMatchObject({ lock: false, radarSignal: false });
  order({ kind: 'fireControl', on: false });
  step(2 * interval);
  expect(raider.rwr).toMatchObject({ lock: false, radarSignal: false });
  expect(contactOn(raider).lastBearing).toBe(lastHeard);
});

test('DRFM grows three false tracks next to the raider, silent to IFF, for its active period', () => {
  const { player, raider, step, order } = duel();
  order({ kind: 'radar', on: true });
  raider.ew.drfm.requested = true;
  step(5 * SCAN);
  const ghosts = player.sensors.tracker.tracks.filter((t) => t.key >= 1_000_000 && t.status === 'confirmed');
  expect(ghosts).toHaveLength(raider.blueprint.ew.drfmGhosts);
  for (const ghost of ghosts) {
    expect(ghost.iff).toBeNull();
    const offset = sub(ghost.pos!, raider.helm.s.pos);
    expect(Math.hypot(offset.x, offset.y)).toBeLessThan(SENSOR_TUNING.drfm.rangeSpread_km + 1_000);
  }
  step(raider.blueprint.ew.drfmActive_s + SENSOR_TUNING.tracker.coast_s + 10);
  expect(raider.ew.drfm.ghosts).toHaveLength(0);
  expect(player.sensors.tracker.tracks.filter((t) => t.key >= 1_000_000 && t.status === 'confirmed')).toHaveLength(0);
});

test('each CHAFF kit releases one reflector and one flare; an empty dispenser releases nothing', () => {
  const { encounter, player, step, order } = duel();
  const kits = player.blueprint.ew.decoyKits;
  expect(shipView(player).ew.chaff).toBe(kits);
  for (let i = 0; i < kits + 1; i++) order({ kind: 'chaff' });
  step(SIM_DT);
  expect(shipView(player).ew.chaff).toBe(0);
  const objects = encounter.environment.objects;
  expect(objects.filter(object => object.kind === 'chaff')).toHaveLength(kits);
  expect(objects.filter(object => object.kind === 'flare')).toHaveLength(kits);
  expect(new Set(objects.map(object => object.id)).size).toBe(2 * kits);
  step(SIM_DT);
  expect(encounter.environment.objects).toHaveLength(2 * kits);
});

test('a kit fades from release: the flare over its life, the chaff over its longer one, both drifting', () => {
  const { encounter, player, step, order } = duel();
  player.helm.s.vel = { x: 0.18, y: -0.26 };
  order({ kind: 'chaff' });
  step(SIM_DT);
  const objects = () => encounter.environment.objects;
  const reflector = objects().find(object => object.kind === 'chaff')!;
  const flare = objects().find(object => object.kind === 'flare')!;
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

test('a bearing-only track turns smoothly: its bearing error shrinks with the smoothing time', () => {
  const tracker = createTracker();
  const random = createRng(3);
  const emitter = at(2, 50_000, 0, searching());
  const own = at(1, 0, 0, { heading: 0 });
  const bearings: number[] = [];
  for (let k = 1; k <= 1200; k++) {
    updateTracker(tracker, [], stepEsm(own, [emitter], 1, random), k, own.pos);
    bearings.push(tracker.tracks[0].bearing);
  }
  const plotSigma = 2 * Math.PI / 180 / Math.sqrt(esmSnr(50_000, 1));
  const tail = bearings.slice(900);
  const rms = Math.sqrt(tail.reduce((sum, b) => sum + b * b, 0) / tail.length);
  expect(rms).toBeLessThan(plotSigma / 3);
  const steps = tail.slice(1).map((b, i) => Math.abs(b - tail[i]));
  expect(Math.max(...steps)).toBeLessThan(plotSigma);
});

test('raw radar plots glow for two game minutes', () => {
  const { player, step, order } = duel();
  order({ kind: 'radar', on: true });
  step(200);
  for (const plot of player.sensors.radar.afterglow) expect(200 - plot.time).toBeLessThanOrEqual(SENSOR_TUNING.radar.afterglow_s + SIM_DT);
  expect(player.sensors.radar.afterglow.some((plot) => 200 - plot.time > 100)).toBe(true);
});

test('the same seed gives the same tracks', () => {
  const runs = [duel(), duel()];
  for (const run of runs) {
    run.order({ kind: 'radar', on: true });
    run.step(30);
  }
  expect(runs[0].player.sensors.tracker.tracks).toEqual(runs[1].player.sensors.tracker.tracks);
});

test.each([
  ['neutral', '#d8dadd'], ['red', '#ff766d'], ['blue', '#78b5ff'], [undefined, '#83a48b'],
] as const)('the %s contact uses one affiliation colour on both instruments while Vr keeps its sign', (side, color) => {
  const view = shipView(duel().player, null);
  const camera = { center: { x: 0, y: 0 }, kmPerPx: 1, widthPx: 100, heightPx: 100, followOffset: null };
  for (const [radial, signed] of [[-0.75, '−0.75'], [0.75, '+0.75']] as const) {
    const track: TrackView = { number: 1, pos: { x: 10, y: 5 }, vel: { x: 0, y: 0 }, radial, sources: ['R'],
      status: 'confirmed', errAlong: 0, errCross: 0, bearing: 0, origin: { x: 0, y: 0 }, age: 0,
      uncertainty: 0, mature: false, iff: side ? { side, name: 'Relay Tender', fleetClass: 'corvette', prefix: ShipTypeCode.FS, pennant: 'F31' } : null };
    const observed = { ...view, tracks: [track] };
    const strokes: string[] = [];
    const ctx = { strokeStyle: '', save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, rect() {},
      arc() {}, closePath() {}, setLineDash() {}, fillText() {}, stroke() { strokes.push(this.strokeStyle); } };
    drawTracks(ctx as unknown as CanvasRenderingContext2D, camera, observed);
    expect(strokes).toEqual([color, color]);
    const [row] = contactRows(observed);
    expect(row.color).toBe(color);
    expect(row.cells[4]).toBe(signed);
  }
});

test('a still asteroid seen from a ship flying at 1 km/s gets a still track, not our speed reversed', () => {
  const player = createSpaceShip(1, { side: 'blue', hullNumber: 11 }, createFlightState('m8', 'bangBang'), new PlayerHelm());
  player.helm.s = { ...player.helm.s, vel: { x: 1, y: 0 } };
  player.sensors.radar.on = true;
  const environment = emptyEnvironment();
  environment.objects.push({ id: 1000, kind: 'asteroid', pos: { x: 3_000, y: 4_000 }, vel: { x: 0, y: 0 }, rcs: 1, ir: 0 });
  const encounter = createEncounter(2, [player], environment);
  for (let k = 0; k < Math.round(12 * SCAN / SIM_DT); k++) stepEncounter(encounter, SIM_DT);
  const track = player.sensors.tracker.tracks.find((t) => t.key === 1000)!;
  expect(Math.hypot(track.vel.x, track.vel.y)).toBeLessThan(0.1);
  expect(track.radial).toBeLessThan(-0.3);
});

test('a LOCK searches our estimate of the target, not the target: outside that area nothing answers', () => {
  const own = at(1, 0, 0);
  const target = at(2, 4_000, 0);
  const environment = emptyEnvironment();
  const lockPlots = (aim: { pos: { x: number; y: number }; uncertainty: number }) => {
    const radar = { ...createRadar(0, REFERENCE_RADAR), fireControlOn: true };
    const random = createRng(9);
    const plots = [];
    for (let k = 0; k < 120 / SIM_DT; k++) plots.push(...stepRadar(radar, own, [target], environment, 1, SIM_DT, random, target.id, aim));
    return plots.filter((plot) => plot.objectId === target.id).length;
  };
  // A good estimate: the dwell finds it. A wide one that still covers it: found, at a cost in SNR.
  expect(lockPlots({ pos: { x: 4_000, y: 30 }, uncertainty: 10 })).toBeGreaterThan(10);
  expect(lockPlots({ pos: { x: 4_000, y: 600 }, uncertainty: 500 })).toBeGreaterThan(10);
  // A virtual target that has drifted away from the real one: the beam looks at empty space.
  expect(lockPlots({ pos: { x: 4_000, y: 1_500 }, uncertainty: 100 })).toBe(0);
});

test('a bearing takes the colour of the sensor that gives it, never an affiliation, RWR or task colour', () => {
  expect(bearingColor({ sources: ['I'] }, 'hostile')).toBe(SOURCE_COLORS.I);
  expect(bearingColor({ sources: ['I', 'E'] }, 'hostile')).toBe(SOURCE_COLORS.E);
  expect(bearingColor({ sources: ['R', 'I'] }, 'hostile')).toBe(SOURCE_COLORS.I);
  // Radar and passive radar draw no line of their own: the affiliation colour stands in.
  expect(bearingColor({ sources: ['R'] }, 'hostile')).toBe(CONTACT_COLORS.hostile);
  const taken = new Set<string>([...Object.values(CONTACT_COLORS), ...Object.values(RWR_COLORS), MISSION_COLOR]);
  for (const colour of Object.values(SOURCE_COLORS)) expect(taken.has(colour)).toBe(false);
  expect(new Set(Object.values(SOURCE_COLORS)).size).toBe(2);
});

test('track numbers stay short: a new contact takes the smallest free number, never one a round in flight follows', () => {
  const tracker = createTracker();
  const plot = (objectId: number) => ({ kind: 'radar' as const, objectId, pos: { x: 100 * objectId, y: 0 }, radial: 0, errRadial: 0.01, amplitude: 20, perRcs: 10, bearing: 0,
    range: 100 * objectId, errAlong: 1, errCross: 1, snr: 10, accuracy_km: 1, refinement: 0.02 });
  updateTracker(tracker, [plot(1), plot(2), plot(3)], [], 0, { x: 0, y: 0 });
  expect(tracker.tracks.map((t) => t.number)).toEqual([1, 2, 3]);
  // Track 2 is gone: the next contact takes its number.
  tracker.tracks = tracker.tracks.filter((t) => t.number !== 2);
  updateTracker(tracker, [plot(4)], [], 1, { x: 0, y: 0 });
  expect(tracker.tracks.find((t) => t.key === 4)?.number).toBe(2);
  // A number our torpedo still follows is skipped.
  tracker.tracks = tracker.tracks.filter((t) => t.number !== 1);
  tracker.reserved = new Set([1]);
  updateTracker(tracker, [plot(5)], [], 2, { x: 0, y: 0 });
  expect(tracker.tracks.find((t) => t.key === 5)?.number).toBe(4);
});

test('a contact recovered before its old LOST entry expires keeps its new number and receives subsequent plots', () => {
  const tracker = createTracker();
  const origin = { x: 0, y: 0 };
  const plot: RadarPlot = {
    kind: 'radar', objectId: 7, pos: { x: 4_000, y: 0 }, radial: 0, errRadial: 0.01, amplitude: 20, perRcs: 10, bearing: 0,
    range: 4_000, errAlong: 1, errCross: 1, snr: 10, accuracy_km: 1, refinement: 0.02,
  };
  // A steady echo long enough for TRK: only a tracked contact is remembered after its echo goes.
  const lostAt = SENSOR_TUNING.tracker.lost_s + 221;
  for (let time = 0; time <= 220; time += 10) updateTracker(tracker, [plot], [], time, origin);
  updateTracker(tracker, [], [], lostAt, origin);
  updateTracker(tracker, [plot], [], lostAt + 1, origin);
  expect(tracker.tracks.map(({ number, status }) => [number, status])).toEqual([[1, 'lost'], [2, 'tentative']]);

  const expiredAt = lostAt + SENSOR_TUNING.tracker.lostShown_s + 1;
  for (const time of [expiredAt - 120, expiredAt - 60, expiredAt]) updateTracker(tracker, [plot], [], time, origin);
  // Another echo elsewhere, outside the track's gates, starts a track of its own.
  updateTracker(tracker, [{ ...plot, objectId: 8, pos: { x: 0, y: 4_000 }, bearing: Math.PI / 2 }], [], expiredAt + 1, origin);
  expect(tracker.tracks.map(({ key, number, status }) => [key, number, status])).toEqual([[7, 2, 'confirmed'], [8, 1, 'tentative']]);
});
