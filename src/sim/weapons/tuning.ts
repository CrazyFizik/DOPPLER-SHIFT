import { ePastEstimate } from './enums';

// Weapon tuning, in one plain object. Times in game seconds,
// distances in km, accelerations in km/s².

interface GuidanceTuning {
  lostLifetime_s: number;
  fuelOut_s: number;
  pursuitTime_s: number;
  minimumClosing_kms: number;
  accelerationTau_s: number;
  pastEstimate: ePastEstimate;
  pastCheck_km: number;
  navigationConstant: number;
  finalBurnRange_km: number;
  midcourseReserve: number;
  terminalReserve: number;
  bearingAim_km: number;
}

/** Shared guidance settings keep configurable enum fields open to every declared member. */
const GUIDANCE_TUNING: Readonly<GuidanceTuning> = {
  /**
   * A torpedo that held a target and lost it disarms and is lost if it has no fresh fix in this
   * time, s: its life runs from the last fix, not from the launch. Half an hour covers a target
   * that cuts its drive for a long coast and burns again, and keeps a round that lost its target
   * from drifting across the sector indefinitely.
   */
  lostLifetime_s: 1800,
  /**
   * A torpedo whose Δv is spent coasts this long, its fuse still armed, then disarms, s: a round
   * that spent its last Δv on terminal corrections still reaches a target it is closing on.
   */
  fuelOut_s: 120,
  /** Pure pursuit damps drift across the bearing in the launch frame. */
  pursuitTime_s: 5,
  /** Keep some steering authority while separation is still increasing. */
  minimumClosing_kms: 0.5,
  /** Time constant for smoothing changes in the reported velocity, in game seconds. */
  accelerationTau_s: 8,
  /** A round past its estimate with no target in its seeker (ePastEstimate). */
  pastEstimate: ePastEstimate.Seek,
  /** Only evaluate a pass in the immediate vicinity of the estimate. */
  pastCheck_km: 200,
  /** Proportional navigation constant. */
  navigationConstant: 4,
  /** All fitted motors switch budgets at this estimated distance, independent of receiver state. */
  finalBurnRange_km: 3000,
  /** Shares protected from optional acceleration. Corrections can still spend the reserve. */
  midcourseReserve: 0.3,
  terminalReserve: 0.15,
  /** A torpedo fired at a bearing-only contact first aims this far along the bearing, km. */
  bearingAim_km: 20_000,
};

export const WEAPON_TUNING = {
  /** Torpedo guidance shared by every type (each type's numbers: torpedoBlueprints.ts). */
  guidance: GUIDANCE_TUNING,
  /**
   * The fuse arms once the round is first this many of its fragment radii from its launcher (or
   * the launcher is gone), and stays armed: its own burst cannot reach the ship that fired it.
   */
  fuse: { armMargin: 1 },
  /**
   * Torpedo tubes (how many: the ship blueprint): loading one takes `reload_s`; a salvo fires the
   * ready tubes `salvoInterval_s` apart: half a game minute (half a second at x60), so the rounds
   * string out along the track and the target's point defence meets them one at a time.
   */
  tubes: { reload_s: 600, salvoInterval_s: 30 },
  /**
   * A drive that goes up leaves `min`-`max` small fragments, each `rcsShare` of the hull's radar
   * cross-section, flung out fast (`spread_kms`, one sigma). Nothing else of the ship remains. In
   * space they never stop: they drift out of radar reach by themselves within an hour or two. They
   * are removed from the sector after a game day (`life_s`), a bookkeeping bound on the object list.
   */
  fragments: { min: 10, max: 20, rcsShare: 0.02, spread_kms: 1, life_s: 86_400 },
  /** A hull broken in the middle: the stern piece, `rcsShare` of the cross-section, parts at `parting_kms`. */
  sternPiece: { rcsShare: 0.4, parting_kms: 0.02 },
  /** Hull readouts are in percent of the structure's hit points (its full-load mass, t). */
  hull: { points: 100 },
} as const;
