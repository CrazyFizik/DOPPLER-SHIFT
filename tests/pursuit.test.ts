import { expect, test } from 'vitest';
import { Pursuit } from '../src/sim/ai/Pursuit';
import { VernierFlight } from '../src/sim/flight/installed';
import { eTrackMode, eTrackSource, eTrackStatus } from '../src/sim/sensors/enums';
import { eSide } from '../src/sim/ship/enums';
import { createSpaceShip, PlayerHelm, type Order } from '../src/sim/ship/spaceShip';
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

test('PURSUE closes to the fragment radius while no torpedo would likely find the track', () => {
  const { own } = ship();
  const start = own.helm.s.pos;
  const target = track(start.x + 5_000, 1e6);
  const orders = new Pursuit(7).Steer(own, target);
  const floor = Math.max(...TORPEDO_TYPES.map((type) => TorpedoCatalogue.Get(type, own.blueprint.tubeSize).warhead.fragmentRadius_km));
  expect(goal(orders).x).toBeCloseTo(target.pos!.x - floor, 6);
  if (own.helm.flight instanceof VernierFlight) expect(orders[0]).toMatchObject({ kind: 'station', velocity: target.vel });
});

test('PURSUE holds the range once a shot is likely, and never backs off as the track firms', () => {
  const { own } = ship();
  const start = own.helm.s.pos;
  const pursuit = new Pursuit(7);
  const target = track(start.x + 5_000, 0);
  expect(goal(pursuit.Steer(own, target)).x).toBeCloseTo(start.x, 6);
  expect(pursuit.Holding).toBe(true);
  // A jammer blurs the track: the hold is released and the ship closes again.
  expect(goal(pursuit.Steer(own, track(start.x + 5_000, 1e6))).x).toBeGreaterThan(start.x + 4_000);
  expect(pursuit.Holding).toBe(false);
});

test('PURSUE ends when the track is gone, and any new course replaces it', () => {
  const { own, helm } = ship();
  const pursuit = new Pursuit(7);
  expect(pursuit.Steer(own, undefined)).toEqual([{ kind: 'coast' }]);
  expect(pursuit.Ended).toBe(true);
  helm.assist = pursuit;
  helm.orders(own);
  expect(helm.assist).toBeNull();
  helm.assist = new Pursuit(7);
  helm.push({ kind: 'goTo', point: { x: 0, y: 0 } });
  expect(helm.assist).toBeNull();
  helm.assist = new Pursuit(7);
  helm.push({ kind: 'radar', on: true });
  expect(helm.assist).not.toBeNull();
});
