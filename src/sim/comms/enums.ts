// Radio communications: nets of the band plan (data/comms.json).
// Keep serialized values stable across saved scenarios and replay fixtures.

/** A block of the communications band plan; values are the `comms.json` net keys. */
export enum eCommsNet {
  /** The Martian Republic's channels: its fleet net, base and command links. */
  MartianRepublic = 'martianRepublic',
  /** Open civil traffic. */
  Civil = 'civil',
  /** The Solar Empire's channels. */
  SolarEmpire = 'solarEmpire',
}

/** What a terminal's report says; values are stable serialized identifiers. */
export enum eFleetReport {
  /** Out of turn: the main engine started or stopped, so the last report no longer extrapolates. */
  Maneuver = 'maneuver',
  /** Out of turn: the fire-control radar locked a contact; the report carries the contact's position. */
  Illuminate = 'illuminate',
  /** Out of turn: a round left a tube. */
  Launch = 'launch',
  /** Out of turn: an installed unit's damage state changed. */
  Status = 'status',
  /** The SOS beacon's call on the shared distress channel: the caller's position and pennant, in the clear. */
  Distress = 'distress',
}
