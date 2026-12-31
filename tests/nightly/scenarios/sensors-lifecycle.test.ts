import { CmsTuning } from '../../../src/sim/sensors/units/CmsTuning';
import '../../fixtures/coldShips';
import type { ContactRecord } from '../../../src/sim/sensors/picture/ContactRecord';
import { expect, test } from 'vitest';
import { shipView } from '../../../src/sim/ship/view';
import { SHIPS } from '../../../src/sim/blueprints';
import { SIM_DT } from '../../../src/sim/clock';
import { chaffEnvelope } from '../../../src/sim/environment';
import { createEncounter, emptyEnvironment, encounterTime, stepEncounter } from '../../../src/sim/ship/encounter';
import { createFlightState } from '../../../src/sim/ship/flightState';
import { applyOrder, createSpaceShip, PlayerHelm, type SpaceShip } from '../../../src/sim/ship/spaceShip';
import { SensorTuning } from '../../../src/sim/sensors/SensorTuning';
import { scale, sub } from '../../../src/sim/vec';
import { frame } from '../../sensors/contacts/sample-looks';
import { duel } from '../../fixtures/sensors';
import { eShipRank, eShipType, eShipTypeCode, eSide } from '../../../src/sim/ship/enums';
import type { InterrogationReply } from '../../../src/sim/ship/registry';
import { eStandardIdentity, eEmitterKind, eObservationChannel, eRangeSensor, eObjectKind, eTrackMode, eTrackSource, eTrackStatus } from '../../../src/sim/sensors/enums';
import { eFlightModelId, ePilotKind } from '../../../src/sim/flight/enums';


const SCAN = SensorTuning.radar.scan_s;

function ExpectedReply(ship: SpaceShip): InterrogationReply
{
  return {
    name: 'East Reach Raider', shipType: eShipType.Corvette, shipClass: ship.blueprint.name, publicOnly: true,
    side: eSide.Red, pennant: 'F72', prefix: eShipTypeCode.FS, rank: eShipRank.III,
  };
}

/** Step a frame at a time until the CMS tracks the contact (ACQ → TRK), at most `frames` frames. */
function untilTracked(step: (seconds: number) => void, find: () => ContactRecord | undefined, frames = 40): ContactRecord {
  let track = find();
  for (let i = 0; i < frames && (!track || track.mode === eTrackMode.Acquiring); i++) {
    step(SCAN);
    track = find();
  }
  if (!track) throw new Error('Track never appeared');
  expect(track.mode).not.toBe(eTrackMode.Acquiring);
  return track;
}

test('a confirmed search fix opens in ACQ, reaches TRK with more looks and still needs an IFF reply', () => {
  const { player, raider, step, order } = duel();
  order({ kind: 'radar', on: true });
  // Three visits at bridge scale earn the first fix, or a few more for a fainter echo.
  order({ kind: 'radarRange', km: 20_000 });
  const find = () => player.sensors.contacts.Records.find((t) => t.key === raider.id && t.pos);
  for (let i = 0; i < 4 * SCAN && !find(); i++) step(1);
  let track = find()!;
  expect(track.status).toBe('confirmed');
  // Its radar is off: nothing on ESM. (Its radiators may already show faintly on IR.)
  expect(track.sources[0]).toBe('R');
  expect(track.sources).not.toContain('E');
  // Interrogation starts on acquisition. Silence gives no evidence of allegiance.
  expect(track.quality).toBeLessThan(CmsTuning.Tracking);
  expect(track.mode).toBe(eTrackMode.Acquiring);
  expect(track.iff).toBeNull();
  const openingError = track.uncertainty;
  order({ kind: 'fireControl', on: true });
  order({ kind: 'lock', track: track.number });
  step(3 * SCAN);
  track = untilTracked(step, () => player.sensors.contacts.Records.find((t) => t.key === raider.id));
  expect(track.mode).toBe(eTrackMode.Tracking);
  expect(track.quality).toBeGreaterThanOrEqual(CmsTuning.Tracking);
  expect(track.uncertainty).toBeLessThan(openingError);
  expect(track.iff).toBeNull();
  const truth = raider.helm.s.pos;
  expect(Math.hypot(track.pos!.x - truth.x, track.pos!.y - truth.y)).toBeLessThan(3 * Math.hypot(track.errAlong, track.errCross));
  raider.sensors.radar.on = true;
  raider.sensors.radar.channel = 1;
  raider.transponder.Switch(true);
  step(5);
  track = player.sensors.contacts.Records.find((t) => t.key === raider.id)!;
  expect(track.sources).toContain('E');
  expect(track.emitter).toBe('radar');
  expect(track.iff).toStrictEqual(ExpectedReply(raider));
});

test('passive radar ranges a third ship only by an illuminator whose position we know', () => {
  const player = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, createFlightState(eFlightModelId.M8, ePilotKind.BangBang), new PlayerHelm());
  const raider = createSpaceShip(2, { side: eSide.Red, hullNumber: 72 }, createFlightState(eFlightModelId.M8, ePilotKind.BangBang), { orders: () => [] });
  raider.helm.s = { ...raider.helm.s, pos: { x: 3_000, y: 1_250 } };
  raider.sensors.radar.on = true;
  raider.sensors.radar.channel = 1;
  const third = createSpaceShip(3, { side: eSide.Red, hullNumber: 73 }, createFlightState(eFlightModelId.M8, ePilotKind.BangBang), { orders: () => [] });
  // Well off the baseline: an echo right behind the illuminator's direct pulse gives no range. Both
  // legs are well inside the receiver's reach, so the test follows the channel and not a lucky echo.
  third.helm.s = { ...third.helm.s, pos: { x: 3_000, y: 375 } };
  const encounter = createEncounter(4, [player, raider, third]);
  const step = (seconds: number) => { for (let k = 0; k < Math.round(seconds / SIM_DT); k++) stepEncounter(encounter, SIM_DT); };
  // Heard only as a bearing (ESM), the raider gives us no ranges: an echo's delay is only a sum of legs.
  step(300);
  expect(player.sensors.radar.on).toBe(false);
  expect(player.sensors.contacts.Records.find((t) => t.key === raider.id)?.pos).toBeNull();
  expect(player.sensors.contacts.Records.find((t) => t.key === third.id)?.sources ?? []).not.toContain('P');
  // While our own radar sees the raider, its pulses range the third ship for us: it lights it once
  // a frame, and our receiver needs its integration time, so give it several minutes.
  for (let look = 0; look < 10; look++) {
    const time = encounter.tick * SIM_DT;
    const offset = { x: raider.helm.s.pos.x - player.helm.s.pos.x, y: raider.helm.s.pos.y - player.helm.s.pos.y };
    const log = frame(time, 60);
    log.Hit({
      kind: eRangeSensor.Radar, objectId: raider.id, pos: { ...raider.helm.s.pos }, radial: 0, errRadial: 0.01, amplitude: 1_010, perRcs: 1_000,
      bearing: Math.atan2(offset.y, offset.x), range: Math.hypot(offset.x, offset.y), errAlong: 1, errCross: 1, snr: 1_000, accuracy_km: 1, refinement: 0.1,
    });
    player.sensors.contacts.Integrate(log.Looks, time, player.helm.s, id => id === raider.id ? raider.helm.s : undefined);
    step(60);
  }
  expect(player.sensors.contacts.Records.some((t) => t.key === third.id && t.sources.includes(eTrackSource.Passive))).toBe(true);
  // The illuminator remains usable through the radar source's own recency window.
  const lastRadar = player.sensors.contacts.RecordByKey(raider.id)!.sourceSeen[eTrackSource.Radar]!;
  const ttl = CmsTuning.SourceRecent_s[eTrackSource.Radar];
  const last = () => player.sensors.contacts.Records.find(t => t.key === third.id)?.sourceSeen[eTrackSource.Passive];
  expect(last()).toBeDefined();
  step(ttl);
  const lastSeen = last();
  expect(lastSeen).toBeLessThanOrEqual(lastRadar + ttl);
  // Independent observations can maintain the contact without refreshing the expired channel.
  step(300 - ttl);
  const record = player.sensors.contacts.Records.find(t => t.key === third.id)!;
  expect(record.sourceSeen[eTrackSource.Passive]).toBe(lastSeen);
  expect(record.lastUpdate).toBeGreaterThan(lastSeen!);
  expect(shipView(player).tracks.find(t => t.number === record.number)!.sources).not.toContain(eTrackSource.Passive);
});

test.each([
    [1, 120], [SIM_DT, 120],
    [1, 410], [SIM_DT, 410],
])('a fleet mate at step %s returns in radio silence after a gap of %s s', (dt, gap) =>
{
    const observer = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11, blueprint: SHIPS.burevestnik }, new PlayerHelm());
    const ally = createSpaceShip(2, { side: eSide.Blue, hullNumber: 14, blueprint: SHIPS.burevestnik }, new PlayerHelm());
    ally.helm.s.pos = { x: 1000, y: 0 };
    ally.helm.s.vel = { x: 4.4, y: 0 };
    observer.transponder.Switch(false);
    ally.transponder.Switch(false);
    applyOrder(observer, { kind: 'radar', on: true });
    applyOrder(observer, { kind: 'fireControl', on: true });
    applyOrder(observer, { kind: 'radarRange', km: 13000 });
    const world = createEncounter(7, [observer, ally]);
    const advance = (seconds: number) =>
    {
        for (let i = 0; i < Math.round(seconds / dt); i++) stepEncounter(world, dt);
        return observer.sensors.contacts.RecordByKey(ally.id)!;
    };
    applyOrder(observer, { kind: 'lock', track: advance(60).number });
    const seen = advance(120);
    expect(seen.mode).toBe(eTrackMode.Tracking);
    expect(seen.iff?.pennant).toBe('F14');
    const reference = seen.reference;
    const last = seen.replyAt;
    const remembered = (row: ContactRecord) =>
    {
        expect(row.reference).toBe(reference);
        expect(row.replyAt).toBe(last);
        expect(row.lastIff?.pennant).toBe('F14');
        expect(row.identity).toBe(eStandardIdentity.Friend);
        expect(row.classGuess).toBe('Corvette');
        expect(row.rankGuess).toBe(eShipRank.III);
    };
    // The bridge receives no looks or messages during the missing leg.
    world.Depart(world.ships.at(-1)!.id);
    const coast = advance(120);
    expect(coast.mode).toBe(eTrackMode.DeadReckoning);
    expect(coast.iff).toBeUndefined();
    remembered(coast);
    if (gap > 120)
    {
        const lost = advance(gap - 120);
        expect(lost.mode).toBe(eTrackMode.Lost);
        expect(lost.quality).toBe(0);
        expect(lost.iff).toBeUndefined();
        remembered(lost);
    }
    ally.helm.s.pos.x += gap * ally.helm.s.vel.x;
    ally.units.avionics.comms.SetSwitchedOff(true);
    world.Join(ally);
    const silent = advance(120);
    expect(silent.mode).toBe(eTrackMode.Tracking);
    expect(silent.iff).toBeNull();
    if (gap === 120) remembered(silent);
    else
    {
        // Reacquisition preserves learned hull facts but needs a new authenticated reply.
        expect(silent.reference).toBe(reference);
        expect(silent.lastIff).toBeUndefined();
        expect(silent.replyAt).toBeUndefined();
        expect(silent.identity).toBe(eStandardIdentity.AssumedFriend);
        expect(silent.classGuess).toBe('Corvette');
        expect(silent.rankGuess).toBe(eShipRank.III);
    }
    ally.units.avionics.comms.SetSwitchedOff(false);
    const restored = advance(120);
    expect(restored.reference).toBe(reference);
    expect(restored.identity).toBe(eStandardIdentity.Friend);
    expect(restored.iff?.pennant).toBe('F14');
    expect(restored.replyAt).toBeGreaterThan(last!);
});

test('only an active interrogator gets a direct answer and shutdown preserves its public origin', () => {
  const { player, raider, step, order } = duel();
  raider.sensors.radar.on = true;
  raider.transponder.Switch(true);
  step(60);
  const number = player.sensors.contacts.Records.find(t => t.key === raider.id && t.status === eTrackStatus.Confirmed)!.number;
  const contact = () => shipView(player).tracks.find(t => t.number === number)!;
  expect(contact().sources).toContain('E');
  expect(contact().iff).toBeUndefined();
  expect(contact().lastIff).toBeUndefined();
  order({ kind: 'radar', on: true });
  // The radar track takes over the ESM track and its number; IFF asks it once confirmed.
  step(4 * SCAN);
  const reply = ExpectedReply(raider);
  expect(contact().iff).toStrictEqual(reply);
  order({ kind: 'radar', on: false });
  step(SIM_DT);
  expect(contact().iff).toBeUndefined();
  expect(contact().lastIff).toStrictEqual(reply);
});

test('only the designated receiver hears fire control on ESM, without range or identification', () => {
  const { encounter, player, raider, step, order } = duel();
  const observer = createSpaceShip(3, { side: eSide.Neutral, hullNumber: 31 }, createFlightState(eFlightModelId.M8, ePilotKind.BangBang), new PlayerHelm());
  observer.helm.s.pos = { x: 6000, y: 3000 };
  encounter.Join(observer);
  order({ kind: 'radar', on: true });
  step(4 * SCAN);
  const number = player.sensors.contacts.Records.find(t => t.key === raider.id && t.status === eTrackStatus.Confirmed)!.number;
  order({ kind: 'radar', on: false });
  order({ kind: 'fireControl', on: true });
  const interval = SensorTuning.esm.update_s;
  const contactOn = (receiver: SpaceShip) => receiver.sensors.contacts.Records.find(t => t.key === player.id)!;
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

test.each([true, false])('DRFM images need their own three returns and cannot answer IFF, close pass %s', close => {
  const { player, raider, step, order } = duel();
  order({ kind: 'radar', on: true });
  // One channel pulls the designated echo. Only the resolved secondary replies can open separate tracks.
  if (close) {
    raider.helm.s.pos = scale(raider.helm.s.pos, 2_500 / 6_000);
    order({ kind: 'radarRange', km: 20_000 });
  }
  raider.ew.drfm.requested = true;
  // A channel can separate a sweep later than its neighbour. Count its own resolved returns.
  const returns = new Map<number, number>();
  for (let i = 0; i < Math.round(raider.blueprint.ew.drfmActive_s / SIM_DT); i++) {
    step(SIM_DT);
    for (const look of player.Cms.Looks) {
      if (look.Channel !== eObservationChannel.Search || !look.Detected || look.Source === null || look.Source < 1_000_000) continue;
      const count = (returns.get(look.Source) ?? 0) + 1;
      returns.set(look.Source, count);
      const image = player.sensors.contacts.RecordByKey(look.Source);
      if (count < CmsTuning.Run) expect(image?.status).not.toBe(eTrackStatus.Confirmed);
      if (count === CmsTuning.Run) {
        expect(image?.status).toBe(eTrackStatus.Confirmed);
        expect(image?.updates).toBe(1); // Only the opening fix has fed the motion estimate.
      }
    }
  }
  const ghosts = player.sensors.contacts.Records.filter((t) => t.key >= 1_000_000 && t.status === eTrackStatus.Confirmed);
  // With the fast tactical pull-off and distinct false-target channels, both secondary replies
  // separate out of the skin cell and earn their own 3-of-3 confirmation without answering IFF.
  const parent = player.sensors.contacts.RecordByKey(raider.id);
  expect(parent?.status).toBe(eTrackStatus.Confirmed);
  expect(ghosts).toHaveLength(2);
  for (const ghost of ghosts) {
    expect(returns.get(ghost.key)).toBeGreaterThanOrEqual(CmsTuning.Run);
    expect(ghost.iff).toBeNull();
    const offset = sub(ghost.pos!, raider.helm.s.pos);
    expect(Math.hypot(offset.x, offset.y)).toBeLessThan(SensorTuning.drfm.rangeSpread_km + 1_000);
  }
  // Nobody holds them now, but the mode follows the error, not the last echo.
  step(15 * 60);
  expect(raider.ew.drfm.ghosts).toHaveLength(0);
  expect(player.sensors.contacts.Records.filter((t) => t.key >= 1_000_000 && t.status === eTrackStatus.Confirmed)).toHaveLength(0);
});

test('a kit fades from release: the flare over its life, the chaff blooms and disperses over its longer one, both drifting', () => {
  const { encounter, player, step, order } = duel();
  player.helm.s.vel = { x: 0.18, y: -0.26 };
  order({ kind: 'chaff' });
  step(player.blueprint.cmee.interval_s);
  player.Cmee.Abort(); // Follow one pair to expiry.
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
  expect(Math.hypot(velocity.x - player.helm.s.vel.x, velocity.y - player.helm.s.vel.y)).toBeCloseTo(player.blueprint.cmee.eject_kms, 9);
  // The kit's peak: the cloud blooms towards it within seconds, then disperses.
  const kitRcs = reflector.initial!;
  expect(kitRcs).toBe(player.blueprint.cmee.rcs_m2);
  expect(reflector.rcs).toBeLessThan(kitRcs);
  expect(flare.ir).toBe(SensorTuning.flare.ir);
  const { flareLife_s: flareLife, chaffLife_s: chaffLife } = player.blueprint.cmee;
  step(flareLife / 2);
  expect(flare.ir).toBeCloseTo(SensorTuning.flare.ir / 2, 6);
  expect(reflector.rcs).toBeCloseTo(kitRcs * chaffEnvelope(encounter.tick * SIM_DT - reflector.born!, chaffLife), 6);
  expect(reflector.rcs).toBeGreaterThan(kitRcs * SensorTuning.classifier.faded);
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

test('each raw radar plot ages from its own sweep and expires after the display interval', () => {
  const { player, encounter, order } = duel();
  order({ kind: 'radar', on: true });
  for (let t = 0; t < SCAN; t++) stepEncounter(encounter, 1);
  const first = player.sensors.radar.afterglow[0];
  expect(first).toBeDefined();
  const expires = first.time + SensorTuning.radar.afterglow_s;
  while (encounterTime(encounter) < expires - 1) stepEncounter(encounter, 1);
  expect(player.sensors.radar.afterglow).toContain(first);
  stepEncounter(encounter, 1);
  stepEncounter(encounter, 1);
  expect(player.sensors.radar.afterglow).not.toContain(first);
  expect(player.sensors.radar.afterglow.length).toBeGreaterThan(0);
});

test('a still asteroid seen from a ship flying at 1 km/s gets a still track, not our speed reversed', () => {
  const player = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, createFlightState(eFlightModelId.M8, ePilotKind.BangBang), new PlayerHelm());
  player.helm.s = { ...player.helm.s, vel: { x: 1, y: 0 } };
  player.sensors.radar.on = true;
  const environment = emptyEnvironment();
  environment.objects.push({ id: 1000, kind: eObjectKind.Asteroid, pos: { x: 3_000, y: 4_000 }, vel: { x: 0, y: 0 }, rcs: 256, ir: 0 });
  const encounter = createEncounter(2, [player], environment);
  for (let k = 0; k < Math.round(12 * SCAN / SIM_DT); k++) stepEncounter(encounter, SIM_DT);
  const track = player.sensors.contacts.Records.find((t) => t.key === 1000)!;
  // Search constrains relative Doppler first. A fine bearing sequence solves transverse speed.
  expect(track.radial).toBeLessThan(-0.3);
  expect(Math.hypot(track.vel.x, track.vel.y)).toBeLessThan(3 * Math.sqrt(2 * track.velocityVariance));
  applyOrder(player, { kind: 'fireControl', on: true });
  applyOrder(player, { kind: 'lock', track: track.number });
  for (let k = 0; k < Math.round(120 / SIM_DT); k++) stepEncounter(encounter, SIM_DT);
  const held = player.sensors.contacts.RecordByKey(1000)!;
  expect(held.motionKnown).toBe(true);
  expect(Math.hypot(held.vel.x, held.vel.y)).toBeLessThan(0.1);
  expect(held.radial).toBeLessThan(-0.3);
});
