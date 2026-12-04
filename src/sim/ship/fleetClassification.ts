import { eFleetClass, eService } from './enums';
import { FLEET_CLASSES } from './registry';

/**
 * Design check for the opening game's PB, PG, FS and FF roles. Full-load mass and service
 * distinguish a patrol boat, formation patrol ship, independent corvette and frigate.
 * Uses the fleet register's indicative bands; this is not a replacement for exact blueprint
 * classification (specialist craft, destroyers and capital ships need mission information).
 * An unsupported mass/service combination has no answer rather than silently changing class.
 */
export function classifyPatrolHull(fullMass_t: number, service: eService): eFleetClass | undefined {
  if (!Number.isFinite(fullMass_t) || fullMass_t <= 0) return undefined;
  const candidates = service === eService.Formation
    ? [eFleetClass.Boat, eFleetClass.PatrolShip] as const
    : [eFleetClass.Corvette, eFleetClass.Frigate] as const;
  return candidates.find((kind) => {
    const [minimum, maximum] = FLEET_CLASSES[kind].mass_t;
    return fullMass_t >= minimum && (kind === eFleetClass.Boat ? fullMass_t < maximum : fullMass_t <= maximum);
  });
}
