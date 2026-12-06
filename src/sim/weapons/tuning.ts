import { eGuidanceMode, eGuidanceLaw, ePastEstimate } from './enums';

// Weapon tuning (docs/design/doppler-shift.md §5), in one plain object. Times in game seconds,
// distances in km, accelerations in km/s².

const GUIDANCE_LAWS: Readonly<Record<eGuidanceMode, eGuidanceLaw>> = {
  [eGuidanceMode.SemiActive]: eGuidanceLaw.Proportional,
  [eGuidanceMode.Active]: eGuidanceLaw.Proportional,
  [eGuidanceMode.AntiRadiation]: eGuidanceLaw.Proportional,
  [eGuidanceMode.Infrared]: eGuidanceLaw.Proportional,
  [eGuidanceMode.Command]: eGuidanceLaw.Proportional,
};

interface GuidanceTuning {
  lostLifetime_s: number;
  fuelOut_s: number;
  laws: Readonly<Record<eGuidanceMode, eGuidanceLaw>>;
  pursuitTime_s: number;
  pastEstimate: ePastEstimate;
  navigationConstant: number;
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
  /**
   * The steering law of each seeker mode; the midcourse flies proportional navigation. The
   * infrared seeker measures a bearing only, but the rate of that bearing is all proportional
   * navigation needs: pure pursuit (turn the velocity onto the line of sight) lagged every
   * crossing target and missed it after the lock, so infrared flies PN too. Pursuit stays a
   * law a mode can be given here.
   */
  laws: GUIDANCE_LAWS,
  /** Pure pursuit turns the velocity across the line of sight away with this time constant, s. */
  pursuitTime_s: 5,
  /** A round past its estimate with no target in its seeker (ePastEstimate). */
  pastEstimate: ePastEstimate.Seek,
  /** Proportional navigation constant. */
  navigationConstant: 4,
  /** Shares of the Δv kept back: by the midcourse for the terminal phase, by the terminal
   * phase for its last corrections. */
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
  tubes: { reload_s: 600, salvoInterval_s: 30, declaration_s: 120 },
  /**
   * A drive that goes up leaves `min`-`max` small fragments, each `rcsShare` of the hull's radar
   * cross-section, flung out fast (`spread_kms`, one sigma): they leave the plot quickly and are
   * gone after `life_s` (damage-system.md §3). Nothing else of the ship remains.
   */
  fragments: { min: 10, max: 20, rcsShare: 0.02, spread_kms: 1, life_s: 600 },
  /** A hull broken in the middle: the stern piece, `rcsShare` of the cross-section, parts at `parting_kms`. */
  sternPiece: { rcsShare: 0.4, parting_kms: 0.02 },
  /** Hull readouts are in percent of the structure's hit points (its full-load mass, t). */
  hull: { points: 100 },
} as const;
