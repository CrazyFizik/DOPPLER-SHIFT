// What a captain's weapons officer weighs: for each torpedo it could fire
// now, the chance its seeker finds the target, times the warhead. No hand-set weights: every
// number comes from the torpedo's components (torpedoBlueprints.ts), their physics (seeker.ts,
// the same the round uses in flight) and what our own track says of the target.
//
// The round's seeker components are tried in turn; each misses on its own, so the chance is
// 1 − Π(1 − p) over the components it carries:
//   semiActive, active  the seeker looks within its field of view θ of the aim point from the
//     farthest it can detect the target: the handover, or nearer if its radar equation (on the
//     track's measured cross-section) reaches less far. That footprint has radius R = L·tan θ; the
//     track's error is a circular Gaussian whose RMS radius is the shown uncertainty U, so the
//     chance the target is inside it is 1 − exp(−R²/U²). Semi-active needs our LOCK on it: fire
//     control working and the target within its range. A track no radar has measured has no
//     cross-section yet; its footprint is taken at the handover.
//   antiRadiation, infrared  the round looks down the line it flies, within θ of it. With a
//     one-sigma bearing error σ the chance is erf(θ / (σ√2)). Anti-radiation needs a target that
//     transmits (a radar or a jammer heard on ESM now), infrared one whose plume we see now.
import { fireControlEffectiveness, fireControlTrack, sensorEffectiveness, type SpaceShip } from '../ship/spaceShip';
import type { TrackView } from '../ship/view';
import { launchRequiresIllumination, seekerModes, TORPEDO_TYPES, type TorpedoBlueprint, type TorpedoType } from '../weapons/torpedoBlueprints';
import { TorpedoCatalogue } from '../weapons/TorpedoCatalogue';
import { LaunchChannel } from '../weapons/LaunchChannel';
import { activeReach_km, semiActiveReach_km } from '../weapons/seeker';
import { eGuidanceMode } from '../weapons/enums';
import type { Vec2 } from '../vec';
import { eTrackSource, eSensorUnitKey, eTrackStatus } from '../sensors/enums';
import { isDeliberateEmitter } from '../sensors/emitterActivity';

const DEG = Math.PI / 180;

/** The error function (Abramowitz and Stegun 7.1.26, |error| < 1.5e-7). */
export function erf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const a = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * a);
  const poly = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  return sign * (1 - poly * Math.exp(-a * a));
}

/** The contact transmits now: a radar, a LOCK or a jammer heard on ESM (an IFF burst is too short to home on). */
export function transmitting(track: TrackView): boolean {
  if (track.activeEmitters !== undefined) return track.activeEmitters.some(isDeliberateEmitter);
  // Compatibility for hand-built views; shipView always supplies per-kind current activity.
  return track.emitter !== undefined && isDeliberateEmitter(track.emitter) && track.sources.includes(eTrackSource.Esm);
}

/** The chance a torpedo of this type, fired by `ship`, finds this contact, 0–1. */
export function seekerChance(type: TorpedoType, track: TrackView, ship: SpaceShip): number {
  const spec = TorpedoCatalogue.Get(type, ship.blueprint.tubeSize);
  let missed = 1;
  for (const mode of seekerModes(spec)) missed *= 1 - componentChance(spec, mode, track, ship);
  return 1 - missed;
}

function componentChance(spec: TorpedoBlueprint, mode: eGuidanceMode, track: TrackView, ship: SpaceShip): number {
  if (mode === eGuidanceMode.Command) {
    if (!track.pos || track.status !== eTrackStatus.Confirmed || sensorEffectiveness(ship, eSensorUnitKey.Cms) <= 0) return 0;
    return track.uncertainty > 0 ? 1 - Math.exp(-((spec.fuse.proximity_km / track.uncertainty) ** 2)) : 1;
  }
  const own = ship.helm.s.pos;
  const range = track.pos ? Math.hypot(track.pos.x - own.x, track.pos.y - own.y) : Infinity;
  if (mode === eGuidanceMode.SemiActive || mode === eGuidanceMode.Active) {
    if (!track.pos) return 0;
    let reach: number;
    if (mode === eGuidanceMode.SemiActive) {
      const effectiveness = fireControlEffectiveness(ship);
      if (effectiveness <= 0 || range > ship.units.avionics.fireControl.spec.range_km) return 0;
      reach = track.rcs === undefined ? Infinity
        : semiActiveReach_km(spec.seeker.semiActive!, ship.sensors.radar.spec.fireControl, effectiveness, track.rcs, range);
    } else {
      reach = track.rcs === undefined ? Infinity : activeReach_km(spec.seeker.active!, track.rcs);
    }
    const look = Math.min(spec.midcourse?.handover_km ?? range, reach);
    if (track.uncertainty <= 0) return look > 0 ? 1 : 0;
    const footprint = look * Math.tan(spec.seeker[mode]!.fov_deg * DEG);
    return 1 - Math.exp(-((footprint / track.uncertainty) ** 2));
  }
  if (mode === eGuidanceMode.AntiRadiation ? !transmitting(track) : !track.sources.includes(eTrackSource.Infrared)) return 0;
  // One-sigma bearing error: a bearing-only track keeps it in radians; a ranged one has its
  // position error (per axis U/√2) seen from our range.
  const sigma = track.pos ? track.uncertainty / Math.SQRT2 / Math.max(range, 1e-9) : track.errCross;
  if (sigma <= 0) return 1;
  return erf((spec.seeker[mode]!.fov_deg * DEG) / (sigma * Math.SQRT2));
}

export interface FireOption {
  track: number;
  type: TorpedoType;
  /** Expected damage: seeker chance times the warhead, hit points. */
  value: number;
  /** What a perfect solution would add by waiting: the warhead times the chance missed now. */
  shortfall: number;
}

/** The tubes ready to fire now, by the type loaded in them. */
export function readyTubes(ship: SpaceShip, time: number, type: TorpedoType): number[] {
  return ship.weapons.tubes.flatMap((tube, index) => (tube.loaded === type && tube.readyAt <= time ? [index] : []));
}

/**
 * Every torpedo the ship could fire now at one of these contacts. A supported torpedo needs a
 * ranged track within `supportedRange_km`; semi-active support also needs fire control.
 * an anti-radiation one needs a transmitter and nothing else.
 */
export function fireOptions(ship: SpaceShip, time: number, own: Vec2, targets: readonly TrackView[], supportedRange_km: number): FireOption[] {
  const options: FireOption[] = [];
  for (const type of TORPEDO_TYPES) {
    if (readyTubes(ship, time, type).length === 0) continue;
    const spec = TorpedoCatalogue.Get(type, ship.blueprint.tubeSize);
    const damage = spec.warhead.damage;
    for (const track of targets) {
      // A semi-active round (SARH) leaves only under our LOCK: fire control must hold the track.
      if (spec.midcourse && (!track.pos || Math.hypot(track.pos.x - own.x, track.pos.y - own.y) > supportedRange_km)) continue;
      const canLock = launchRequiresIllumination(spec) && !!fireControlTrack(ship, track.number, time);
      if (!LaunchChannel.Available(spec, track, track.sources, canLock, sensorEffectiveness(ship, eSensorUnitKey.Cms) > 0)) continue;
      const chance = seekerChance(type, track, ship);
      if (chance <= 0) continue;
      options.push({ track: track.number, type, value: chance * damage, shortfall: (1 - chance) * damage });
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
