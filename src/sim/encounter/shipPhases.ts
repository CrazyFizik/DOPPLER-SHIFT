import { SIM_DT } from '../clock';
import { setFlightStep, stepFlightState } from '../ship/flightState';
import { sensorEffectiveness, type SpaceShip } from '../ship/spaceShip';
import { SHIP_TYPES } from '../ship/registry';
import { largeBodies } from '../environment';
import { Detection } from '../sensors/signals/Detection';
import { WEAPON_TUNING } from '../weapons/tuning';
import { reportCombat } from '../weapons/reports/combatReport';
import { DAMAGE_TUNING, loseShip, stepShipEffects, stepUnitRepairs, syncFlightUnits } from '../ship/damage';
import { allUnits, powerState } from '../ship/units';
import { Irst } from '../sensors/units/Irst';
import { add, angleOf, fromAngle, sub, wrapAngle, type Vec2 } from '../vec';
import { eCrewStatus, eShipLoss } from '../ship/enums';
import { eObjectKind, eSensorUnitKey } from '../sensors/enums';
import { eStreamPurpose } from '../enums';
import { CommsNet } from '../comms/CommsNet';
import type { Encounter } from './Encounter';
import { streamFor } from './streams';
import { sizeFactor } from './scene';

/** Snapshot of a reactor flash, including who witnessed it at event time. */
export class ReactorBlast
{
    public readonly pos: Vec2;
    private readonly _witnesses: ReadonlySet<number>;

    public constructor(public readonly shipId: number, pos: Vec2, public readonly time: number, witnesses: Iterable<number>)
    {
        this.pos = { ...pos };
        this._witnesses = new Set(witnesses);
    }

    public Clone(): ReactorBlast
    {
        return new ReactorBlast(this.shipId, this.pos, this.time, this._witnesses);
    }

    public SeenBy(observerId: number): boolean
    {
        return this._witnesses.has(observerId);
    }
}

/**
 * A reactor that went up leaves small fast fragments (WEAPON_TUNING.fragments) where it was, about
 * its drift: radar tracks them like rocks for a little while, and they are soon gone.
 */
export function shatter(encounter: Encounter, ship: SpaceShip, time: number, pos = ship.helm.s.pos, vel = ship.helm.s.vel): void {
  const d = WEAPON_TUNING.fragments;
  const random = streamFor(encounter, ship.id, eStreamPurpose.Damage);
  const count = d.min + Math.floor(random() * (d.max - d.min + 1));
  for (let i = 0; i < count; i++) {
    encounter.environment.objects.push({
      id: encounter.environment.nextId++, kind: eObjectKind.Debris, originProject: ship.blueprint.id, pos: { ...pos },
      vel: add(vel, { x: d.spread_kms * Detection.Gaussian(random), y: d.spread_kms * Detection.Gaussian(random) }),
      rcs: sizeFactor(ship) * d.rcsShare, ir: 0, expires: time + d.life_s,
    });
  }
}

/**
 * A ship lost, as the sector sees it. A drive loss goes up at once: a flash
 * and fragments, and nothing of the hull is left. A lost STERN goes up after a countdown. A broken
 * hull parts: the bow drifts as the ship's hulk, and the stern piece, a separate contact, goes up
 * after the countdown. A lost bow or a derelict is a dark hulk.
 */
export function shipLost(encounter: Encounter, ship: SpaceShip, loss: eShipLoss, time: number, pose = ship.helm.s,
  eventPoses?: ReadonlyMap<number, SpaceShip['helm']['s']>): void {
  if (!encounter.BeginLoss(ship)) return;
  loseShip(ship, loss, time);
  loss = ship.loss!;
  time = ship.lossAt!;
  reportCombat(encounter.combatReports, ship.id, time, { kind: 'loss', loss });
  const count = ship.blueprint.payload.crew;
  if (ship.crew.status === eCrewStatus.Dead) {
    reportCombat(encounter.combatReports, ship.id, ship.crew.resolvedAt!, { kind: 'crew-dead', count });
  } else if (ship.crew.status === eCrewStatus.Evacuating) {
    const { min, max } = DAMAGE_TUNING.evacuation_s;
    const evacuationAt = ship.crew.evacuationAt ?? ship.ScheduleEvacuation(time + min + streamFor(encounter, ship.id, eStreamPurpose.Crew)() * (max - min));
    reportCombat(encounter.combatReports, ship.id, time, {
      kind: 'crew-evacuation-started', count, evacuationAt,
    });
  }
  if (loss === eShipLoss.Reactor) {
    explode(encounter, ship, pose.pos, pose.vel, time, eventPoses);
    return;
  }
  if (loss !== eShipLoss.Stern && loss !== eShipLoss.Split) return;
  const random = streamFor(encounter, ship.id, eStreamPurpose.Damage);
  const { min, max } = DAMAGE_TUNING.blastCountdown_s;
  const at = time + min + random() * (max - min);
  let pieceId: number | null = null;
  if (loss === eShipLoss.Split) {
    const piece = WEAPON_TUNING.sternPiece;
    // The stern parts astern along the hull's axis.
    const astern = fromAngle(pose.heading + Math.PI);
    pieceId = encounter.environment.nextId++;
    encounter.environment.objects.push({
      id: pieceId, kind: eObjectKind.Debris, originProject: ship.blueprint.id, pos: { ...pose.pos },
      vel: add(pose.vel, { x: piece.parting_kms * astern.x, y: piece.parting_kms * astern.y }),
      rcs: sizeFactor(ship) * piece.rcsShare, ir: 0, expires: Infinity,
    });
  }
  encounter.ScheduleExplosion({ shipId: ship.id, pieceId, at });
}

/** Crew deadlines continue after hull loss. Crossing a deadline reports its scheduled time. */
export function stepCrew(encounter: Encounter, time: number): void {
  for (const ship of encounter.ships) {
    if (ship.loss !== null) shipLost(encounter, ship, ship.loss, ship.lossAt ?? time);
    const resolvedAt = ship.ResolveEvacuation(time);
    if (resolvedAt !== null) reportCombat(encounter.combatReports, ship.id, resolvedAt, { kind: 'crew-evacuated', count: ship.blueprint.payload.crew });
  }
}

/** A reactor goes up here: the local flash and the fragments. */
function explode(encounter: Encounter, ship: SpaceShip, pos: Vec2, vel: Vec2, time: number,
  eventPoses?: ReadonlyMap<number, SpaceShip['helm']['s']>): void {
  recordBlast(encounter, ship, time, pos, eventPoses);
  shatter(encounter, ship, time, pos, vel);
}

/** Countdowns that ran out this tick: the stern (or the stern piece) goes up. */
export function stepCountdowns(encounter: Encounter, time: number): void {
  if (encounter.countdowns.length === 0) return;
  const objects = encounter.environment.objects;
  for (const countdown of encounter.DueExplosions(time)) {
    const ship = encounter.ships.find((other) => other.id === countdown.shipId);
    const at = countdown.pieceId === null ? -1 : objects.findIndex((object) => object.id === countdown.pieceId);
    if (!ship) {
      // The hulk left the sector: its piece goes with it.
      if (at >= 0) objects.splice(at, 1);
      continue;
    }
    if (countdown.pieceId === null) {
      ship.DestroyReactor();
      explode(encounter, ship, ship.helm.s.pos, ship.helm.s.vel, time);
    } else if (at >= 0) {
      const [piece] = objects.splice(at, 1);
      explode(encounter, ship, piece.pos, piece.vel, time);
    }
  }
}

/** A ship's reactor went up at `pos` (the ship, or its stern piece): recorded once for every ship with a working IRST, however far. */
export function recordBlast(encounter: Encounter, lost: SpaceShip, time: number, pos: Vec2 = lost.helm.s.pos,
  eventPoses?: ReadonlyMap<number, SpaceShip['helm']['s']>): void {
  if (encounter.blasts.some((blast) => blast.shipId === lost.id)) return;
  const seenBy = [lost.id];
  const err = Irst.BearingSigma_rad(Infinity);
  for (const observer of encounter.ships) {
    if (observer === lost || sensorEffectiveness(observer, eSensorUnitKey.Irst) === 0) continue;
    const own = eventPoses?.get(observer.id)?.pos ?? observer.helm.s.pos;
    const offset = sub(pos, own);
    seenBy.push(observer.id);
    const bearing = wrapAngle(angleOf(offset) + err * Detection.Gaussian(streamFor(encounter, observer.id, eStreamPurpose.Events)));
    const track = observer.units.avionics.cms.AssessBlast(own, pos, time, bearing, err, lost.id);
    reportCombat(encounter.combatReports, observer.id, time, { kind: 'blast', bearing, ...(track === undefined ? {} : { track }) });
  }
  encounter.RecordBlast(new ReactorBlast(lost.id, pos, time, seenBy));
}

export function serviceShips(encounter: Encounter, time: number, dt: number): void {
  // Settle continuous losses for the elapsed interval, then restore service for new orders.
  for (const ship of encounter.ships) {
    for (const effect of stepShipEffects(ship, time, dt)) {
      if (effect.kind === 'airLow') reportCombat(encounter.combatReports, ship.id, time, { kind: 'air' });
      else shipLost(encounter, ship, effect.loss, time);
    }
    for (const change of stepUnitRepairs(ship, dt)) reportCombat(encounter.combatReports, ship.id, time, { kind: 'casualty', ...change });
    // Every change of power goes to the bridge's log: a SCRAM or POWER DOWN when it begins (after a
    // hit, a fault or an ENG switch), and the restart when the crew brings it back.
    const power = ship.Destroyed ? ship.power : powerState(ship.units);
    if (power !== ship.power) {
      reportCombat(encounter.combatReports, ship.id, time, { kind: 'power', state: power, from: ship.power });
      ship.RecordPower(power);
    }
  }
}

export function issueOrders(encounter: Encounter, dt: number): void {
  for (const ship of encounter.ships) {
    if (ship.Destroyed) continue;
    if (ship.helm.dt !== dt) setFlightStep(ship.helm, dt);
    for (const order of ship.controller.orders(ship, dt)) ship.ApplyOrder(order, encounter.timeTicks * SIM_DT, encounter.cruiseDistance_km);
  }
}

export function fly(encounter: Encounter, dt: number): void {
  for (const ship of encounter.ships) {
    if (ship.Destroyed) {
      // A wreck has no drive or pilot: it drifts. Skipping the flight model keeps wrecks cheap.
      const s = ship.helm.s;
      s.pos = { x: s.pos.x + s.vel.x * dt, y: s.pos.y + s.vel.y * dt };
      ship.helm.thrust = 0;
      ship.helm.rcsTranslation = 0;
      ship.helm.rcsTorque = 0;
      ship.helm.rcsVector = undefined;
      continue;
    }
    syncFlightUnits(ship);
    stepFlightState(ship.helm, dt);
  }
}

/**
 * Communications: after weapons, so a launch and a LOCK of this tick
 * go out in this tick's report; each terminal forms its report, then the net delivers them.
 */
export function communicate(encounter: Encounter, time: number): void {
  for (const ship of encounter.ships) {
    if (ship.Destroyed) continue;
    ship.units.avionics.comms.Report({
      Id: ship.id, Pos: ship.helm.s.pos, Vel: ship.helm.s.vel, Thrusting: ship.helm.thrust > 0,
      Lock: ship.units.avionics.fireControl.LockedTrack, Tracks: ship.sensors.contacts.Records,
      Launches: ship.Wcs.TotalLaunches, Units: allUnits(ship.units),
    }, time);
    if (ship.beacon.On) ship.beacon.Call(ship.id, ship.helm.s.pos, ship.helm.s.vel, `${SHIP_TYPES[ship.identity.shipType].prefix} ${ship.identity.pennant}`, time);
  }
  CommsNet.Exchange(encounter.ships, largeBodies(encounter.environment));
}
