// Sector tasks, services and historical duel outcomes.
// Dependency-free definitions. Stable values and usage guide: ../ENUMS.md.

/** Legacy duel presentation states; the sector run currently uses Active and Defeat. */
export enum eDuelStatus {
  Active = 'active',
  /** Awaiting the original duel's outstanding rounds. */
  Resolving = 'resolving',
  Victory = 'victory',
  Defeat = 'defeat',
  /** Both participants were destroyed. */
  MutualLoss = 'mutual-loss',
  /** Neither participant can continue firing. */
  Disarmed = 'disarmed',
}

/** Task objectives recorded by the sector director; values are stable mission identifiers. */
export enum eMissionKind {
  /** Clear a hunting zone of its assigned patrol. */
  Hunt = 'hunt',
  /** Destroy the colliers before their convoy leaves. */
  Convoy = 'convoy',
  /** Destroy an enemy reinforcement group. */
  Strike = 'strike',
  /** Hunt a particular searching ship. */
  Destroy = 'destroy',
  /** Establish the identity of an arriving contact. */
  Identify = 'identify',
  /** Reserved patrol objective; the current director does not post it. */
  Patrol = 'patrol',
}

/** Completion state of one task, independent of whether the sector run continues. */
export enum eMissionStatus {
  Open = 'open',
  Done = 'done',
  Failed = 'failed',
}

/** What the player can ask Fleet Command for on COMM. Values also key service tuning. */
export enum eServiceKind {
  /** Replenish propellant, ordnance and countermeasures. */
  Supply = 'supply',
  /** Restore the hull and installed equipment. */
  Repair = 'repair',
}
