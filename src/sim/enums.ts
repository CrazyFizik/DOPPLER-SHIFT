// Simulation-wide deterministic random-stream identifiers.
// Dependency-free definitions. Stable values and usage guide: ../ENUMS.md.

/** Every consumer of randomness gets its own stream, so a new one never shifts anyone else's noise. */
export enum eStreamPurpose {
  /** Search and fire-control measurement noise. */
  Radar = 'radar',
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
}
