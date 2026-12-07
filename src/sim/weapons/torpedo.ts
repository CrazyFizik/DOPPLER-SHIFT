// Torpedoes: a point mass with a vector drive and its own Δv budget, guided in two phases.
//   Midcourse — the fitted channel: semi-active illumination or datalink track updates.
//               Without support the round keeps its last estimate.
//   Terminal  — the seeker opens near the aim point in the first of its type's modes that finds
//               a target in its basket (torpedoBlueprints.ts).
// The midcourse and the radar seekers steer by proportional navigation, a = N·Vc·λ̇ across the
// line of sight; the infrared seeker, which measures a bearing only, by pure pursuit: it turns
// the torpedo's own velocity onto the line of sight (WEAPON_TUNING.guidance.laws). Both burn
// along the line to build closing speed up to a cruise speed, keeping the rest for the terminal
// phase. Only the fuse bursts; a round that misses, has spent its Δv for a while, or has outlived
// its last fix on the target disarms and is lost (encounter.ts).
import { add, length, scale, sub, type Vec2 } from '../vec';
import { seekerModes, TORPEDOES, type TorpedoBlueprint, type TorpedoType } from './torpedoBlueprints';
import { WEAPON_TUNING } from './tuning';
import { eGuidanceMode, eGuidanceLaw } from './enums';

export interface Torpedo {
  id: number;
  ownerId: number;
  /** Stable serial from the owner's successful launches, starting at one. */
  launchNumber: number;
  /** The owner's assigned contact number, stable even after that track is lost. */
  trackNumber: number;
  type: TorpedoType;
  /** Midcourse mode or terminal receiver currently tried; physical and virtual acquisitions are separate below. */
  mode: eGuidanceMode | null;
  /** Live ships still approached after arming at the last step's end, for a boundary near miss. */
  closest: readonly { shipId: number; distance: number }[] | null;
  pos: Vec2;
  vel: Vec2;
  deltaVLeft: number;
  /** The id of the object the seeker homes on, once open. */
  homing: number | null;
  /** Receiver-local DRFM echo key, never a physical signature/fuse/RWR target. */
  virtualHoming?: number | null;
  /** Physical repeater behind that echo: RF illumination only, never a guidance/fuse target. */
  virtualSourceId?: number | null;
  /** The terminal phase is open. */
  seekerOn: boolean;
  burning: boolean;
  /** The last aim estimate: position and velocity at `aimTime`. */
  aim: { pos: Vec2; vel: Vec2; time: number };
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
export function requiresIllumination(torpedo: Torpedo, spec: TorpedoBlueprint = TORPEDOES[torpedo.type]): boolean {
  if (!torpedo.seekerOn) return spec.midcourse?.mode === eGuidanceMode.SemiActive;
  const modes = seekerModes(spec);
  const semi = modes.indexOf(eGuidanceMode.SemiActive);
  if ((!hasSeekerTarget(torpedo) && torpedo.mode !== eGuidanceMode.Command) || torpedo.mode === null) {
    return semi >= 0 || spec.midcourse?.mode === eGuidanceMode.SemiActive;
  }
  return semi >= 0 && semi <= modes.indexOf(torpedo.mode);
}

/** The steering law in use: the seeker mode's once the terminal phase is open. */
export function guidanceLaw(torpedo: Torpedo): eGuidanceLaw {
  return torpedo.seekerOn && torpedo.mode !== null ? WEAPON_TUNING.guidance.laws[torpedo.mode] : eGuidanceLaw.Proportional;
}

/** Steering and boost: this tick's acceleration toward an aim point. */
export function guidance(torpedo: Torpedo, aim: AimPoint, terminal: boolean): Vec2 {
  const motor = TORPEDOES[torpedo.type].motor;
  const n = WEAPON_TUNING.guidance;
  if (torpedo.deltaVLeft <= 0) return { x: 0, y: 0 };
  const r = sub(aim.pos, torpedo.pos);
  const v = sub(aim.vel, torpedo.vel);
  const range = length(r);
  if (range === 0) return { x: 0, y: 0 };
  const los = scale(r, 1 / range);
  const closing = -(r.x * v.x + r.y * v.y) / range;
  const losRate = (r.x * v.y - r.y * v.x) / (range * range);
  const across = { x: -los.y, y: los.x };
  // Pure pursuit damps the torpedo's own velocity across the line of sight; it knows the bearing
  // and its own motion, not the target's, so a crossing target leaves it in a tail chase.
  let lateral = guidanceLaw(torpedo) === eGuidanceLaw.Pursuit
    ? -(torpedo.vel.x * across.x + torpedo.vel.y * across.y) / n.pursuitTime_s
    : n.navigationConstant * Math.max(closing, 0.5) * losRate;
  lateral = Math.max(-motor.accel_kms2, Math.min(motor.accel_kms2, lateral));
  let along = 0;
  // Midcourse keeps a share of Δv for the terminal phase; the terminal phase keeps a smaller
  // share for its last corrections instead of spending everything on closing speed.
  const reserve = motor.deltaV_kms * (terminal ? n.terminalReserve : n.midcourseReserve);
  if ((terminal || closing < motor.cruise_kms) && torpedo.deltaVLeft > reserve) {
    along = Math.sqrt(Math.max(0, motor.accel_kms2 ** 2 - lateral * lateral));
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
