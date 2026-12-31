import type { SpaceShip } from './core/SpaceShip';
import { TICKS_PER_SECOND } from '../clock';
import { ContactQueries } from '../sensors/picture/ContactQueries';
import { RadarEquation } from '../sensors/radar/RadarEquation';
import type { IEwBlueprint } from '../sensors/catalog/EwBlueprints';
import { eFireControlMode, eTrackStatus, type eSensorUnitKey } from '../sensors/enums';
import type { RoundTelemetry } from '../weapons/reports/RoundReadout';

export function rangedTrack(ship: SpaceShip, number: number | null) {
  if (number === null || ship.Destroyed || ship.Cms.effectiveness() <= 0) return undefined;
  const track = ship.sensors.contacts.RecordByNumber(number);
  return track && track.pos !== null && (track.status === eTrackStatus.Confirmed || track.status === eTrackStatus.Coasting) ? track : undefined;
}

/** Radiated power follows the installed search set even while the ship is blind. */
export function radarEffectiveness(ship: SpaceShip): number {
  if (ship.Destroyed) return 0;
  return ship.units.avionics.radar.effectiveness();
}

/** One sensor-suite unit (CMS, ESM, IRST, PCL): 0 on a destroyed ship. */
export function sensorEffectiveness(ship: SpaceShip, key: eSensorUnitKey): number {
  return ship.Destroyed || ship.Cms.effectiveness() <= 0 ? 0 : ship.units.avionics[key].effectiveness();
}

/** ESM condition/power times its fitted threshold gain; shared by reception and amplitude evidence. */
export function esmReceiveScale(ship: SpaceShip): number {
  return ship.Destroyed || ship.Cms.effectiveness() <= 0 ? 0 : ship.units.avionics.esm.effectiveness()
    * RadarEquation.EsmReceiverGain(ship.units.avionics.esm.spec.set.sensitivity_dBm!);
}

/**
 * The fire-control radar works as well as its own unit and the CMS that hands it the track (0 if
 * fitted with none).
 */
export function fireControlEffectiveness(ship: SpaceShip): number {
  const unit = ship.units.avionics.fireControl;
  if (ship.Destroyed || unit.spec.range_km <= 0) return 0;
  return Math.min(ship.units.avionics.cms.effectiveness(), unit.effectiveness());
}

/** A ranged track the FC can hold at `time`: use the common estimate published by the CMS. */
export function fireControlTrack(ship: SpaceShip, number: number | null, time = ship.helm.timeTicks / TICKS_PER_SECOND) {
  const track = rangedTrack(ship, number);
  if (!track || fireControlEffectiveness(ship) <= 0) return undefined;
  const own = ship.helm.s.pos;
  const position = ContactQueries.Position(track, time)!;
  return Math.hypot(position.x - own.x, position.y - own.y) <= ship.units.avionics.fireControl.spec.range_km ? track : undefined;
}

/**
 * A track our LOCK lights: fire control on, the LOCK on it and within reach. A semi-active round
 * (SARH or DUAL) is launched only at such a track and rides the LOCK's echo from the tube.
 */
export function lockedTrack(ship: SpaceShip, number: number, time = ship.helm.timeTicks / TICKS_PER_SECOND) {
  const radar = ship.sensors.radar;
  return radar.fireControlOn && ship.Cms.DesignatedTrack === number && ship.units.avionics.fireControl.HasSolution
    ? fireControlTrack(ship, number, time) : undefined;
}

/** Commanded RF mode. Whether its beam actually reaches a target is separate physical evidence. */
export function fireControlMode(ship: SpaceShip, rounds: readonly RoundTelemetry[] = ship.OwnRounds, time = ship.helm.timeTicks / TICKS_PER_SECOND): eFireControlMode {
  const radar = ship.sensors.radar;
  const fcr = ship.Cms.FireControl;
  if (ship.Destroyed || !radar.fireControlOn || !fcr.effectiveness() || !fcr.spec.range_km) return eFireControlMode.Off;
  if (!ship.Cms.effectiveness()) return fcr.HoldingBeam ? eFireControlMode.Fixed : eFireControlMode.Standby;
  const held = fireControlTrack(ship, ship.Cms.DesignatedTrack, time);
  if (!held) return eFireControlMode.Standby;
  return ship.units.avionics.fireControl.HasSolution && rounds.some(round => round.ownerId === ship.id
    && round.trackNumber === held.number && round.trackReference === held.reference && round.needsIllumination)
    ? eFireControlMode.Illuminate : eFireControlMode.Track;
}

/** The EW suite powers the jammer and DRFM. The dispenser has its own condition. */
export function ewEffectiveness(ship: SpaceShip): number {
  return ship.Destroyed ? 0 : ship.units.avionics.ew.effectiveness();
}

/** The installed EW suite's blueprint. */
export function ewSuite(ship: SpaceShip): IEwBlueprint {
  return ship.units.avionics.ew.spec.set;
}
