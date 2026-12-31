import type { SpaceShip } from '../../src/sim/ship/spaceShip';
import type { ITubeState } from '../../src/sim/weapons/bay/TorpedoTube';
import { TORPEDO_TYPES } from '../../src/sim/weapons/catalog/TorpedoCatalogue';
import type { TorpedoType } from '../../src/sim/weapons/catalog/TorpedoBlueprint';

/** Set up a specific departure arrangement, counting occupied positions once. */
export function prepareBay(ship: SpaceShip, positions = ship.Bay.Tubes, stores?: Readonly<Partial<Record<TorpedoType, number>>>): void {
  const manifest = Object.fromEntries(TORPEDO_TYPES.map(type => [type, stores
    ? (stores[type] ?? 0) + positions.filter(tube => tube.loaded === type).length
    : ship.Bay.Aboard(type)]));
  ship.Bay.Issue(manifest, positions);
}

export function setTube(ship: SpaceShip, index: number, state: Partial<ITubeState>): void {
  prepareBay(ship, ship.Bay.Tubes.map((tube, i) => i === index ? { ...tube, ...state } : tube));
}
