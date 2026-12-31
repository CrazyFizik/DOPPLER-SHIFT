import { largeBodies, shadowed, type SpaceObject } from '../environment';
import { DefencePattern } from './DefencePattern';
import { fireControlEffectiveness, fireControlMode, lockedTrack, sensorEffectiveness, type SpaceShip } from '../ship/spaceShip';
import { relationTo } from '../ship/registry';
import { FireControlBeam } from '../sensors/radar/FireControlBeam';
import { SeekerContact } from '../weapons/torpedo/SeekerContact';
import { Torpedo } from '../weapons/torpedo/Torpedo';
import type { Illumination } from '../weapons/torpedo/Seeker';
import type { FuseScene } from '../weapons/torpedo/ProximityFuse';
import { BurstResolver } from './BurstResolver';
import { RoundEvents, type IRoundFlight } from './RoundEvents';
import { reportCombat } from '../weapons/reports/combatReport';
import { angleOf, sub } from '../vec';
import { eStandardIdentity, eFireControlMode, eSensorUnitKey } from '../sensors/enums';
import { eRoundEnd } from '../weapons/enums';
import { eStreamPurpose } from '../enums';
import type { Encounter, IFlightInterval } from './Encounter';
import { streamFor } from './streams';
import { lockAim } from './scene';
import { shipLost } from './shipPhases';

/** The physical illuminator is independent of the ship's estimated update. */
export function sampleBeam(owner: SpaceShip | undefined, track: number, time: number, reference?: number): Illumination | null {
  if (!owner) return null;
  const held = lockedTrack(owner, track, time);
  if (!held || reference !== undefined && held.reference !== reference) return null;
  const radar = owner.sensors.radar;
  const aim = lockAim(owner, time);
  if (radar.illuminated === null || !aim) return null;
  const from = owner.helm.s.pos;
  const { bearing, halfWidth } = FireControlBeam.Cone(radar.spec, from, aim);
  return { from: { ...from }, bearing, halfWidth, illuminated: radar.illuminated,
    transmitter: radar.spec.fireControl, effectiveness: fireControlEffectiveness(owner) };
}

/** Apply one swept burst at its own pose, after all fuses have sampled the same flight interval. */
export function resolveBurst(encounter: Encounter, torpedo: Torpedo, shipStarts: IFlightInterval['ships'],
  affectedRounds: readonly number[] = []): void {
  const event = torpedo.ClaimBurst();
  if (!event) return;
  const burstTime = event.time;
  const owner = encounter.FindShip(torpedo.ownerId);
  const field = BurstResolver.Trace(event, torpedo.Warhead, encounter.ships.map(ship => ({
    id: ship.id, start: shipStarts.get(ship.id)!, end: ship.helm.s, destroyed: ship.Destroyed,
  })));
  encounter.RecordBurst(Object.freeze({ id: torpedo.id, ownerId: torpedo.ownerId, homing: torpedo.homing,
    pos: event.pos, time: burstTime, affected: Object.freeze([...field.exposed.map(hit => hit.id), ...affectedRounds]) }), torpedo.launchNumber, field.poses);
  // A decoy at the expected position can fool the attacker. Hidden exposure grants no evidence.
  owner?.Cms.AssessImpact(torpedo.trackNumber, torpedo.trackReference, event.pos, burstTime, torpedo.FragmentationRadius);
  for (const { id, damage, pose } of field.exposed) {
    const ship = encounter.FindShip(id)!;
    const struck = ship.ApplyDamage(damage, streamFor(encounter, ship.id, eStreamPurpose.Damage), torpedo.pos, burstTime, pose);
    if (!struck) continue;
    reportCombat(encounter.combatReports, ship.id, burstTime, { kind: 'damage', hull: ship.Hull, side: struck.side });
    for (const change of struck.changed) reportCombat(encounter.combatReports, ship.id, burstTime, { kind: 'casualty', ...change });
    if (struck.loss) shipLost(encounter, ship, struck.loss, burstTime, pose, field.poses);
    if (!owner) continue;
    const cleared = encounter.onDamage?.(owner, ship, !!struck.loss, burstTime);
    if (owner === ship) continue;
    const relation = relationTo(owner.identity.side, ship.identity.side);
    if (!cleared && (relation === eStandardIdentity.Friend || relation === eStandardIdentity.Neutral)) {
      reportCombat(encounter.combatReports, torpedo.ownerId, burstTime, {
        kind: 'collateral', weapon: torpedo.launchNumber, relation,
      });
    }
  }
  // Every burst is a HIT: on a ship, a decoy, a rock or by collision.
  reportCombat(encounter.combatReports, torpedo.ownerId, burstTime, { kind: 'hit', weapon: torpedo.launchNumber });
}

export function release(encounter: Encounter, time: number): void {
  for (const ship of encounter.ships) {
    for (const launch of ship.OperateWeapons(time)) {
      encounter.AddRounds(Torpedo.Launch(encounter.AllocateRoundId(), launch));
      reportCombat(encounter.combatReports, ship.id, time, { kind: 'launch', weapon: launch.launchNumber, track: launch.trackNumber });
    }
  }
}

/** Sample all receivers and fuses against one snapshot before committing a physical end. */
export function updateRounds(encounter: Encounter, time: number, dt: number, interval: IFlightInterval,
  bodies: readonly SpaceObject[] = largeBodies(encounter.environment)): void {
  if (!encounter.torpedoes.length) return;
  const scene: FuseScene = {
    ships: encounter.ships.map(ship => ({ id: ship.id, start: interval.ships.get(ship.id)!.pos,
      end: ship.helm.s.pos, destroyed: ship.Destroyed })),
    objects: interval.objects,
  };
  const flights: IRoundFlight[] = [];
  // Rounds from the same launcher share its cloud stream, so sample them in stable ID order.
  for (const torpedo of [...encounter.torpedoes].sort((a, b) => a.id - b.id)) {
    const owner = encounter.FindShip(torpedo.ownerId);
    // A command update travels from the launcher to the round, independent of both target rays.
    const update = torpedo.Linked && owner && !shadowed(bodies, owner.helm.s.pos, torpedo.pos)
      ? owner.SupportFor(torpedo.Request()) : null;
    const reading = { signatures: encounter.snapshot, bodies, update,
      beam: torpedo.NeedsBeam && torpedo.trackReference !== undefined
        ? sampleBeam(owner, torpedo.trackNumber, time, torpedo.trackReference) : null };
    const pass = torpedo.Prepare(time, dt, reading, scene, () => streamFor(encounter, torpedo.ownerId, eStreamPurpose.Fuse)());
    flights.push({ Round: torpedo, Path: pass });
  }
  const events = RoundEvents.Resolve(flights, id => streamFor(encounter, id, eStreamPurpose.Damage));
  for (const { Round: round, AffectedRounds: affected } of events) {
    const outcome = round.Outcome!;
    if (outcome.kind === eRoundEnd.Intercepted) {
      recordIntercept(encounter, null, round);
      continue;
    }
    encounter.RemoveRound(round);
    if (outcome.kind === eRoundEnd.Burst) {
      resolveBurst(encounter, round, interval.ships, affected);
      continue;
    }
    const weapon = round.launchNumber;
    reportCombat(encounter.combatReports, round.ownerId, outcome.time, outcome.kind === eRoundEnd.Miss
      ? { kind: 'miss', weapon } : { kind: 'expired', weapon, reason: outcome.reason! });
    encounter.RecordDisarm(round.id);
  }
}

/** A successful attempt has one physical victim. The round accepts a single terminal result. */
export function applyIntercept(encounter: Encounter, defender: number, target: Torpedo, time: number): void {
  if (target.Intercept(target.id, time)) recordIntercept(encounter, defender, target);
}

function recordIntercept(encounter: Encounter, defender: number | null, target: Torpedo): void {
  const { pos, time } = target.Outcome!;
  encounter.RecordIntercept(Object.freeze({ id: target.id, ownerId: target.ownerId, defender, time, pos }), target.launchNumber);
  encounter.RemoveRound(target);
  reportCombat(encounter.combatReports, target.ownerId, time, { kind: 'intercepted', weapon: target.launchNumber });
  if (defender !== null) reportCombat(encounter.combatReports, defender, time, { kind: 'defence' });
}

export function defend(encounter: Encounter, time: number, dt: number): void {
  const successes: { defender: number; pattern: DefencePattern }[] = [];
  for (const ship of encounter.ships) {
    const attempts = ship.Defend(time, dt, () => streamFor(encounter, ship.id, eStreamPurpose.Weapons)());
    for (const attempt of attempts) {
      if (!attempt.success) continue;
      const pattern = new DefencePattern(ship.helm.s.pos, attempt.target.centre, ship.Pds.spec.set);
      successes.push({ defender: ship.id, pattern });
    }
  }
  // Bind all patterns to the same post-burst scene before the first removal. A duplicate cannot pick a new victim.
  const claims = successes.map(({ defender, pattern }) => ({ defender, victim: pattern.Resolve(encounter.torpedoes) }));
  for (const { defender, victim } of claims) if (victim) applyIntercept(encounter, defender, victim, time);
}

function appendFor<T>(groups: Map<number, T[]>, key: number, item: T): void {
  const group = groups.get(key);
  if (group) group.push(item);
  else groups.set(key, [item]);
}

/** Group emitters by receiver once, after damage and point defence have been resolved. */
export function reportRadarWarnings(encounter: Encounter, time: number): void {
  const locks = new Map<number, SpaceShip[]>();
  const seekersByTarget = new Map<number, Torpedo[]>();
  const illuminations = new Map<number, SpaceShip[]>();
  for (const torpedo of encounter.torpedoes) {
    const illuminated = SeekerContact.IlluminatedSource(torpedo);
    if (illuminated !== null) appendFor(seekersByTarget, illuminated, torpedo);
  }
  for (const ship of encounter.ships) {
    if (ship.Destroyed) continue;
    const radar = ship.sensors.radar;
    const mode = fireControlMode(ship, ship.OwnRounds, time);
    if (radar.illuminated === null) continue;
    if (mode === eFireControlMode.Track) appendFor(locks, radar.illuminated, ship);
    if (mode === eFireControlMode.Illuminate) appendFor(illuminations, radar.illuminated, ship);
  }
  for (const ship of encounter.ships) {
    // The radar warning receiver is part of the ESM receiver.
    const listening = sensorEffectiveness(ship, eSensorUnitKey.Esm) > 0;
    const own = ship.helm.s.pos;
    const bearing = (other: SpaceShip) => angleOf(sub(other.helm.s.pos, own));
    const warnings = ship.units.avionics.cms.ReceiveWarnings(own, time, listening,
      (listening ? locks.get(ship.id) : undefined)?.map(bearing) ?? [],
      (listening ? illuminations.get(ship.id) : undefined)?.map(bearing) ?? [],
      (listening ? seekersByTarget.get(ship.id) : undefined)?.map(torpedo => angleOf(sub(torpedo.pos, own))) ?? []);
    if (warnings.Lock !== undefined) reportCombat(encounter.combatReports, ship.id, time, { kind: 'lock-warning', bearing: warnings.Lock });
    if (warnings.Launch !== undefined) reportCombat(encounter.combatReports, ship.id, time, { kind: 'launch-warning', bearing: warnings.Launch });
    if (warnings.Seeker !== undefined) reportCombat(encounter.combatReports, ship.id, time, { kind: 'seeker-warning', bearing: warnings.Seeker });
  }
}
