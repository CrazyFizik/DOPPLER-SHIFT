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
  /** Electronic-countermeasure variation. */
  Ew = 'ew',
  /** Broadside ejection order and scatter, independent of DRFM. */
  Cmee = 'cmee',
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
  /** Strength and colour of folded and reflected echoes. Append only. */
  Ghost = 'ghost',
  /** The radar display's raw returns: per-look noise around the estimates and false returns from the laws. Append only. */
  Display = 'display',
  /** One observer's seed for recognition, independent of contact creation order. */
  Identification = 'identification',
}
