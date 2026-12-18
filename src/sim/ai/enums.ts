// Fleet command assignments shared by captains and the sector director.
// Keep serialized values stable across saved scenarios and replay fixtures.

/** Captain's weighted emission choice; the physical FC mode is derived separately. */
export enum eFireControlDecision {
  Idle = 'idle',
  Track = 'track',
  Dark = 'dark',
}

/** What a group is for: hunters answer reports; patrols hold their post; convoys guard a ship. */
export enum eGroupRole {
  /** Can be redirected to contact reports. */
  Hunter = 'hunter',
  /** Holds a post, the circle of its patrol route; its pull weighs going out and breaking off. */
  Patrol = 'patrol',
  /** Protects a guarded ship until it is lost or recalled. */
  Convoy = 'convoy',
}

/** Formation catalogue keys. The scenario supplies the ships for a transport or garrison. */
export enum eGroupTemplate
{
    StrikeGroup = 'csg',
    TacticalGroup = 'tg',
    Squadron = 'squadron',
    EscortGroup = 'mio',
    Transport = 'transport',
    Garrison = 'garrison',
}

/** Short designations are separate from the stable catalogue keys. */
export enum eGroupTemplateCode
{
    StrikeGroup = 'SG',
    TacticalGroup = 'TG',
    Squadron = 'SQ',
    EscortGroup = 'EG',
}
