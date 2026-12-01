// The encounter the sector run lives in: Kestrel's helm, the ship and the encounter, and the
// run's verdict for the bridge. The sector director (sector.ts) brings everyone else.
import { createEncounter, type Encounter } from '../sim/ship/encounter';
import type { Environment } from '../sim/environment';
import { createDefaultFlight } from '../sim/ship/flightState';
import { createSpaceShip, PlayerHelm, type SpaceShip } from '../sim/ship/spaceShip';

export type DuelStatus = 'active' | 'resolving' | 'victory' | 'defeat' | 'mutual-loss' | 'disarmed';

export interface HunterDuel {
  playerHelm: PlayerHelm;
  player: SpaceShip;
  raider: SpaceShip;
  encounter: Encounter;
  status: DuelStatus;
  /** Encounter IDs of the torpedoes still in flight when the mission entered resolution. */
  readonly roundsAtResolution: Set<number>;
}

/**
 * The open sector: Kestrel alone at Arrival Anchorage in a quiet environment; the sector
 * director (sector.ts) brings everyone else. There is no single opponent, so `raider` is the
 * player and the duel's verdict is not used: the run ends when Kestrel is lost.
 */
export function createOpenDuel(flight = createDefaultFlight(), environment: Environment): HunterDuel {
  const playerHelm = new PlayerHelm();
  const player = createSpaceShip(1, { side: 'blue', hullNumber: 11 }, flight, playerHelm);
  player.transponder.on = false;
  return { playerHelm, player, raider: player, encounter: createEncounter(1, [player], environment), status: 'active', roundsAtResolution: new Set() };
}
