// Torpedoes as built (doppler-shift.md §5): each type is a set of components, as a radar set is.
// A component the type carries is used; one it does not carry does not exist (owner, 06.12): no
// zero stands in for a missing part. The flight model stays a point mass steered by proportional
// navigation (torpedo.ts); the components set its numbers.
//
//   Seeker   — how the terminal phase finds its target: one component per mode, tried in the
//              order the data lists them. Each looks within its field of view (`fov_deg`) of the
//              line to its aim point, and finds only what its own physics detects (seeker.ts):
//              semiActive     the reflection of our own fire-control LOCK, received on its own
//                             aperture (bistatic radar equation): silent; the target hears only
//                             the LOCK. Needs the LOCK held on that target to the end.
//              active         its own small radar (monostatic radar equation): the target's RWR
//                             warns of it; chaff can win.
//              antiRadiation  a passive receiver homing on a radar or jammer: blind to a target
//                             that stops transmitting. It takes the transmitter nearest its line
//                             to the target, not the loudest.
//              infrared       the hottest plume or flare, picked up as far as its brightness allows.
//   Datalink — the launching ship's track steers the midcourse, and the seeker opens `handover_km`
//              from the aim point. A type without one flies on its own seeker from the tube, so it
//              can be fired down a bearing its seeker can follow.
//   Motor    — acceleration, its own Δv, and the closing speed the midcourse builds to.
//   Warhead  — damage at the centre and the radius of its fragment field.
//   Fuse     — safe until the round is clear of its launcher by its fragment radius with a margin
//              (WEAPON_TUNING.fuse); then bursts within `proximity_km` of any ship but its
//              launcher, an asteroid, a beacon, a buoy, a wreck, chaff or a flare, or at the closest
//              approach of a miss of a ship if that is inside the fragment field. The field strikes
//              every ship inside it.

import torpedoes from '../../../data/torpedoes.json';
import { checkOneOf, checkShape, dataError, withIds } from '../data';
import { checkEmission, type Emission } from '../sensors/emission';
import { eTrackSource } from '../sensors/enums';
import { eSeekerMode } from './enums';

/** A seeker receiver's own noise: what its aperture collects against. */
export interface SeekerReceiver {
  /** Effective receiving aperture, m². */
  aperture_m2: number;
  /** System noise temperature, K. */
  noiseTemperature_K: number;
  /** Total losses, dB. */
  losses_dB: number;
}

/** Every seeker component looks within this angle of the line to its aim point, degrees (half-angle). */
interface FieldOfView {
  fov_deg: number;
}

/** The reflection of the launcher's LOCK on its own receiver. */
export type SemiActiveSeeker = FieldOfView & SeekerReceiver;

/** Its own radar: transmitter, dwell and receiver. */
export interface ActiveSeeker extends FieldOfView, SeekerReceiver {
  /** Peak power of a pulse, kW. */
  peakPower_kW: number;
  /** One dwell on a target, s: the energy each look puts on it. */
  dwell_s: number;
  /** Its radar channel (interference, §3.5). */
  channel: number;
  /** What it transmits (§5.2.1): an ESM hears a homing round by it. */
  emission: Emission;
}

/** A passive receiver of any transmitter on the air. */
export type AntiRadiationSeeker = FieldOfView;

/** A plume or flare's heat. */
export interface InfraredSeeker extends FieldOfView {
  /**
   * The farthest a full Kestrel plume is picked up, km. Flux falls as 1/R², so a source of
   * brightness b (1: Kestrel at full thrust) is picked up at range·√b (irPickupRange).
   */
  range_km: number;
}

/** The seeker's components, in the order its modes are tried; a missing one is no mode at all. */
export interface SeekerComponents {
  semiActive?: SemiActiveSeeker;
  active?: ActiveSeeker;
  antiRadiation?: AntiRadiationSeeker;
  infrared?: InfraredSeeker;
}

export interface TorpedoBlueprint {
  id: string;
  /** Short code on the weapons panel. */
  code: string;
  name: string;
  seeker: SeekerComponents;
  /** The launching ship's track steers the midcourse; the seeker opens `handover_km` from the aim point. */
  datalink?: { handover_km: number };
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

const receiver = { aperture_m2: 0, noiseTemperature_K: 0, losses_dB: 0 };
/** The shape each seeker component must have in the data. */
const COMPONENT_SHAPES: Record<eSeekerMode, object> = {
  [eSeekerMode.SemiActive]: { fov_deg: 0, ...receiver },
  [eSeekerMode.Active]: { fov_deg: 0, peakPower_kW: 0, ...receiver, dwell_s: 0, channel: 0, emission: { band_GHz: 0, prf_kHz: 0, pulse_us: 0, draw_MW: 0 } },
  [eSeekerMode.AntiRadiation]: { fov_deg: 0 },
  [eSeekerMode.Infrared]: { fov_deg: 0, range_km: 0 },
};

/** The torpedoes as built: data/torpedoes.json (one entry per type; edit there). */
export const TORPEDOES = withIds(torpedoes) as unknown as Readonly<Record<keyof typeof torpedoes, TorpedoBlueprint>>;
checkShape('torpedoes.json', torpedoes, torpedoes.fast, ['seeker', 'datalink']);
for (const [type, spec] of Object.entries(TORPEDOES)) {
  const modes = Object.keys(spec.seeker ?? {});
  if (modes.length === 0) dataError('torpedoes.json', `${type}.seeker`, 'no seeker component');
  for (const mode of modes) {
    checkOneOf('torpedoes.json', `${type}.seeker`, mode, SEEKER_MODES);
    checkShape('torpedoes.json', { [`${type}.seeker.${mode}`]: (spec.seeker as Record<string, unknown>)[mode] as Record<string, unknown> }, COMPONENT_SHAPES[mode as eSeekerMode]);
  }
  if (spec.seeker.active) checkEmission('torpedoes.json', `${type}.seeker.active.emission`, spec.seeker.active.emission);
  if (spec.datalink) checkShape('torpedoes.json', { [`${type}.datalink`]: spec.datalink as unknown as Record<string, unknown> }, { handover_km: 0 });
}

/** The seeker modes a torpedo carries, in the order they are tried. */
export function seekerModes(spec: TorpedoBlueprint): eSeekerMode[] {
  return Object.keys(spec.seeker) as eSeekerMode[];
}

/**
 * Whether a round of this type can be sent down a bearing heard from these sources: one with a
 * seeker for what the bearing shows, radiation for an ESM bearing, heat for an infrared one. A
 * ranged track takes any round.
 */
export function bearingEngageable(type: TorpedoType, sources: readonly eTrackSource[]): boolean {
  const spec = TORPEDOES[type];
  return (sources.includes(eTrackSource.Infrared) && spec.seeker.infrared !== undefined)
    || (sources.includes(eTrackSource.Esm) && spec.seeker.antiRadiation !== undefined);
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
  const infrared = TORPEDOES[type].seeker.infrared;
  return infrared ? infrared.range_km * Math.sqrt(Math.max(0, heat)) : 0;
}
