// Torpedoes as built (doppler-shift.md §5): each type is a set of components, as a radar set is.
// A component the type carries is used; one it does not carry does not exist (owner, 06.12): no
// zero stands in for a missing part. The flight model stays a point mass steered by proportional
// navigation (torpedo.ts); the components set its numbers.
//
//   Receivers — one fitted component per guidance mode, tried in catalogue order. Physical
//              seekers look within their field of view (`fov_deg`) of the aim point and find
//              only what their own physics detects (seeker.ts):
//              semiActive     the reflection of our own fire-control LOCK, received on its own
//                             aperture (bistatic radar equation): silent; the target hears only
//                             the LOCK. Needs the LOCK held on that target to the end.
//              active         its own small radar (monostatic radar equation): the target's RWR
//                             warns of it; chaff can win.
//              antiRadiation  a passive receiver homing on a radar or jammer: blind to a target
//                             that stops transmitting. It takes the strongest received deliberate
//                             RF signal above its own sensitivity within its search basket.
//              infrared       the hottest plume or flare, picked up as far as its brightness allows.
//              command        the ship's observed track estimate, received over datalink; no
//                             hidden target id, FC requirement or separate RF link-budget model.
//   Midcourse — explicitly semi-active illumination or datalink track updates. FAST uses the
//              former: LOCK required at launch, RWR hears illumination from the tube onward.
//              The seeker opens `handover_km` from the aim point without changing its priority.
//              No current catalogue round fits a true datalink midcourse component.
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
import { eGuidanceMode } from './enums';

/** A seeker receiver's own noise: what its aperture collects against. */
export interface SeekerReceiver {
  /** Effective receiving aperture, m². */
  aperture_m2: number;
  /** System noise temperature, K. */
  noiseTemperature_K: number;
  /** Total losses, dB. */
  losses_dB: number;
}

/** A physical seeker's angle about the line to its aim point, degrees (half-angle). */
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

/** A passive receiver of deliberate RF emissions, with its own intercept threshold. */
export interface AntiRadiationSeeker extends FieldOfView {
  /** Effective intercept threshold at the reference 0 dBi receive gain, dBm. */
  sensitivity_dBm: number;
}

/** A plume or flare's heat. */
export interface InfraredSeeker extends FieldOfView {
  /**
   * The farthest a full Kestrel plume is picked up, km. Flux falls as 1/R², so a source of
   * brightness b (1: Kestrel at full thrust) is picked up at range·√b (irPickupRange).
   */
  range_km: number;
}

/** Fitted guidance receivers, in priority order; an absent component supplies no mode. */
export interface SeekerComponents {
  semiActive?: SemiActiveSeeker;
  active?: ActiveSeeker;
  antiRadiation?: AntiRadiationSeeker;
  infrared?: InfraredSeeker;
  /** Ship-command receiver. Presence enables datalink; no separate RF link budget is simulated. */
  command?: Record<string, never>;
}

export interface TorpedoBlueprint {
  id: string;
  /** Short code on the weapons panel. */
  code: string;
  name: string;
  seeker: SeekerComponents;
  /** Support before acquisition; the seeker opens `handover_km` from the aim point. */
  midcourse?: { mode: eGuidanceMode.SemiActive | eGuidanceMode.Command; handover_km: number };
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

const GUIDANCE_MODES = Object.values(eGuidanceMode);

const receiver = { aperture_m2: 0, noiseTemperature_K: 0, losses_dB: 0 };
/** The shape each guidance receiver must have in the data. */
const COMPONENT_SHAPES: Record<eGuidanceMode, object> = {
  [eGuidanceMode.SemiActive]: { fov_deg: 0, ...receiver },
  [eGuidanceMode.Active]: { fov_deg: 0, peakPower_kW: 0, ...receiver, dwell_s: 0, channel: 0, emission: { band_GHz: 0, prf_kHz: 0, pulse_us: 0, draw_MW: 0 } },
  [eGuidanceMode.AntiRadiation]: { fov_deg: 0, sensitivity_dBm: 0 },
  [eGuidanceMode.Infrared]: { fov_deg: 0, range_km: 0 },
  [eGuidanceMode.Command]: {},
};

/** The torpedoes as built: data/torpedoes.json (one entry per type; edit there). */
export const TORPEDOES = withIds(torpedoes) as unknown as Readonly<Record<keyof typeof torpedoes, TorpedoBlueprint>>;
checkShape('torpedoes.json', torpedoes, torpedoes.fast, ['seeker', 'midcourse']);
for (const [type, spec] of Object.entries(TORPEDOES)) {
  const modes = Object.keys(spec.seeker ?? {});
  if (modes.length === 0) dataError('torpedoes.json', `${type}.seeker`, 'no seeker component');
  for (const mode of modes) {
    checkOneOf('torpedoes.json', `${type}.seeker`, mode, GUIDANCE_MODES);
    checkShape('torpedoes.json', { [`${type}.seeker.${mode}`]: (spec.seeker as Record<string, unknown>)[mode] as Record<string, unknown> }, COMPONENT_SHAPES[mode as eGuidanceMode]);
  }
  if (spec.seeker.active) checkEmission('torpedoes.json', `${type}.seeker.active.emission`, spec.seeker.active.emission);
  if (spec.seeker.antiRadiation && !Number.isFinite(spec.seeker.antiRadiation.sensitivity_dBm)) {
    dataError('torpedoes.json', `${type}.seeker.antiRadiation.sensitivity_dBm`, 'must be finite');
  }
  if (spec.midcourse) {
    checkShape('torpedoes.json', { [`${type}.midcourse`]: { ...spec.midcourse } }, { mode: '', handover_km: 0 });
    checkOneOf('torpedoes.json', `${type}.midcourse.mode`, spec.midcourse.mode, [eGuidanceMode.SemiActive, eGuidanceMode.Command]);
    if (!spec.seeker[spec.midcourse.mode]) dataError('torpedoes.json', `${type}.midcourse.mode`, 'requires a fitted receiver');
    if (spec.midcourse.handover_km <= 0) dataError('torpedoes.json', `${type}.midcourse.handover_km`, 'must be positive');
  }
}

/** Fitted receiver modes, including command guidance, in priority order. */
export function seekerModes(spec: TorpedoBlueprint): eGuidanceMode[] {
  return Object.keys(spec.seeker) as eGuidanceMode[];
}

export function launchRequiresIllumination(spec: TorpedoBlueprint): boolean {
  return spec.midcourse ? spec.midcourse.mode === eGuidanceMode.SemiActive
    : seekerModes(spec).every(mode => mode === eGuidanceMode.SemiActive);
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
