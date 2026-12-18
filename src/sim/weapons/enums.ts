// Torpedo sensing, steering and termination reasons.
// Keep serialized values stable across saved scenarios and replay fixtures.

/** Guidance modes; fitted terminal receivers are tried in catalogue order. */
export enum eGuidanceMode {
  /** Follow reflected energy from the launching ship's fire-control radar. */
  SemiActive = 'semiActive',
  /** Search with the torpedo's own transmitting radar. */
  Active = 'active',
  /** Home passively on a radar or jammer transmitter. */
  AntiRadiation = 'antiRadiation',
  /** Follow an infrared source such as an engine plume. */
  Infrared = 'infrared',
  /** Follow command updates received from the launching ship over datalink. */
  Command = 'command',
}

/** Steering laws. The fitted model keeps its law across receiver changes. */
export enum eGuidanceLaw {
  /** Turn against line-of-sight rotation to intercept. */
  Proportional = 'proportional',
  /** Add the target's observed transverse acceleration to proportional navigation. */
  Augmented = 'augmented',
  /** Turn toward the target's current bearing. */
  Pursuit = 'pursuit',
}

/**
 * What a round with no target in its seeker does once it has passed its estimate of the target:
 *   seek   turn back and keep steering for the estimate, searching around it;
 *   coast  stop steering and fly straight on, searching ahead; it steers again on a new target.
 */
export enum ePastEstimate {
  /** Continue steering toward the last estimated target position. */
  Seek = 'seek',
  /** Fly straight until the seeker acquires a target. */
  Coast = 'coast',
}

/** Why a round expired without a burst; recorded in the launching bridge's combat log. */
export enum eDisarmReason {
  /** Propellant spent and the post-burn coast allowance elapsed. */
  Fuel = 'fuel',
  /** A previously acquired target stayed lost beyond the tracking allowance. */
  Lost = 'lost',
  /** The round never acquired a target before its lifetime elapsed. */
  Unfound = 'unfound',
}
