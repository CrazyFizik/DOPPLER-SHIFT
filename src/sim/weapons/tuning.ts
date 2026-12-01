// Weapon tuning (docs/design/doppler-shift.md §5), in one plain object. Times in game seconds,
// distances in km, accelerations in km/s².

export const WEAPON_TUNING = {
  /** Torpedo guidance shared by every type (each type's numbers: torpedoBlueprints.ts). */
  guidance: {
    /**
     * A torpedo that lost its target self-destructs if it has no fresh fix in this time, s: ten
     * minutes covers a target that cuts its drive for a short coast and burns again, and keeps a
     * round that lost its target from drifting across the sector for the rest of its life.
     */
    selfDestruct_s: 600,
    /** Proportional navigation constant. */
    navigationConstant: 4,
    /** Shares of the Δv kept back: by the midcourse for the terminal phase, by the terminal
     * phase for its last corrections. */
    midcourseReserve: 0.3,
    terminalReserve: 0.15,
    /** A torpedo fired at a bearing-only contact first aims this far along the bearing, km. */
    bearingAim_km: 20_000,
  },
  /** Torpedo tubes (how many: the ship blueprint): loading one takes `reload_s`; a salvo fires the ready tubes `salvoInterval_s` apart. */
  tubes: { reload_s: 600, salvoInterval_s: 5, declaration_s: 120 },
  /** Hull readouts are in percent of the structure's hit points (its full-load mass, t). */
  hull: { points: 100 },
} as const;
