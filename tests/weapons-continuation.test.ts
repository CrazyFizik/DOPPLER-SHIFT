import { CmsTuning } from '../src/sim/sensors/units/CmsTuning';
import { expect, test } from 'vitest';
import { AiCaptain } from '../src/sim/ai/hunter';
import type { Encounter } from '../src/sim/encounter/Encounter';
import { eStreamPurpose } from '../src/sim/enums';
import { cloneRng, createRng } from '../src/sim/rng';
import { eTrackSource, eTrackStatus } from '../src/sim/sensors/enums';
import { createEncounter, encounterTime, streamFor } from '../src/sim/ship/encounter';
import { eFixSource } from '../src/sim/weapons/enums';
import { eSide } from '../src/sim/ship/enums';
import { createSpaceShip, PlayerHelm } from '../src/sim/ship/spaceShip';
import { shipView } from '../src/sim/ship/view';

function battle(ai = false) {
  const gun = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
  const other = createSpaceShip(2, { side: eSide.Red, hullNumber: 72 },
    ai ? new AiCaptain([{ x: 3000, y: 100 }], 0, 31) : new PlayerHelm());
  gun.helm.s.pos = { x: 0, y: 0 };
  other.helm.s.pos = { x: 350, y: 0 };
  for (const ship of [gun, other]) {
    ship.helm.s.vel = { x: 0, y: 0 };
    ship.ApplyOrder({ kind: 'coast' });
    ship.ApplyOrder({ kind: 'radarRange', km: 1000 });
    ship.ApplyOrder({ kind: 'radar', on: true });
    ship.ApplyOrder({ kind: 'mti', on: false });
  }
  gun.Bay.Issue({ cmd: 6 }, gun.Bay.Tubes.map(() => ({ load: 'cmd', loaded: 'cmd', readyAt: 0 })));
  const world = createEncounter(29, [other, gun]);
  for (let i = 0; i < 120; i++) {
    world.Step(1);
    const row = gun.PublishPicture(encounterTime(world)).Tracks.find(t => t.status === eTrackStatus.Confirmed && t.pos);
    if (row) return { world, gun, other, row };
  }
  throw new Error('No ranged track in the fixture');
}

function sample(sim: Encounter) {
  return structuredClone({
    tick: sim.tick, time: sim.timeTicks, scene: sim.snapshot, battlespace: sim.environment.objects,
    ships: sim.ships.map(ship => ({
      motion: ship.CaptureMotion(), status: ship.CreateStatus(), picture: ship.PublishPicture(encounterTime(sim)).Tracks,
      shots: ship.Wcs, bay: ship.Bay.Tubes, stock: ship.Bay.Stores, pds: ship.Pds.State, telemetry: ship.OwnRounds,
      rwr: ship.rwr, service: ship.lastHit, radar: ship.sensors.radar.on,
    })),
    rounds: sim.torpedoes.map(r => r.Snapshot()), reports: sim.combatReports,
    bursts: sim.detonations, intercepts: sim.intercepts, losses: sim.disarmed,
    streams: [...sim.streams].map(([key, draw]) => [key, cloneRng(draw)()]),
  });
}

function continueTogether(sim: Encounter, seconds: number) {
  const copy = sim.Clone();
  expect(copy.ships[0].controller).not.toBe(sim.ships[0].controller);
  expect(copy.ships[0].Cms).not.toBe(sim.ships[0].Cms);
  expect(copy.ships[0].helm.s.pos).not.toBe(sim.ships[0].helm.s.pos);
  expect(copy.ships[0].Pds).not.toBe(sim.ships[0].Pds);
  expect(copy.ships[0].Bay).not.toBe(sim.ships[0].Bay);
  expect(sample(copy)).toEqual(sample(sim));
  for (let i = 0; i < seconds; i++) {
    sim.Step(1);
    // One observer opens a plot every step. The other runs headless.
    shipView(sim.ships[0], null, encounterTime(sim), sim.environment, sim.snapshot);
    copy.Step(1);
    if (i === 0 || i % 15 === 0 || i + 1 === seconds) expect(sample(copy), 'offset ' + (i + 1)).toEqual(sample(sim));
  }
  return copy;
}

test('continuing a stream copies the next draw, including partially consumed named streams', () => {
  const original = createRng(917);
  const control = createRng(917);
  for (let i = 0; i < 153; i++) expect(original()).toBe(control());
  const next = cloneRng(original);
  for (let i = 0; i < 12; i++) expect(next()).toBe(control());
  const resumed = cloneRng(original);
  expect(resumed()).toBe(original());
  const { world } = battle();
  const source = streamFor(world, 1, eStreamPurpose.Weapons);
  source();
  const fork = world.Clone();
  expect(streamFor(fork, 1, eStreamPurpose.Weapons)()).toBe(source());
  world.streams.set('scripted', () => .1);
  expect(() => world.Clone()).toThrow(/stream/);
});

test('a released weapon, pending salvo, reload and queued orders continue over the same reports', () => {
  const { world, gun, row } = battle();
  gun.ApplyOrder({ kind: 'salvo', track: row.number, reference: row.reference });
  world.Step(1);
  expect(gun.Wcs.TotalLaunches).toBe(1);
  expect(gun.Wcs.Salvo).not.toBeNull();
  expect(gun.Bay.Tubes.some(t => t.readyAt > encounterTime(world))).toBe(true);
  (gun.controller as PlayerHelm).push({ kind: 'chaff' });
  const fork = continueTogether(world, 180);
  expect(world.detonations.length + world.intercepts.length).toBeGreaterThan(0);
  const before = sample(world);
  fork.ships[0].Pds.Issue(0);
  fork.ships[0].Bay.Issue({ arm: 1 });
  fork.ships[0].ApplyOrder({ kind: 'radar', on: false });
  fork.Step(1);
  expect(sample(world)).toEqual(before);
});

test('a lost fix and independent mounts in service survive a branch', () => {
  const { world, gun, other, row } = battle();
  gun.ApplyOrder({ kind: 'launch', tube: 0, track: row.number, reference: row.reference });
  world.Step(1);
  const launched = world.torpedoes[0];
  expect(launched.LastShipUpdate).not.toBeNull();
  world.Depart(other.id);
  gun.ApplyOrder({ kind: 'radar', on: false });
  // Another set could keep the bearing and go on guiding the round.
  for (const set of [gun.Cms.Irst, gun.Cms.Esm, gun.Cms.Pcl]) set.SetSwitchedOff(true);
  // The last open message of the other ship stands for its bearing until it is three minutes old,
  // and the mode follows it with the variance.
  for (let i = 0; i < CmsTuning.SourceRecent_s[eTrackSource.Esm] + 120; i++) world.Step(1);
  expect(launched.LastShipUpdate).toBeLessThan(encounterTime(world));
  expect(world.torpedoes).toContain(launched);
  gun.Pds.RestoreLoad({ mounts: gun.Pds.State.mounts.map(() => ({ ammo_s: 0, reloadUntil: encounterTime(world) + 6 })), reserve_s: 3 });
  const coast = gun.PublishPicture(encounterTime(world)).Tracks.find(t => t.reference === row.reference)!;
  expect(coast.lastIff?.side).toBe(eSide.Red);
  const fork = continueTogether(world, 10);
  const continued = fork.ships[0].PublishPicture(encounterTime(fork)).Tracks.find(t => t.reference === row.reference)!;
  expect(continued.lastIff).toEqual(coast.lastIff);
  expect(continued.identity).toBe(coast.identity);
  expect(fork.ships[0].Pds.Loaded).toBe(3);
  const before = sample(world);
  fork.ships[0].ApplyOrder({ kind: 'radar', on: true });
  fork.torpedoes[0].Intercept(fork.torpedoes[0].id, encounterTime(fork));
  expect(sample(world)).toEqual(before);
});

test('a patrol captain resumes its decision clock and private stream', () => {
  const { world } = battle(true);
  for (let i = 0; i < 25; i++) world.Step(1);
  const fork = continueTogether(world, 75);
  expect(fork.ships[1].controller).not.toBe(world.ships[1].controller);
});

test('bridge readings never grant a live write path into ship pose, fire control or warnings', () => {
  const { world, gun } = battle();
  const before = sample(world);
  const view = shipView(gun, null, encounterTime(world), world.environment, world.snapshot);
  expect(Object.isFrozen(gun.Wcs)).toBe(true);
  expect('Submit' in gun.Wcs).toBe(false);
  expect(view.own.pos).not.toBe(gun.helm.s.pos);
  expect(view.own.vel).not.toBe(gun.helm.s.vel);
  expect(view.rwr.launchBearings).not.toBe(gun.rwr.launchBearings);
  expect(view.rwr.lockReferences).not.toBe(gun.rwr.lockReferences);
  expect(view.identity).not.toBe(gun.identity);
  expect(sample(world)).toEqual(before);
});

test('a formation sample retains its steering behaviour and independent order lifetime', () => {
  const { world, gun, other } = battle();
  gun.ApplyOrder({ kind: 'station', leader: other.id, point: { x: 10, y: 0 }, velocity: { x: 0, y: 0 }, speed: 1, interval: 15 });
  expect(gun.helm.station).not.toBeNull();
  const fork = continueTogether(world, 6);
  fork.ships[0].ApplyOrder({ kind: 'coast' });
  expect(fork.ships[0].helm.station).toBeNull();
  expect(gun.helm.station).not.toBeNull();
});

test('a scenario callback must be rebound and cannot branch the middle of a step', () => {
  const { world, gun } = battle();
  expect(() => world.Clone(source => source.controller)).toThrow(/independent controller/);
  world.onDamage = () => true;
  expect(() => world.Clone()).toThrow(/damage callback/);
  expect(() => world.Clone(undefined, world.onDamage)).toThrow(/damage callback/);
  const copy = world.Clone(undefined, () => false);
  expect(copy.onDamage).not.toBe(world.onDamage);
  expect(Object.isFrozen(world.Library?.[0].emitters[0].params)).toBe(true);
  expect(copy.Library).toBe(world.Library);
  const draw = gun.controller.orders.bind(gun.controller);
  let checked = false;
  gun.controller.orders = (...args) => {
    checked = true;
    expect(() => world.Clone()).toThrow(/completed step/);
    return draw(...args);
  };
  world.Step(1);
  expect(checked).toBe(true);
});

test('a preserved contact and an accepted ship update have independent timestamps in own telemetry', () => {
  const { world, gun, row } = battle();
  gun.ApplyOrder({ kind: 'launch', tube: 0, track: row.number, reference: row.reference });
  world.Step(1);
  const time = encounterTime(world);
  const round = world.torpedoes[0];
  const own = shipView(gun, null, time).torpedoes[0];
  expect(own.trackAvailable).toBe(true);
  expect(own.lastShipUpdate).toBe(time);
  expect(own.lastSource).toBe(eFixSource.Ship);
  expect(own.sourceTime).toBe(round.SourceTime);
  expect(own.rangedAt).toBe(round.RangedAt);
  expect(own.sourceTime).toBeLessThanOrEqual(own.lastShipUpdate!);
  expect(own.hasSeeker).toBe(false);
  expect(own.linked).toBe(true);
  expect(Object.isFrozen(gun.OwnRounds[0])).toBe(true);
  expect(Object.isFrozen(gun.OwnRounds[0].pos)).toBe(true);
  world.Step(1);
  expect(own.lastShipUpdate).toBe(time);
  expect(gun.OwnRounds[0].lastShipUpdate).toBeGreaterThan(time);
});
