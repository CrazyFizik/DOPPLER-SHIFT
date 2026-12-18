// Torpedoes as built: each type is a set of components, as a radar set is.
// An absent component supplies no mode. The flight model uses a point mass (torpedo.ts).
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
//   Midcourse — explicitly semi-active illumination or datalink track updates. SARH uses the
//              former: LOCK required at launch, RWR hears illumination from the tube onward.
//              The seeker opens `handover_km` from the aim point without changing its priority.
//              CMD uses its command receiver throughout flight, without a handover.
//   Law      — steering from the available estimate, independent of receiver and phase.
//   Motor    — the profile supplies exhaust speed and standard acceleration. The family
//              defines Δv and the fitted size sets the closing reference.
//   Warhead  — damage at the centre and the radius of its fragment field.
//   Fuse     — safe until the round is clear of its launcher by its fragment radius with a margin
//              (WEAPON_TUNING.fuse); then bursts within `proximity_km` of any ship but its
//              launcher, an asteroid, a beacon, a buoy, a wreck, chaff or a flare, or at the closest
//              approach of a miss of a ship if that is inside the fragment field. The field strikes
//              every ship inside it.

import torpedoes from '../../../data/torpedoes.json';
import motors from '../../../data/torpedoMotors.json';
import sizes from '../../../data/torpedoSizes.json';
import { checkOneOf, checkShape, dataError, freezeData } from '../data';
import { eTubeSize } from '../ship/enums';
import { checkEmission, type Emission } from '../sensors/emission';
import { eGuidanceLaw, eGuidanceMode } from './enums';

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
  /** Its radar channel (interference). */
  channel: number;
  /** What it transmits: an ESM hears a homing round by it. */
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
  /** Installed model, including one loaded position in the sailing inventory. */
  fullMass_kg: number;
  dryMass_kg: number;
  readonly law: eGuidanceLaw;
  /** Minimum speed for lead as a fraction of the fitted cruise speed. Does not change boost. */
  readonly turnFloorFraction: number;
  seeker: SeekerComponents;
  /** Support before acquisition; the seeker opens `handover_km` from the aim point. */
  midcourse?: { mode: eGuidanceMode.SemiActive | eGuidanceMode.Command; handover_km: number };
  motor: {
    /** Shared chemical technology within this family, for the catalogue mass check. */
    exhaust_kms: number;
    accel_kms2: number;
    deltaV_kms: number;
    /** Midcourse burns stop at this closing speed; the rest is kept for the terminal phase. */
    cruise_kms: number;
  };
  warhead: {
    /** Damage inside the fuse distance (a hull has its full-load mass in tonnes); falling as 1/d² beyond. */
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

/** Check standard and larger game models against the same catalogue constraints. */
export function validateRound(file: string, id: string, spec: TorpedoBlueprint): void
{
    const { motor, warhead, fuse, fullMass_kg, dryMass_kg, turnFloorFraction } = spec;
    if (!Number.isFinite(turnFloorFraction) || turnFloorFraction < 0 || turnFloorFraction > 1)
        dataError(file, `${id}.turnFloorFraction`, 'expected a fraction between zero and one');
    checkOneOf(file, `${id}.law`, spec.law, Object.values(eGuidanceLaw));
    for (const [field, value] of Object.entries({ fullMass_kg, dryMass_kg, ...motor, ...warhead, ...fuse }))
    {
        if (!(value > 0 && Number.isFinite(value))) dataError(file, `${id}.${field}`, 'expected positive value');
    }
    if (dryMass_kg >= fullMass_kg || dryMass_kg !== Math.round(fullMass_kg * Math.exp(-motor.deltaV_kms / motor.exhaust_kms)))
        dataError(file, `${id}.dryMass_kg`, 'expected the dry mass implied by the design budget, rounded to whole kg');
    if (warhead.fragmentRadius_km < fuse.proximity_km)
        dataError(file, `${id}.warhead.fragmentRadius_km`, 'full damage must fit inside the effect radius');
}

/** Numeric keys are space costs. The catalogue owns the rounded mass of each fitted size. */
const sizeFile = 'torpedoSizes.json';
const fits = [eTubeSize.Standard, eTubeSize.Medium, eTubeSize.Heavy] as const;
checkShape(sizeFile, sizes, { code: '', linearScale: 0, fullMass_kg: 0 });
if (Object.keys(sizes).length !== fits.length) dataError(sizeFile, 'sizes', 'expected one entry per fitted size');
for (const [index, fit] of fits.entries()) {
  const entry = sizes[fit];
  if (!entry || entry.code !== `S${index + 1}`) dataError(sizeFile, String(fit), 'missing size or incorrect size label');
  const previous = index > 0 ? sizes[fits[index - 1]] : undefined;
  if (!Number.isFinite(entry.linearScale) || (previous ? entry.linearScale <= previous.linearScale : entry.linearScale !== 1))
    dataError(sizeFile, `${fit}.linearScale`, 'expected increasing scale from a unit baseline');
  if (!Number.isSafeInteger(entry.fullMass_kg) || entry.fullMass_kg <= (previous?.fullMass_kg ?? 0))
    dataError(sizeFile, `${fit}.fullMass_kg`, 'expected increasing whole kilograms');
}
export const TORPEDO_SIZES = freezeData(sizes);

checkShape('torpedoMotors.json', motors, { exhaust_kms: 0, accel_kms2: 0 });
checkShape('torpedoes.json', torpedoes, {
  code: '', law: '', turnFloorFraction: 0, name: '', dryMass_kg: 0,
  motor: { profile: '', deltaV_kms: 0, cruise_kms: 0 },
  warhead: { damage: 0, fragmentRadius_km: 0 }, fuse: { proximity_km: 0 }, rcs: 0, ir: 0, life_s: 0,
}, ['seeker', 'midcourse']);

/** Resolve the profile once at load time. A larger installation inherits this family's components. */
export type TorpedoType = keyof typeof torpedoes;
export const TORPEDO_TYPES = Object.keys(torpedoes) as TorpedoType[];
const profileIds = Object.keys(motors) as (keyof typeof motors)[];
export const TORPEDOES = Object.fromEntries(TORPEDO_TYPES.map(id =>
{
    const family = torpedoes[id];
    const { profile, deltaV_kms, cruise_kms } = family.motor;
    const { exhaust_kms, accel_kms2 } = motors[checkOneOf('torpedoes.json', `${id}.motor.profile`, profile, profileIds)];
    return [id, { ...family, id, fullMass_kg: TORPEDO_SIZES[eTubeSize.Standard].fullMass_kg,
      motor: { exhaust_kms, accel_kms2, deltaV_kms, cruise_kms } }];
})) as Readonly<Record<TorpedoType, TorpedoBlueprint>>;

for (const [type, spec] of Object.entries(TORPEDOES)) {
  validateRound('torpedoes.json', type, spec);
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

/** A command-only model cannot switch to a local receiver when the ship stops updating it. */
export function commandOnly(spec: TorpedoBlueprint): boolean
{
    return spec.seeker.command !== undefined && seekerModes(spec).length === 1;
}

export function launchRequiresIllumination(spec: TorpedoBlueprint): boolean {
  return spec.midcourse ? spec.midcourse.mode === eGuidanceMode.SemiActive
    : seekerModes(spec).every(mode => mode === eGuidanceMode.SemiActive);
}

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
