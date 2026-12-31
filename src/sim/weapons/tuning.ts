import { ePastEstimate } from './enums';

// Weapon tuning, in one plain object. Times in game seconds,
// distances in km, accelerations in km/s².

interface GuidanceTuning {
  pursuitTime_s: number;
  accelerationTau_s: number;
  pastEstimate: ePastEstimate;
  pastCheck_km: number;
  navigationConstant: number;
}

/** Shared guidance settings keep configurable enum fields open to every declared member. */
const GUIDANCE_TUNING: Readonly<GuidanceTuning> = {
  /** Pure pursuit damps drift across the bearing in the launch frame. */
  pursuitTime_s: 5,
  /** Time constant for smoothing changes in the reported velocity, in game seconds. */
  accelerationTau_s: 8,
  /** Response after a supported CMD pass (ePastEstimate). */
  pastEstimate: ePastEstimate.Seek,
  /** Only evaluate a pass in the immediate vicinity of the estimate. */
  pastCheck_km: 200,
  /** Default dimensionless gain for a PN computer without an override. */
  navigationConstant: 4,
};

export const WEAPON_TUNING = {
  /** Shared flight deadlines in game seconds. Sensor updates never extend them. */
  lifetime: {
    /** Four hours from release, including unpowered flight and search. */
    TTL_max_s: 14_400,
    /** Ten minutes of drift once all propellant is spent. */
    TTL_s: 600,
  },
  /** Common flight settings. TorpedoAssembly resolves each model from its fitted parts. */
  guidance: GUIDANCE_TUNING,
  /** Nominal damage compares equal impact speeds on an S1 SARH scale. */
  assembly: {
    gravity_kms2: 0.00980665,
    /** A straight departure from relative rest leaves the same Δv to cancel the gained speed. */
    defaultApproachFraction: 0.5,
    fragmentShare: 0.5,
    referenceDamage: 100,
    referenceSpeed_kms: 7,
    dispersionSpeed_kms: 1.5,
  },
  /**
   * Arm at this many fragment radii from the moving launcher or when it is gone.
   * Arming latches. The launcher can take fragments at the inclusive edge or on a return pass.
   */
  fuse: { armMargin: 1 },
  /**
   * A tube takes reload_s to refill. Each ship spaces all releases by salvoInterval_s,
   * one game minute (one second at x60), including rapid key presses and AI orders.
   * Different flight profiles can still cross after launch.
   */
  tubes: { reload_s: 600, salvoInterval_s: 60 },
  /**
   * A drive that goes up leaves `min`-`max` small fragments, each `rcsShare` of the hull's radar
   * cross-section, flung out fast (`spread_kms`, one sigma). Nothing else of the ship remains. In
   * space they never stop: they drift out of radar reach by themselves within an hour or two. They
   * are removed from the sector after a game day (`life_s`), a bookkeeping bound on the object list.
   */
  fragments: { min: 10, max: 20, rcsShare: 0.02, spread_kms: 1, life_s: 86_400 },
  /** A hull broken in the middle: the stern piece, `rcsShare` of the cross-section, parts at `parting_kms`. */
  sternPiece: { rcsShare: 0.4, parting_kms: 0.02 },
  /** Hull readouts express remaining section points as a percentage of the original frame total. */
  hull: { points: 100 },
} as const;
