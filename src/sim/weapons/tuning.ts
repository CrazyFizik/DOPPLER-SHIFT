import { eSeekerMode, eGuidanceLaw, ePastEstimate } from './enums';

// Weapon tuning (docs/design/doppler-shift.md §5), in one plain object. Times in game seconds,
// distances in km, accelerations in km/s².

const GUIDANCE_LAWS: Readonly<Record<eSeekerMode, eGuidanceLaw>> = {
  [eSeekerMode.SemiActive]: eGuidanceLaw.Proportional,
  [eSeekerMode.Active]: eGuidanceLaw.Proportional,
  [eSeekerMode.AntiRadiation]: eGuidanceLaw.Proportional,
  [eSeekerMode.Infrared]: eGuidanceLaw.Proportional,
};

interface GuidanceTuning {
  lostLifetime_s: number;
  fuelOut_s: number;
  laws: Readonly<Record<eSeekerMode, eGuidanceLaw>>;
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
   * A destroyed ship breaks into `min`-`max` large fragments, each `rcsShare` of its radar
   * cross-section, flung out at `spread_kms` (one sigma) about its drift. Radar tracks them like
   * rocks: no plume, no emission. They drift off after `life_s`, the time a wreck stays in the sector.
   */
  debris: { min: 3, max: 5, rcsShare: 0.25, spread_kms: 0.1, life_s: 3_600 },
  /** Hull readouts are in percent of the structure's hit points (its full-load mass, t). */
  hull: { points: 100 },
} as const;
