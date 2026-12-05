// Torpedoes as built (doppler-shift.md §5): each type is a set of components, as a radar set is.
// The flight model stays a point mass steered by proportional navigation (torpedo.ts); the
// components only set its numbers and the order in which its seeker modes are tried.
//
//   Seeker   — how the terminal phase finds its target:
//              semiActive     the reflection of our own fire-control LOCK: silent; the target hears
//                             only the LOCK. Needs the LOCK held on that target to the end.
//              active         its own small radar: the target's RWR warns of it; chaff can win.
//              antiRadiation  a passive receiver homing on a radar or jammer: silent and far-seeing,
//                             but blind to a target that stops transmitting. It takes the
//                             transmitter nearest its line to the target, not the loudest.
//   Datalink — whether the launching ship's track steers the midcourse. An anti-radiation torpedo
//              has none: it flies on its own seeker from the tube, so it can be fired at a
//              bearing-only ESM contact.
//   Motor    — acceleration, its own Δv, and the closing speed the midcourse builds to.
//   Warhead  — damage at the centre and the radius of its fragment field.
//   Fuse     — safe until the round is clear of its launcher by its fragment radius with a margin
//              (WEAPON_TUNING.fuse); then bursts within `proximity_km` of any ship but its
//              launcher, an asteroid, a beacon, a buoy, a wreck, chaff or a flare, or at the closest
//              approach of a miss of a ship if that is inside the fragment field. The field strikes
//              every ship inside it.

import torpedoes from '../../../data/torpedoes.json';
import { checkOneOf, checkShape, withIds } from '../data';
import { checkEmission, type Emission } from '../sensors/emission';
import { eTrackSource } from '../sensors/enums';
import { eSeekerMode } from './enums';

export interface TorpedoBlueprint {
  id: string;
  /** Short code on the weapons panel. */
  code: string;
  name: string;
  seeker: {
    /** Modes tried in order when the terminal phase opens (and again if the current one loses its target). */
    modes: readonly eSeekerMode[];
    /** The terminal phase opens this far from the aim point, km. */
    range_km: number;
    /** Active and semi-active: a target within this distance of the aim point, km. */
    basket_km: number;
    /** Anti-radiation: a transmitter within this angle of the line to the aim point, degrees. */
    gate_deg: number;
    /**
     * Infrared, the fallback of every type when no other channel holds a target: the hottest
     * source (a burning drive, a flare) within this angle of the line to the aim point, degrees.
     */
    irGate_deg: number;
    /**
     * Infrared: the farthest a full Kestrel plume is picked up, km. A plume's flux falls as 1/R²,
     * so a source of brightness b (1: Kestrel at full thrust) is picked up at irRange·√b
     * (irPickupRange): a quarter-throttle drive at half the range, a coasting one not at all.
     * FAST carries a weak eye (a 60° cone, ±30°, 1,500 km); ARM a wide, sensitive one (a 120°
     * cone, ±60°, 6,000 km, sixteen times FAST's sensitivity): fired blind down a bearing it finds
     * a burning drive four times as far, the round for a quiet search. The cones are wide because
     * a round sent down a bearing flies to a fixed line while its target crosses it.
     */
    irRange_km: number;
    /**
     * An active seeker's transmitter: peak power of a pulse, kW, and its dish's aperture, m² (0: no
     * active mode). Its main lobe on the target it homes on carries thousands of km; its sidelobes
     * reach a bystander's ESM only from close by (radarEquation.esmPowerOf).
     */
    peakPower_kW: number;
    aperture_m2: number;
    activeChannel: number;
    /** What an active seeker transmits (§5.2.1): an ESM hears a homing round by it. */
    emission: Emission;
  };
  /** The launching ship's track steers the midcourse (false: the seeker alone, from the tube). */
  datalink: boolean;
  motor: {
    accel_kms2: number;
    deltaV_kms: number;
    /** Midcourse burns stop at this closing speed; the rest is kept for the terminal phase. */
    cruise_kms: number;
  };
  warhead: {
    /** Hit points inside the fuse distance (a hull has its full-load mass in tonnes); falling as 1/d² beyond. */
    damage: number;
    fragmentRadius_km: number;
  };
  fuse: { proximity_km: number };
  /** Radar cross-section, m². */
  rcs: number;
  /** Plume infrared while burning, relative to a ship's full plume. */
  ir: number;
  /**
   * A torpedo that never held a target (one sent down a bearing) disarms this long after launch, s.
   * One that held a target disarms WEAPON_TUNING.guidance.lostLifetime_s after it lost the target.
   */
  life_s: number;
}

const SEEKER_MODES: readonly eSeekerMode[] = [eSeekerMode.SemiActive, eSeekerMode.Active, eSeekerMode.AntiRadiation, eSeekerMode.Infrared];

/** The torpedoes as built: data/torpedoes.json (one entry per type; edit there). */
/**
 * Whether a round of this type can be sent down a bearing heard from these sources: an ESM bearing
 * (a transmitter) only to a round that homes on radiation (ARM); an infrared bearing (a plume) to
 * any round, all of which fall back to infrared. A ranged track takes any round.
 */
export function bearingEngageable(type: TorpedoType, sources: readonly eTrackSource[]): boolean {
  if (sources.includes(eTrackSource.Infrared)) return true;
  return sources.includes(eTrackSource.Esm) && TORPEDOES[type].seeker.modes.includes(eSeekerMode.AntiRadiation);
}

export const TORPEDOES = withIds(torpedoes) as unknown as Readonly<Record<keyof typeof torpedoes, TorpedoBlueprint>>;
checkShape('torpedoes.json', torpedoes, torpedoes.fast);
for (const [type, spec] of Object.entries(TORPEDOES)) {
  spec.seeker.modes.forEach((mode, i) => checkOneOf('torpedoes.json', `${type}.seeker.modes[${i}]`, mode, SEEKER_MODES));
  checkEmission('torpedoes.json', `${type}.seeker.emission`, spec.seeker.emission);
}

export type TorpedoType = keyof typeof TORPEDOES;
export const TORPEDO_TYPES = Object.keys(TORPEDOES) as TorpedoType[];

/**
 * Hit points a burst deals at distance `d` from a ship. The fragments fly apart, so their density
 * falls as 1/d²: full damage inside the fuse distance, damage·(proximity/d)² beyond it, none past
 * the field's radius (at 10 km a quarter, at 15 km a ninth, at 30 km 3 %).
 */
export function fragmentDamage(spec: TorpedoBlueprint, d: number): number {
  const { proximity_km } = spec.fuse;
  const { damage, fragmentRadius_km } = spec.warhead;
  if (d > fragmentRadius_km) return 0;
  if (d <= proximity_km) return damage;
  return damage * (proximity_km / d) ** 2;
}

/** How far a seeker of this type picks up an infrared source of brightness `heat` (1: a full Kestrel plume), km. */
export function irPickupRange(type: TorpedoType, heat: number): number {
  return TORPEDOES[type].seeker.irRange_km * Math.sqrt(Math.max(0, heat));
}
