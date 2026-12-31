// Score each eligible round by the expected effect of its warhead.
// Use the installed components from TorpedoCatalogue, the same signal
// model as the onboard receiver and the captain's own contact estimate.
//
// The round's seeker components share one cue and FOV cone on the same track error, so their
// capture events are nested rather than independent: the acquisition chance is max_m p_m.
//   semiActive, active  the seeker looks within its field of view θ of the aim point from the
//     farthest it can detect the target: the handover, or nearer if its radar equation (on the
//     track's measured cross-section, reduced to burn-through under observed self-screening jamming)
//     reaches less far. That footprint has radius R = L·tan θ; the mark's distance from the target
//     is taken as a circular Gaussian of RMS radius U, so the chance the target is inside it is
//     1 − exp(−R²/U²). Semi-active needs our LOCK on it: fire control working and the target within
//     its range. The fitted radar and the observed echo set the opening range. Use the same
//     reference corvette as the launcher if unknown.
//   antiRadiation, infrared  when the seeker can already pick up the target from launch (or on a
//     bearing-only track with no measured range), the round looks down the line it flies within θ
//     of it: erf(θ / (σ√2)). When a ranged track's measured IR radiant intensity or deliberate RF
//     margin places the seeker's pickup range inside launch range, the round flies blind to pickup
//     range and must find the drifting target inside its handover footprint 1 − exp(−R²/U_eff²).
import { esmReceiveScale, fireControlEffectiveness, fireControlTrack, sensorEffectiveness, type SpaceShip } from '../ship/spaceShip';
import type { TrackView } from '../ship/view';
import { KESTREL_BLUEPRINT, SHIPS } from '../blueprints';
import { GuidanceFit } from '../weapons/catalog/GuidanceFit';
import { TORPEDO_TYPES, TorpedoCatalogue } from '../weapons/catalog/TorpedoCatalogue';
import type { TorpedoBlueprint, TorpedoType } from '../weapons/catalog/TorpedoBlueprint';
import { LaunchChannel } from '../weapons/control/LaunchChannel';
import { acquisitionRcs_m2, activeReach_km, irPickupRange, semiActiveReach_km } from '../weapons/physics/seekerSignals';
import { WEAPON_TUNING } from '../weapons/tuning';
import { eGuidanceMode, eLaunchLock } from '../weapons/enums';
import type { Vec2 } from '../vec';
import { CmsTuning } from '../sensors/units/CmsTuning';
import { EmitterActivity } from '../sensors/picture/EmitterActivity';
import { RadarEquation } from '../sensors/radar/RadarEquation';
import { eEmitterKind, eSensorUnitKey, eTrackStatus } from '../sensors/enums';

const DEG = Math.PI / 180;
/** Root mean square distance of a mark from its source along one axis, in deviations: it lies on the edge of its ellipse. */
const MARK_SPREAD = CmsTuning.ErrorSigmas / Math.SQRT2;

/** The error function (Abramowitz and Stegun 7.1.26, |error| < 1.5e-7). */
export function erf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const a = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * a);
  const poly = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  return sign * (1 - poly * Math.exp(-a * a));
}

/** Mean fraction of reference damage for a straight pass through a Gaussian
 * cross-track error. Integrate the core and the inverse-square field out to
 * the last miss distance that trips the fitted closest-approach fuse. */
function passYield(spec: TorpedoBlueprint, sigma: number): number {
  if (!Number.isFinite(sigma)) return 0;
  if (sigma <= 0) return 1;
  const { proximity_km: radius, closestApproach_km: edge } = spec.fuse;
  const u = radius / sigma;
  const w = edge / sigma;
  const core = erf(u / Math.SQRT2);
  if (core === 1) return 1;
  const outer = erf(w / Math.SQRT2) - core;
  const boundary = Math.exp(-0.5 * u * u) - radius / edge * Math.exp(-0.5 * w * w);
  return core + u * (Math.sqrt(2 / Math.PI) * boundary - u * outer);
}

/** Time for a round to cover `distance_km` from rest along a straight boost-and-cruise leg, s. */
function flightTime(spec: TorpedoBlueprint, distance_km: number): number {
  const { cruise_kms: cruise, accel_kms2: boost } = spec.motor;
  const boostTime = cruise / boost;
  return distance_km < cruise * boostTime / 2 ? Math.sqrt(2 * distance_km / boost) : distance_km / cruise + boostTime / 2;
}

/** Observer-estimated self-screening jammer spectral density, W/Hz; zero when no jammer is observed. */
function estimatedJammerDensity(track: TrackView): number {
  const jamming = track.activeEmitters
    ? track.activeEmitters.includes(eEmitterKind.Jammer)
    : track.emitter === eEmitterKind.Jammer;
  if (!jamming) return 0;
  const blueprint = track.designSure && track.designGuess ? SHIPS[track.designGuess] : undefined;
  const jammer = blueprint && blueprint.ew.jammer.power_kW > 0 ? blueprint.ew.jammer : KESTREL_BLUEPRINT.ew.jammer;
  return RadarEquation.JammerDensity(jammer);
}

/** Observer-estimated pickup range for a passive seeker on a ranged track, km (Infinity when unmeasured). */
function passivePickup_km(spec: TorpedoBlueprint, mode: eGuidanceMode, track: TrackView, ship: SpaceShip, range: number): number {
  if (mode === eGuidanceMode.Infrared) {
    if (track.irRadiant === undefined || !Number.isFinite(track.irRadiant)) return Infinity;
    return irPickupRange(spec.seeker.infrared, track.irRadiant);
  }
  const arm = spec.seeker.antiRadiation;
  if (!arm || !track.emitters?.length) return Infinity;
  const active = track.activeEmitters;
  let bestSnr = 0;
  for (const emitter of track.emitters) {
    if (!EmitterActivity.IsDeliberate(emitter.kind)) continue;
    if (active && !active.includes(emitter.kind)) continue;
    if (emitter.snr !== undefined && Number.isFinite(emitter.snr) && emitter.snr > bestSnr) bestSnr = emitter.snr;
  }
  if (!(bestSnr > 0)) return Infinity;
  const shipScale = esmReceiveScale(ship);
  if (!(shipScale > 0)) return Infinity;
  return range * Math.sqrt(bestSnr * RadarEquation.EsmReceiverGain(arm.sensitivity_dBm) / shipScale);
}

/** The command receiver has no seeker. Assume the present ranging cadence
 * persists. The fitted LP computer requires a position even for release.
 * The current published ellipse already includes the elapsed time. */
function commandYield(spec: TorpedoBlueprint, track: TrackView, ship: SpaceShip): number {
  if (!track.pos || track.status !== eTrackStatus.Confirmed || sensorEffectiveness(ship, eSensorUnitKey.Cms) <= 0) return 0;
  const dx = track.pos.x - ship.helm.s.pos.x;
  const dy = track.pos.y - ship.helm.s.pos.y;
  const range = Math.hypot(dx, dy);
  const flight = flightTime(spec, range);
  const period = track.rangeHeld && track.rangePeriod && track.rangePeriod > 0 ? track.rangePeriod : Infinity;
  // The last update may fall anywhere in a revisit. Use E[min(flight,U)^n], U uniform on [0,period].
  const gap = Math.min(flight, period);
  const second = gap ** 2 * (1 - 2 * gap / (3 * period));
  const fourth = gap ** 4 * (1 - 4 * gap / (5 * period));
  const speed = track.velocitySigma;
  if (speed === undefined) return 0;
  const acceleration = track.manoeuvreSigma ?? CmsTuning.Acceleration_kms2 / 2;
  // A position error along the approach shifts the time of closest pass.
  // Project across it and retain any remaining lag of the published mark.
  const angle = (track.errAxis ?? track.bearing) - Math.atan2(dy, dx);
  const lag2 = Math.max(0, track.uncertainty ** 2 - track.errAlong ** 2 - track.errCross ** 2);
  const across = (track.errAlong * Math.sin(angle)) ** 2 + (track.errCross * Math.cos(angle)) ** 2;
  return passYield(spec, Math.sqrt(MARK_SPREAD ** 2 * (across + lag2) + speed ** 2 * second + acceleration ** 2 * fourth / 4));
}

/** Fraction of nominal damage, 0–1. Seeker rounds use the best correlated same-FOV acquisition probability. */
export function seekerChance(type: TorpedoType, track: TrackView, ship: SpaceShip): number {
  const spec = TorpedoCatalogue.Get(type, ship.blueprint.tubeSize);
  if (GuidanceFit.CommandOnly(spec)) return commandYield(spec, track, ship);
  let best = 0;
  for (const mode of GuidanceFit.Modes(spec)) best = Math.max(best, componentChance(spec, mode, track, ship));
  return best;
}

function componentChance(spec: TorpedoBlueprint, mode: eGuidanceMode, track: TrackView, ship: SpaceShip): number {
  const own = ship.helm.s.pos;
  const range = track.pos ? Math.hypot(track.pos.x - own.x, track.pos.y - own.y) : Infinity;
  const fov = spec.seekerGeometry!.fov_deg * DEG;
  if (mode === eGuidanceMode.SemiActive || mode === eGuidanceMode.Active) {
    if (!track.pos) return 0;
    const sigma = acquisitionRcs_m2(track.rcs);
    const density = estimatedJammerDensity(track);
    let look: number;
    if (mode === eGuidanceMode.SemiActive) {
      const effectiveness = fireControlEffectiveness(ship);
      if (effectiveness <= 0 || range > ship.units.avionics.fireControl.spec.range_km) return 0;
      const clear = semiActiveReach_km(spec.seeker.semiActive!, ship.sensors.radar.spec.fireControl, effectiveness, sigma, range);
      const j1 = density > 0 ? RadarEquation.JamToNoise(spec.seeker.semiActive!, 1, density) : 0;
      const burned = Math.sqrt(Math.max(0, clear * clear - j1));
      look = Math.min(range, burned);
    } else {
      const opening = activeReach_km(spec.seeker.active!, sigma);
      const j1 = density > 0 ? RadarEquation.JamToNoise(spec.seeker.active!, 1, density) : 0;
      const clear2 = opening * opening;
      const burned = j1 > 0 ? Math.sqrt((2 * clear2 * clear2) / (j1 + Math.sqrt(j1 * j1 + 4 * clear2 * clear2))) : opening;
      look = Math.min(range, burned);
    }
    if (look <= 0) return 0;
    if (track.uncertainty <= 0) return 1;
    const footprint = look * Math.tan(fov);
    return 1 - Math.exp(-((footprint / (MARK_SPREAD * track.uncertainty)) ** 2));
  }
  if (!LaunchChannel.HasCue(track, mode)) return 0;
  if (track.pos) {
    const pickup = passivePickup_km(spec, mode, track, ship, range);
    if (pickup < range) {
      if (pickup <= 0) return 0;
      const tBlind = flightTime(spec, range - pickup);
      if (tBlind >= WEAPON_TUNING.lifetime.TTL_max_s) return 0;
      const accel = track.manoeuvreSigma ?? CmsTuning.Acceleration_kms2 / 2;
      const uEff = Math.hypot(
        MARK_SPREAD * track.uncertainty,
        Math.SQRT2 * (track.velocitySigma ?? 0) * tBlind,
        Math.SQRT2 * 0.5 * accel * tBlind * tBlind,
      );
      if (uEff <= 0) return 1;
      const footprint = pickup * Math.tan(fov);
      return 1 - Math.exp(-((footprint / uEff) ** 2));
    }
  }
  // RMS bearing error of the mark: a bearing-only track keeps it in radians; a ranged one has its
  // position error (per axis U/√2) seen from our range.
  const sigma = MARK_SPREAD * (track.pos ? track.uncertainty / Math.SQRT2 / Math.max(range, 1e-9) : track.errCross);
  if (sigma <= 0) return 1;
  return erf(fov / (sigma * Math.SQRT2));
}

export interface FireOption {
  track: number;
  reference?: number;
  type: TorpedoType;
  /** Mean damage at reference speed, hit points. */
  value: number;
  /** What a perfect solution would add by waiting: the warhead times the chance missed now. */
  shortfall: number;
}

/** The tubes ready to fire now, by the type loaded in them. */
export function readyTubes(ship: SpaceShip, time: number, type: TorpedoType): number[] {
  return ship.Bay.Tubes.flatMap((tube, index) => (tube.loaded === type && tube.readyAt <= time ? [index] : []));
}

/**
 * Shots the captain will consider. Supported rounds need a point within `supportedRange_km`.
 * The captain spends a passive round only on a confirmed contact with a current RF or IR cue.
 */
export function fireOptions(ship: SpaceShip, time: number, own: Vec2, targets: readonly TrackView[], supportedRange_km: number): FireOption[] {
  const options: FireOption[] = [];
  for (const type of TORPEDO_TYPES) {
    if (readyTubes(ship, time, type).length === 0) continue;
    const spec = TorpedoCatalogue.Get(type, ship.blueprint.tubeSize);
    const damage = spec.warhead.damage;
    for (const track of targets) {
      if (GuidanceFit.PassiveSearch(spec) && !LaunchChannel.Confirmed(track)) continue;
      // Captains apply the same range limit to illumination and command support.
      if ((GuidanceFit.RequiresIllumination(spec) || GuidanceFit.CommandOnly(spec)) && (!track.pos || Math.hypot(track.pos.x - own.x, track.pos.y - own.y) > supportedRange_km)) continue;
      const canLock = GuidanceFit.RequiresIllumination(spec) && (track.fireControlEligible ?? !!fireControlTrack(ship, track.number, time));
      if (!LaunchChannel.Evaluate(spec, track, canLock ? eLaunchLock.Prospective : eLaunchLock.None, sensorEffectiveness(ship, eSensorUnitKey.Cms) > 0).canPlan) continue;
      const chance = seekerChance(type, track, ship);
      if (chance <= 0) continue;
      options.push({ track: track.number, reference: track.reference, type, value: chance * damage, shortfall: (1 - chance) * damage });
    }
  }
  return options;
}

/**
 * Which type each tube's loader should feed: the tubes shared in proportion to the torpedoes of
 * each type aboard (magazine and tubes), by largest remainder. A type with none aboard gets none.
 */
export function loaderPlan(tubes: number, aboard: Readonly<Partial<Record<TorpedoType, number>>>): TorpedoType[] {
  const total = TORPEDO_TYPES.reduce((sum, type) => sum + (aboard[type] ?? 0), 0);
  if (total === 0 || tubes === 0) return [];
  const quota = TORPEDO_TYPES.map((type) => ({ type, exact: tubes * (aboard[type] ?? 0) / total }));
  const share = quota.map((q) => ({ ...q, n: Math.floor(q.exact) }));
  let left = tubes - share.reduce((sum, q) => sum + q.n, 0);
  for (const q of [...share].sort((a, b) => (b.exact - b.n) - (a.exact - a.n))) {
    if (left === 0) break;
    q.n++;
    left--;
  }
  return share.flatMap((q) => Array.from({ length: q.n }, () => q.type));
}

/** `total` torpedoes in the mix of a loadout (a scenario's stores for a ship of that blueprint). */
export function mixedStores(loadout: Readonly<Partial<Record<TorpedoType, number>>>, total: number): Record<TorpedoType, number> {
  const counts = Object.fromEntries(TORPEDO_TYPES.map((type) => [type, 0])) as Record<TorpedoType, number>;
  for (const type of loaderPlan(total, loadout)) counts[type]++;
  return counts;
}
