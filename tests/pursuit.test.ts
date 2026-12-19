import { expect, test } from 'vitest';
import { Pursuit } from '../src/sim/ai/Pursuit';
import { VernierFlight } from '../src/sim/flight/installed';
import { eTrackMode, eTrackSource, eTrackStatus } from '../src/sim/sensors/enums';
import { eSide } from '../src/sim/ship/enums';
import { applyOrder, createSpaceShip, PlayerHelm, stockTorpedoes, type Order } from '../src/sim/ship/spaceShip';
import { setFlightStep, stepFlightState } from '../src/sim/ship/flightState';
import type { TrackView } from '../src/sim/ship/view';
import { TORPEDO_TYPES } from '../src/sim/weapons/torpedoBlueprints';
import { TorpedoCatalogue } from '../src/sim/weapons/TorpedoCatalogue';

function ship()
{
  const helm = new PlayerHelm();
  const own = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, helm);
  for (const type of TORPEDO_TYPES) own.weapons.stores[type] = 4;
  return { own, helm };
}

function track(x: number, uncertainty: number): TrackView
{
  return {
    number: 7, status: eTrackStatus.Confirmed, mode: eTrackMode.Tracking,
    pos: { x, y: 0 }, vel: { x: 0.2, y: 0.1 }, radial: 0, bearing: Math.PI / 2, origin: { x: 0, y: 0 },
    errAlong: 0, errCross: 0, radialSigma: 0, age: 0, uncertainty, mature: true, sources: [eTrackSource.Radar],
  };
}

function goal(orders: Order[]): { x: number; y: number }
{
  const order = orders.find((o) => o.kind === 'station' || o.kind === 'goTo');
  if (!order || (order.kind !== 'station' && order.kind !== 'goTo')) throw new Error('no helm order');
  return order.point;
}

test('a quick pursuit closes to 1,000 km and follows a nearer contact without backing away', () => {
  const { own } = ship();
  const far = { ...track(9500, 1), reference: 42 };
  const order = Pursuit.Quick(own, far);
  expect(order).toMatchObject({ Track: 7, Reference: 42, Range_km: 1000 });
  expect(goal(order!.Steer(own, far)).x).toBeCloseTo(8500);
  const medium = track(3000, 1);
  expect(goal(Pursuit.Quick(own, medium)!.Steer(own, medium)).x).toBeCloseTo(2000);
  const near = { ...track(500, 1), vel: { x: 0, y: 0 } };
  const follow = Pursuit.Quick(own, near)!;
  expect(follow.Range_km).toBe(500);
  expect(follow.Steer(own, near)).toEqual([]);
  expect(follow.Holding).toBe(true);
  expect(Pursuit.Quick(own, track(5, 0))?.Range_km).toBe(Pursuit.MinimumRange(own));
});

test('a repeated quick order keeps a manual range only for the same live contact', () => {
  const { own } = ship();
  const manual = new Pursuit(7, 2400, 42);
  const contact = { ...track(500, 1), reference: 42 };
  expect(Pursuit.Quick(own, contact, manual)).toBe(manual);
  expect(Pursuit.Quick(own, { ...contact, reference: 43 }, manual)?.Range_km).toBe(500);
  expect(Pursuit.Quick(own, { ...contact, pos: null }, manual)).toBeNull();
  expect(Pursuit.Quick(own, { ...contact, mode: eTrackMode.Datum }, manual)).toBeNull();
});

test('PURSUE uses the ordered range on either side of the ring and ignores seeker quality', () => {
  const { own } = ship();
  const target = track(5_000, 1e6);
  const pursuit = new Pursuit(7, 1_000);
  const orders = pursuit.Steer(own, target);
  expect(goal(orders)).toEqual({ x: 4000, y: 0 });
  if (own.helm.flight instanceof VernierFlight) expect(orders[0]).toMatchObject({ kind: 'station', velocity: target.vel });
  expect(goal(pursuit.Steer(own, track(5000, 0)))).toEqual(goal(orders));
  expect(goal(pursuit.Steer(own, track(500, 0)))).toEqual({ x: -500, y: 0 });
  expect(pursuit.Holding).toBe(false);
});

test('only the warheads still aboard set the minimum range, including loaded tubes', () => {
  const { own } = ship();
  stockTorpedoes(own, { sarh: 6, arm: 1 });
  expect(Pursuit.MinimumRange(own)).toBe(TorpedoCatalogue.Get('arm', own.blueprint.tubeSize).warhead.fragmentRadius_km);
  stockTorpedoes(own, { sarh: 6 });
  expect(Pursuit.MinimumRange(own)).toBe(50);
  expect(goal(new Pursuit(7, 50).Steer(own, track(60, 0))).x).toBe(10);
  stockTorpedoes(own, {});
  expect(Pursuit.MinimumRange(own)).toBe(1);
  expect(goal(new Pursuit(7, 200).Steer(own, track(500, 0))).x).toBe(300);
});

test('the plotted aim point and the order agree on an oblique bearing, even for coincident fixes', () => {
  const { own } = ship();
  own.helm.s.pos = { x: 3, y: 4 };
  const contact = track(0, 200);
  const pursuit = new Pursuit(7, 100);
  expect(Pursuit.Point(own.helm.s.pos, contact.pos!, 100)).toEqual({ x: 60, y: 80 });
  expect(goal(pursuit.Steer(own, contact))).toEqual({ x: 60, y: 80 });
  own.helm.s.pos = { x: 0, y: 0 };
  const point = goal(pursuit.Steer(own, contact));
  expect(Math.hypot(point.x, point.y)).toBe(100);
});

test('a ship on station coasts through small velocity jitter and changes of confidence', () => {
  const { own } = ship();
  const pursuit = new Pursuit(7, 5000);
  const fuel = own.helm.s.propellant;
  setFlightStep(own.helm, 1);
  for (let t = 0; t < 180; t++) {
    if (t % 5 === 0) {
      const contact = track(5000, t % 60 >= 50 ? 1000 : 1);
      contact.vel = { x: 0, y: t % 10 ? -0.01 : 0.01 };
      for (const order of pursuit.Steer(own, contact)) applyOrder(own, order);
    }
    stepFlightState(own.helm);
  }
  expect(pursuit.Holding).toBe(true);
  expect(own.helm.s.propellant).toBe(fuel);
  expect(own.helm.s.pos).toEqual({ x: 0, y: 0 });
});

test('one velocity outlier on station does not leave the helm chasing noise', () => {
  const { own } = ship();
  const pursuit = new Pursuit(7, 5000);
  const fuel = own.helm.s.propellant;
  setFlightStep(own.helm, 1);
  for (let t = 0; t < 600; t++) {
    if (t % 5 === 0) {
      const contact = track(5000, 1);
      contact.vel = { x: t === 0 ? 0.011 : [0.009, 0, -0.009, 0][t / 5 % 4], y: 0 };
      for (const order of pursuit.Steer(own, contact)) applyOrder(own, order);
    }
    stepFlightState(own.helm);
  }
  expect(pursuit.Holding).toBe(true);
  expect(own.helm.s.propellant).toBe(fuel);
});

test('a ranged track becoming bearing-only cuts thrust until a new fix, and reusing a track number ends pursuit', () => {
  const { own } = ship();
  const pursuit = new Pursuit(7, 500, 73);
  const contact = { ...track(5000, 1), reference: 73 };
  for (const order of pursuit.Steer(own, contact)) applyOrder(own, order);
  expect(pursuit.Steer(own, { ...contact, pos: null })).toEqual([{ kind: 'coast' }]);
  expect(pursuit.Ended).toBe(false);
  expect(goal(pursuit.Steer(own, contact)).x).toBe(4500);
  expect(pursuit.Steer(own, { ...contact, reference: 74 })).toEqual([{ kind: 'coast' }]);
  expect(pursuit.Ended).toBe(true);
});

test('a last-known area suspends pursuit even when it still carries a position and stale velocity', () => {
  const { own } = ship();
  const pursuit = new Pursuit(7, 500);
  const contact = track(5000, 1);
  for (const order of pursuit.Steer(own, contact)) applyOrder(own, order);
  const datum = { ...contact, status: eTrackStatus.Coasting, mode: eTrackMode.Datum };
  expect(pursuit.Steer(own, datum)).toEqual([{ kind: 'coast' }]);
  expect(pursuit.Ended).toBe(false);
  const fresh = { ...contact, vel: { x: 0, y: 0 } };
  expect(pursuit.Steer(own, fresh)[0]).toMatchObject({ kind: 'station', velocity: fresh.vel });
});

test.each([1, 1 / 60])('an M8 matches a crossing track, then holds the ordered range without recurring burns at dt=%s', dt => {
  const { own } = ship();
  const pursuit = new Pursuit(7, 4000);
  setFlightStep(own.helm, dt);
  own.helm.s.heading = 0;
  const duration = 5400;
  let lateBurns = 0;
  for (let i = 0; i < duration / dt; i++) {
    const t = i * dt;
    if (i % (5 / dt) === 0) {
      const contact = track(5000, 1);
      contact.pos!.y = 0.2 * t;
      contact.vel = { x: 0, y: 0.2 };
      for (const order of pursuit.Steer(own, contact)) applyOrder(own, order);
    }
    stepFlightState(own.helm);
    if (t >= duration - 600 && (own.helm.thrust || own.helm.rcsTranslation || own.helm.rcsTorque)) lateBurns++;
  }
  const { pos, vel } = own.helm.s;
  expect(Math.abs(Math.hypot(pos.x - 5000, pos.y - 0.2 * duration) - 4000)).toBeLessThan(1);
  expect(Math.hypot(vel.x, vel.y - 0.2)).toBeLessThan(0.001);
  expect(pursuit.Holding).toBe(true);
  expect(lateBurns).toBe(0);
});

test('a new standing order supersedes queued helm commands before the tick and keeps sensor orders', () => {
  const { helm, own } = ship();
  helm.push({ kind: 'goTo', point: { x: 3000, y: 0 } });
  helm.push({ kind: 'radar', on: true });
  helm.push({ kind: 'addPoint', point: { x: 4000, y: 0 } });
  const pursuit = new Pursuit(7, 5000);
  const contact = { ...track(5000, 1), vel: { x: 0, y: 0 } };
  helm.assist = { Orders: ship => pursuit.Steer(ship, contact), Ended: false };
  expect(helm.orders(own)).toEqual([{ kind: 'radar', on: true }]);
  expect(pursuit.Holding).toBe(true);
});

test('PURSUE ends when the track is gone, and any new course replaces it', () => {
  const { own, helm } = ship();
  const pursuit = new Pursuit(7, 1000);
  expect(pursuit.Steer(own, undefined)).toEqual([{ kind: 'coast' }]);
  expect(pursuit.Ended).toBe(true);
  helm.assist = pursuit;
  helm.orders(own);
  expect(helm.assist).toBeNull();
  helm.assist = new Pursuit(7, 1000);
  helm.push({ kind: 'goTo', point: { x: 0, y: 0 } });
  expect(helm.assist).toBeNull();
  helm.assist = new Pursuit(7, 1000);
  helm.push({ kind: 'radar', on: true });
  expect(helm.assist).not.toBeNull();
});
