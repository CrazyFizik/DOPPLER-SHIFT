import { SIM_DT } from '../clock';
import { ENVIRONMENT_IDS, type Environment } from '../environment';
import type { SpaceShip } from './spaceShip';
import { Encounter } from '../encounter/Encounter';

export { Encounter, TORPEDO_IDS } from '../encounter/Encounter';
export { streamFor } from '../encounter/streams';
export { recordBlast, ReactorBlast, shatter, shipLost } from '../encounter/shipPhases';
export { beaconIllumination } from '../encounter/scene';

export function emptyEnvironment(): Environment {
  return { fields: [], objects: [], nextId: ENVIRONMENT_IDS };
}

export function createEncounter(seed: number, ships: readonly SpaceShip[], environment: Environment = emptyEnvironment()): Encounter {
  return new Encounter(seed, ships, environment);
}

export function stepEncounter(encounter: Encounter, dt: number): void {
  encounter.Step(dt);
}

/** Game time of the encounter, s. */
export function encounterTime(encounter: Encounter): number {
  return encounter.timeTicks * SIM_DT;
}
