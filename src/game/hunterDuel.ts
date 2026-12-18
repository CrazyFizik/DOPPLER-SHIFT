// The encounter the sector run lives in: Kestrel's helm, the ship and the encounter, and the
// run's verdict for the bridge. The sector director (sector.ts) brings everyone else.
import { createEncounter, type Encounter } from '../sim/ship/encounter';
import type { Environment } from '../sim/environment';
import { createDefaultFlight } from '../sim/ship/flightState';
import { createSpaceShip, PlayerHelm, type SpaceShip } from '../sim/ship/spaceShip';
import { eSide } from '../sim/ship/enums';
import { eDuelStatus } from './enums';

export interface HunterDuel {
  playerHelm: PlayerHelm;
  player: SpaceShip;
  raider: SpaceShip;
  encounter: Encounter;
  status: eDuelStatus;
  /** Encounter IDs of the torpedoes still in flight when the mission entered resolution. */
  readonly roundsAtResolution: Set<number>;
}

/**
 * The open sector: Kestrel alone at New Khiva in a quiet environment; the sector
 * director (sector.ts) brings everyone else. There is no single opponent, so `raider` is the
 * player and the duel's verdict is not used: the run ends when Kestrel is lost.
 */
export function createOpenDuel(flight = createDefaultFlight(), environment: Environment, seed: number): HunterDuel {
  const playerHelm = new PlayerHelm();
  const player = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, flight, playerHelm);
  player.transponder.Switch(false);
  return { playerHelm, player, raider: player, encounter: createEncounter(seed, [player], environment), status: eDuelStatus.Active, roundsAtResolution: new Set() };
}
