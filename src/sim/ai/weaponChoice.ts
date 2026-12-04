// What a captain's weapons officer weighs (doppler-shift.md §5): for each torpedo it could fire
// now, the chance its seeker finds the target, times the warhead. No hand-set weights: every
// number comes from the torpedo blueprint and the ship's own track.
//
//   FAST (datalink, semi-active then active): the seeker looks within `basket_km` of the aim
//   point. The track's error is a circular Gaussian whose RMS radius is the shown uncertainty U,
//   so the chance the target is inside the basket R is 1 − exp(−R²/U²).
//   ARM (anti-radiation, no datalink): flies down the line it was launched on and takes a
//   transmitter within half its gate of that line. With a one-sigma bearing error σ the chance is
//   erf(½gate / (σ√2)). It needs a target that transmits: a radar or a jammer heard on ESM now.
import type { SpaceShip } from '../ship/spaceShip';
import type { TrackView } from '../ship/view';
import { TORPEDOES, TORPEDO_TYPES, type TorpedoType } from '../weapons/torpedoBlueprints';
import type { Vec2 } from '../vec';
import { eTrackSource, eEmitterKind } from '../sensors/enums';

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
  return (track.emitter === eEmitterKind.Radar || track.emitter === eEmitterKind.FireControl || track.emitter === eEmitterKind.Jammer) && track.sources.includes(eTrackSource.Esm);
}

/** The chance a torpedo of this type finds this contact, 0–1. */
export function seekerChance(type: TorpedoType, track: TrackView, own: Vec2): number {
  const spec = TORPEDOES[type];
  if (spec.datalink) {
    if (!track.pos) return 0;
    if (track.uncertainty <= 0) return 1;
    return 1 - Math.exp(-((spec.seeker.basket_km / track.uncertainty) ** 2));
  }
  if (!transmitting(track)) return 0;
  // One-sigma bearing error: a bearing-only track keeps it in radians; a ranged one has its
  // position error (per axis U/√2) seen from our range.
  const sigma = track.pos
    ? track.uncertainty / Math.SQRT2 / Math.max(Math.hypot(track.pos.x - own.x, track.pos.y - own.y), 1e-9)
    : track.errCross;
  if (sigma <= 0) return 1;
  return erf((spec.seeker.gate_deg * DEG / 2) / (sigma * Math.SQRT2));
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
 * Every torpedo the ship could fire now at one of these contacts. A datalink torpedo needs a
 * ranged track within `datalinkRange_km` (it flies on our track and, semi-active, on our LOCK);
 * an anti-radiation one needs a transmitter and nothing else.
 */
export function fireOptions(ship: SpaceShip, time: number, own: Vec2, targets: readonly TrackView[], datalinkRange_km: number): FireOption[] {
  const options: FireOption[] = [];
  for (const type of TORPEDO_TYPES) {
    if (readyTubes(ship, time, type).length === 0) continue;
    const damage = TORPEDOES[type].warhead.damage;
    for (const track of targets) {
      if (TORPEDOES[type].datalink && (!track.pos || Math.hypot(track.pos.x - own.x, track.pos.y - own.y) > datalinkRange_km)) continue;
      const chance = seekerChance(type, track, own);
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
export function loaderPlan(tubes: number, aboard: Readonly<Record<TorpedoType, number>>): TorpedoType[] {
  const total = TORPEDO_TYPES.reduce((sum, type) => sum + aboard[type], 0);
  if (total === 0 || tubes === 0) return [];
  const quota = TORPEDO_TYPES.map((type) => ({ type, exact: tubes * aboard[type] / total }));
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
  const full = Object.fromEntries(TORPEDO_TYPES.map((type) => [type, loadout[type] ?? 0])) as Record<TorpedoType, number>;
  const counts = Object.fromEntries(TORPEDO_TYPES.map((type) => [type, 0])) as Record<TorpedoType, number>;
  for (const type of loaderPlan(total, full)) counts[type]++;
  return counts;
}
