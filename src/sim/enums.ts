// Simulation-wide deterministic random-stream identifiers.
// Keep serialized values stable across saved scenarios and replay fixtures.

/** Every consumer of randomness gets its own stream, so a new one never shifts anyone else's noise. */
export enum eStreamPurpose {
  /** Search radar measurement noise. */
  Radar = 'radar',
  /** The fire-control radar's LOCK dwells (STT). */
  FireControl = 'fireControl',
  /** Passive-radar returns. */
  Passive = 'passive',
  /** Radio-bearing and emission measurements. */
  Esm = 'esm',
  /** Infrared bearings. */
  Ir = 'ir',
  /** Reserved tracker stream; its index must not be reused. */
  Tracker = 'tracker',
  /** Reserved captain stream; its index must not be reused. */
  Ai = 'ai',
  /** Chaff, flare and electronic-countermeasure variation. */
  Ew = 'ew',
  /** Point-defence interception rolls. */
  Weapons = 'weapons',
  /** Hit locations, unit damage and wreck fragments. */
  Damage = 'damage',
  /** Intermittent faults in damaged units. */
  Faults = 'faults',
  /** Proximity-fuse interaction with chaff clouds. */
  Fuse = 'fuse',
  /** Bearings of one-off flashes and launch declarations. */
  Events = 'events',
  /** Time to evacuate the complete crew after a survivable hull loss. Append only. */
  Crew = 'crew',
  /** Ghost looks of the contact picture: folded and reflected echoes, false-alarm births and re-hits. Append only. */
  Ghost = 'ghost',
  /** The radar display's raw returns: per-look noise around the estimates and false returns from the laws. Append only. */
  Display = 'display',
  /** Contact existence thresholds, independent of the receiver and estimation streams. */
  Existence = 'existence',
  /** One observer's seed for recognition, independent of contact creation order. */
  Identification = 'identification',
}
