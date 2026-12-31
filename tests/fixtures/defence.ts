import { eStreamPurpose } from '../../src/sim/enums';
import { eSide } from '../../src/sim/ship/enums';
import { createSpaceShip, PlayerHelm, type SpaceShip } from '../../src/sim/ship/spaceShip';
import type { IDefenceContact } from '../../src/sim/sensors/picture/DefencePicture';
import { eStandardIdentity, eCategory, eClosureSource, eDefenceReason } from '../../src/sim/sensors/enums';
import { createEncounter, type Encounter } from '../../src/sim/ship/encounter';
import { duel, placedRound } from './weapons';

/** A detached local view for testing the boundary between a CMS observation and a paid shot. */
export function target(reference: number, range = 40, fields: Partial<IDefenceContact> = {}): IDefenceContact {
  return Object.freeze({
    reference, range, identity: eStandardIdentity.Unknown, number: null, rangeHeld: false, measuredAt: 1, validUntil: 3, bearing: 0, uncertainty: .2,
    closure: eClosureSource.Doppler, category: eCategory.Ordnance, radial: -2, reason: eDefenceReason.Inbound,
    centre: Object.freeze({ x: range, y: 0 }), ...fields,
  });
}

export function watchApproach(ship: SpaceShip): void {
  ship.ApplyOrder({ kind: 'coast' });
  ship.helm.s.vel = { x: 0, y: 0 };
  ship.helm.s.heading = 0;
  ship.ApplyOrder({ kind: 'radarRange', km: 500 });
  ship.ApplyOrder({ kind: 'mti', on: false });
  ship.ApplyOrder({ kind: 'radar', on: true });
}

/** An incoming round that coasts on the line to a stationary defending ship. */
export function inbound(world: Encounter, defender: SpaceShip, launcher: SpaceShip, x = 50, speed = 2, y = 0) {
  const at = defender.helm.s.pos;
  return placedRound(world, launcher.id, { x: at.x + x, y: at.y + y }, 0, {
    type: 'cmd', vel: { x: -speed, y: 0 }, launchVelocity: { x: -speed, y: 0 },
    launchNumber: world.torpedoes.length + 1,
    aim: { pos: { ...at }, vel: { x: 0, y: 0 }, time: 0 },
  });
}

/** Coincident observers with independent receivers. A first miss then two successful attempts. */
export function twinDefence(reverse: boolean) {
  const { player, raider } = duel();
  const escort = createSpaceShip(3, { side: eSide.Red, hullNumber: 31 }, new PlayerHelm());
  const world = createEncounter(5, reverse ? [escort, raider, player] : [player, raider, escort]);
  world.reverseSensing = reverse;
  escort.helm.s.pos = { ...raider.helm.s.pos };
  // Two sets on one channel would drown each other.
  escort.ApplyOrder({ kind: 'channel', channel: 1 });
  const defenders = [raider, escort];
  const round = inbound(world, raider, player);
  for (const ship of defenders) {
    watchApproach(ship);
    // The first volley misses on both mounts. Both ships then succeed on the same fresh return.
    const draws = [.99, .99, 0, 0];
    world.streams.set(ship.id + ':' + eStreamPurpose.Weapons, () => draws.shift()!);
  }
  return { player, raider, escort, world, defenders, round };
}
