// The fitted receiver supplies an estimate. The motor has a separate, finite game budget.
// A receiver may be on from launch while the motor still observes its cruise limit.
import { add, dot, length, scale, sub, type Vec2 } from '../vec';
import { Steering } from './Steering';
import { seekerModes, type TorpedoBlueprint, type TorpedoType } from './torpedoBlueprints';
import { TorpedoCatalogue } from './TorpedoCatalogue';
import { WEAPON_TUNING } from './tuning';
import { eGuidanceMode, type eGuidanceLaw } from './enums';
import type { eTubeSize } from '../ship/enums';

export interface Torpedo {
  id: number;
  ownerId: number;
  /** Stable serial from the owner's successful launches, starting at one. */
  launchNumber: number;
  /** The owner's assigned contact number, stable even after that track is lost. */
  trackNumber: number;
  type: TorpedoType;
  /** Captured at launch. The model survives the departure of its owner. */
  readonly size: eTubeSize;
  /** Midcourse mode or terminal receiver currently tried; physical and virtual acquisitions are separate below. */
  mode: eGuidanceMode | null;
  /** Live ships still approached after arming at the last step's end, for a boundary near miss. */
  closest: readonly { shipId: number; distance: number }[] | null;
  pos: Vec2;
  vel: Vec2;
  /** Inertial frame at tube release. Later manoeuvres of the launcher cannot change it. */
  readonly launchVelocity: Vec2;
  deltaVLeft: number;
  /** The id of the object the seeker homes on, once open. */
  homing: number | null;
  /** Receiver-local DRFM echo key, never a physical signature/fuse/RWR target. */
  virtualHoming?: number | null;
  /** Physical repeater behind that echo: RF illumination only, never a guidance/fuse target. */
  virtualSourceId?: number | null;
  /** Receiver selection is active. ARM and CMD start in this state. */
  seekerOn: boolean;
  burning: boolean;
  /** Last observation and the time it reached the round. */
  aim: AimPoint & { time: number };
  launched: number;
  /** Whether the torpedo ever held a target, by its seeker or its ship's datalink track. */
  held?: boolean;
  /** It passed its estimate of the target with nothing in its seeker (cleared on a new target). */
  passed?: boolean;
  /** The fuse is armed: the round has cleared its launcher (WEAPON_TUNING.fuse). */
  armed?: boolean;
  /** When its Δv ran out, s (unset while it has Δv left). */
  dryAt?: number;
}

export interface AimPoint {
  pos: Vec2;
  vel: Vec2;
  /** Estimated from consecutive observations, available for the next steering step only. */
  acceleration?: Vec2;
}

/** Physical and deceptive terminal acquisitions both guide; only homing names a real object. */
export function hasSeekerTarget(torpedo: Torpedo): boolean {
  return torpedo.homing !== null || torpedo.virtualHoming != null;
}

/** The real receiver lit by an active seeker's selected echo, including a deceptive repeater. */
export function activeSeekerIllumination(torpedo: Torpedo): number | null {
  if (torpedo.mode !== eGuidanceMode.Active) return null;
  return torpedo.homing ?? (torpedo.virtualHoming != null ? torpedo.virtualSourceId ?? null : null);
}

/** Preserve configured priority: opening the seeker is not an autonomous handoff. */
export function requiresIllumination(torpedo: Torpedo, spec: TorpedoBlueprint = TorpedoCatalogue.ForRound(torpedo)): boolean {
  if (!torpedo.seekerOn) return spec.midcourse?.mode === eGuidanceMode.SemiActive;
  const modes = seekerModes(spec);
  const semi = modes.indexOf(eGuidanceMode.SemiActive);
  if ((!hasSeekerTarget(torpedo) && torpedo.mode !== eGuidanceMode.Command) || torpedo.mode === null) {
    return semi >= 0 || spec.midcourse?.mode === eGuidanceMode.SemiActive;
  }
  return semi >= 0 && semi <= modes.indexOf(torpedo.mode);
}

/** Steering is fitted independently of the channels that update the aim. */
export function guidanceLaw(torpedo: Torpedo): eGuidanceLaw {
  return TorpedoCatalogue.ForRound(torpedo).law;
}

/** Steering and boost: this tick's acceleration toward an aim point. */
export function guidance(torpedo: Torpedo, aim: AimPoint, dt: number): Vec2 {
  const { motor, law, turnFloorFraction } = TorpedoCatalogue.ForRound(torpedo);
  const n = WEAPON_TUNING.guidance;
  if (torpedo.deltaVLeft <= 0) return { x: 0, y: 0 };
  const r = sub(aim.pos, torpedo.pos);
  const v = sub(aim.vel, torpedo.vel);
  const range = length(r);
  if (range === 0) return { x: 0, y: 0 };
  const los = scale(r, 1 / range);
  const closing = -dot(los, v);
  const across = { x: -los.y, y: los.x };
  const drift = dot(sub(torpedo.vel, torpedo.launchVelocity), across);
  // Anticipate a crossing during boost. Only the lateral command uses the speed floor.
  const turnSpeed = Math.max(closing, n.minimumClosing_kms, motor.cruise_kms * turnFloorFraction);
  const turn = Steering.Lateral(law, drift, turnSpeed,
    dot(v, across) / range, aim.acceleration ? dot(aim.acceleration, across) : 0);
  const lateral = Math.max(-motor.accel_kms2, Math.min(motor.accel_kms2, turn));
  let along = 0;
  // The reserve belongs to corrections. Limit the combined spend on the last boost tick
  // so that a coarse step cannot debit the reserve just to build speed.
  const near = range < n.finalBurnRange_km;
  const reserve = motor.deltaV_kms * (near ? n.terminalReserve : n.midcourseReserve);
  if ((near || closing < motor.cruise_kms) && torpedo.deltaVLeft > reserve) {
    const budget = Math.min(motor.accel_kms2, (torpedo.deltaVLeft - reserve) / dt);
    along = Math.sqrt(Math.max(0, budget * budget - lateral * lateral));
  }
  return add(scale(across, lateral), scale(los, along));
}

/** Advance one tick (semi-implicit Euler, the default plant), spending Δv. */
export function stepTorpedo(torpedo: Torpedo, accel: Vec2, dt: number): void {
  const magnitude = length(accel);
  const spend = Math.min(magnitude * dt, torpedo.deltaVLeft);
  const applied = magnitude > 0 ? scale(accel, spend / (magnitude * dt)) : accel;
  torpedo.deltaVLeft -= spend;
  torpedo.burning = spend > 0;
  torpedo.vel = add(torpedo.vel, scale(applied, dt));
  torpedo.pos = add(torpedo.pos, scale(torpedo.vel, dt));
}

/** Closest approach within the last tick between a torpedo and a target, both moving straight. */
export function missDistance(torpedoBefore: Vec2, torpedoAfter: Vec2, targetBefore: Vec2, targetAfter: Vec2): number {
  const start = sub(targetBefore, torpedoBefore);
  const motion = sub(sub(targetAfter, torpedoAfter), start);
  const rate = motion.x * motion.x + motion.y * motion.y;
  let s = 0;
  if (rate > 0) s = Math.max(0, Math.min(1, -(start.x * motion.x + start.y * motion.y) / rate));
  return length(add(start, scale(motion, s)));
}
