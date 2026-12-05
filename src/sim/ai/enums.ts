// Fleet command assignments shared by captains and the sector director.
// Dependency-free definitions. Stable values and usage guide: ../../ENUMS.md.

/** What a group is for: hunters answer reports; patrols keep their area; convoys guard a ship. */
export enum eGroupRole {
  /** Can be redirected to contact reports. */
  Hunter = 'hunter',
  /** Holds its assigned patrol area. */
  Patrol = 'patrol',
  /** Protects a guarded ship until it is lost or recalled. */
  Convoy = 'convoy',
}

/** A group's make-up, from data/groupTemplates.json: which classes, how many of each. */
export enum eGroupTemplate {
  /** Capital ship group: a battleship or battlecruiser, cruisers, destroyers and a few smaller ships. */
  Csg = 'csg',
  /** Squadron: two to four ships of one class. */
  Squadron = 'squadron',
}
