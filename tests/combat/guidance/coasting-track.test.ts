import { expect, test } from 'vitest';
import { ContactReadout } from '../../../src/ui/ContactReadout';
import { SHIPS } from '../../../src/sim/blueprints';
import { createEncounter } from '../../../src/sim/ship/encounter';
import { createDefaultFlight } from '../../../src/sim/ship/flightState';
import { createSpaceShip, PlayerHelm } from '../../../src/sim/ship/spaceShip';
import { eSide } from '../../../src/sim/ship/enums';
import { shipView } from '../../../src/sim/ship/view';
import { eTrackMode, eTrackStatus } from '../../../src/sim/sensors/enums';
import { WeaponControlSystem } from '../../../src/sim/weapons/control/WeaponControlSystem';
import { duel } from '../../fixtures/weapons';

function marginalContact(transmitting: boolean, km = 10_000, target = SHIPS.pike) {
  const { encounter, player, raider } = duel(km, target, SHIPS.burevestnik);
  for (const [i, ship] of [player, raider].entries()) {
    ship.helm.s.pos = { x: i * km, y: 0 };
    ship.helm.s.vel = { x: 0, y: 0 };
    ship.helm.s.heading = Math.PI / 2;
    ship.transponder.Switch(false);
    ship.ApplyOrder({ kind: 'coast' });
    ship.ApplyOrder({ kind: 'mti', on: false });
    ship.ApplyOrder({ kind: 'radar', on: i === 0 || transmitting });
  }
  // Isolate search and ESM. A working IRST may keep a bearing through every missed sweep.
  player.Cms.Irst.SetSwitchedOff(true);
  player.ApplyOrder({ kind: 'radarRange', km: 12000 });
  const size = player.blueprint.tubeSize;
  const wcs = new WeaponControlSystem(player.id, size);
  function next(t: number) {
    encounter.Step(1);
    const source = player.sensors.contacts.RecordByKey(raider.id);
    const track = source && shipView(player).tracks.find(r => r.reference === source.reference);
    if (!track) return null;
    const picture = player.PublishPicture(t);
    const row = picture.Resolve(track.number)!;
    const packet = wcs.SupportFor(picture, { id: 1, ownerId: player.id, trackNumber: track.number, trackReference: track.reference, size, type: 'cmd' }, player.helm.s.pos);
    if (packet?.angle !== undefined) throw Error('Expected a command packet');
    return { track, row, packet };
  }
  return Object.assign(next, { search: (on: boolean) => player.ApplyOrder({ kind: 'radar', on }) });
}

test.each([
  { held: eTrackMode.Acquiring, silent: eTrackMode.Datum, km: 12_000, target: SHIPS.sentinel, silence: 30 },
  { held: eTrackMode.Tracking, silent: eTrackMode.DeadReckoning, km: 10_000, target: SHIPS.pike, silence: 300 },
])('a marginal return keeps its identity through $held → $silent without fresh CMD support', ({ held, silent, km, target, silence }) => {
  const next = marginalContact(false, km, target);
  const identities = new Set<string>();
  let cutAt = 0, rangedAt = 0, silentSamples = 0, resumed = false, gaps = 0;
  for (let t = 1; t <= 1800; t++) {
    const sample = next(t);
    if (!sample) {
      if (identities.size) gaps++;
      continue;
    }
    const { track, row, packet } = sample;
    identities.add(track.number + '/' + track.reference);
    // Turn the radar off on the required fix. The survey may need a different number of sweeps.
    if (!cutAt && track.mode === held && packet?.rangeHeld) {
      cutAt = t;
      rangedAt = row.rangedAt;
      next.search(false);
    } else if (cutAt && t <= cutAt + silence) {
      expect(track.mode).toBe(silent);
      expect(track.status).toBe(eTrackStatus.Coasting);
      expect(packet).toBeNull();
      expect(row.rangedAt).toBe(rangedAt);
      expect(row.pos).toEqual(track.pos);
      silentSamples++;
      if (t === cutAt + silence) next.search(true);
    } else if (cutAt && packet && !resumed) {
      expect(track.status).toBe(eTrackStatus.Confirmed);
      expect(row.rangedAt).toBe(t);
      expect(packet.rangedAt).toBe(row.rangedAt);
      expect(packet.rangeHeld).toBe(true);
      expect(packet.pos).toEqual(track.pos);
      expect(packet.vel).toEqual(track.vel);
      resumed = true;
    }
  }
  expect(cutAt).toBeGreaterThan(0);
  expect(silentSamples).toBe(silence);
  expect(resumed).toBe(true);
  expect(gaps).toBe(0);
  expect(identities.size).toBe(1);
}, 90000);

test('CMD can use a placed estimate held by ESM but never invents range on a bearing alone', () => {
  const next = marginalContact(true);
  let bearing = false;
  let lastRange: number | null = null;
  for (let t = 1; t <= 1800; t++) {
    if (t === 1200) next.search(false);
    const sample = next(t);
    if (!sample) continue;
    const { track, row, packet } = sample;
    if (track.mode === eTrackMode.Bearing && (!bearing || packet)) {
      expect(track.pos).toBeNull();
      expect(packet).toBeNull();
      bearing = true;
    }
    if (track.mode === eTrackMode.Tracking || track.mode === eTrackMode.Acquiring) lastRange = row.rangedAt;
    if (track.mode !== eTrackMode.Passive) continue;
    expect(bearing).toBe(true);
    expect(lastRange).not.toBeNull();
    expect(row.rangedAt).toBe(lastRange);
    expect(row.observedAt).toBeGreaterThan(row.rangedAt);
    expect(packet?.observedAt).toBe(row.observedAt);
    expect(packet?.rangedAt).toBe(lastRange);
    expect(packet?.rangeHeld).toBe(false);
    expect(packet?.pos).toEqual(track.pos);
    expect(packet?.vel).toEqual(track.vel);
    return;
  }
  throw new Error('The ranged contact never returned to passive tracking');
}, 90000);

test.each([
  { distance: 1800, speed: 8, observerMoves: false },
  { distance: 1800, speed: 8, observerMoves: true },
  { distance: 5000, speed: 12, observerMoves: false },
])('DR from $distance km preserves the prediction without renewing CMD, observer moves $observerMoves', ({ distance, speed, observerMoves }) => {
  const window_s = 60;
  const crossing = Math.round(distance / speed);
  const own = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11, blueprint: SHIPS.burevestnik }, new PlayerHelm());
  const target = createSpaceShip(2, { side: eSide.Red, hullNumber: 72, blueprint: SHIPS.pike },
    createDefaultFlight(SHIPS.pike), { orders: () => [] });
  const encounter = createEncounter(3, [own, target]);
  target.helm.s.pos = { x: distance, y: 0 };
  target.helm.s.vel = { x: observerMoves ? 0 : -speed, y: 0 };
  own.helm.s.vel = { x: observerMoves ? speed : 0, y: 0 };
  for (const ship of [own, target]) {
    ship.helm.s.heading = Math.PI / 2;
    ship.transponder.Switch(false);
    ship.ApplyOrder({ kind: 'coast' });
    ship.ApplyOrder({ kind: 'mti', on: false });
    ship.ApplyOrder({ kind: 'radar', on: ship === own });
  }
  // Keep the corvette's wide search cell (so E_max(R) supports multi-minute DR coasting) on a fast 6,000 km scan.
  own.ApplyOrder({ kind: 'radarRange', km: 6000 });
  own.Cms.Irst.SetSwitchedOff(true);
  own.Cms.Pcl.SetSwitchedOff(true);
  own.Cms.Esm.SetSwitchedOff(true);
  const size = own.blueprint.tubeSize;
  const wcs = new WeaponControlSystem(own.id, size);
  // Require a mature velocity track before the approach window. Keep the crossing on the encounter clock.
  let cutAt = 0;
  while (cutAt < crossing - window_s) {
    encounter.Step(1);
    cutAt++;
    const rec = own.sensors.contacts.RecordByKey(target.id);
    if (rec?.mode === eTrackMode.Tracking && rec.velocityVariance < 0.25) break;
  }
  expect(cutAt).toBeLessThan(crossing - window_s);
  const source = own.sensors.contacts.RecordByKey(target.id)!;
  const { number, reference } = source;
  expect(source.mode).toBe(eTrackMode.Tracking);
  own.ApplyOrder({ kind: 'radar', on: false });
  const last = own.PublishPicture(cutAt).Resolve(number)!;
  expect(Math.abs(last.pos!.x - target.helm.s.pos.x)).toBeLessThan(last.uncertainty);
  let x = last.pos!.x;
  for (let t = cutAt + 1; t <= crossing + window_s; t++) {
    encounter.Step(1);
    if (t < crossing - window_s) continue;
    const picture = own.PublishPicture(t);
    const row = picture.Resolve(number)!;
    const onDeck = shipView(own).tracks.find(track => track.reference === reference)!;
    expect(row.mode).toBe(eTrackMode.DeadReckoning);
    expect(row.observedAt).toBe(last.observedAt);
    expect(row.pos).toEqual(onDeck.pos);
    if (observerMoves) expect(Math.abs(row.pos!.x - last.pos!.x)).toBeLessThan(row.uncertainty);
    else expect(row.pos!.x).toBeLessThan(x);
    // A usable predicted point does not always resolve which way lies along the sight line.
    if (t === crossing) {
      expect(row.bearingAvailable).toBe(false);
      expect(new ContactReadout(onDeck, own.helm.s.pos).Bearing).toBe('—');
      expect(onDeck.radialAvailable).toBe(false);
      expect(onDeck.mature).toBe(true);
    } else if (distance === 1800 && Math.abs(t - crossing) === window_s) {
      // Long 1 g silence from 3600 km spans the pass itself, so only the short one is read here.
      expect(row.bearingAvailable).toBe(true);
      expect(new ContactReadout(onDeck, own.helm.s.pos).Bearing).not.toBe('—');
      expect(onDeck.radialEstimated).toBe(true);
      expect(Math.sign(onDeck.radial)).toBe(t < crossing ? -1 : 1);
    }
    expect(wcs.SupportFor(picture, { id: 1, ownerId: own.id, trackNumber: number, trackReference: reference, size, type: 'cmd' }, own.helm.s.pos)).toBeNull();
    x = row.pos!.x;
  }
  if (!observerMoves) expect(x).toBeLessThan(-40);
}, 90000);
