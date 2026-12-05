import type { RadarState } from '../sim/sensors/radar';
import type { Order } from '../sim/ship/spaceShip';

/** RADAR switches the search and fire-control radars together, on every station: on unless both
 *  already transmit. Fire control then locks the selected ranged track by itself. */
export function radarSwitchOrders(radar: Pick<RadarState, 'on' | 'fireControlOn'>): Order[] {
  const on = !(radar.on && radar.fireControlOn);
  return [{ kind: 'radar', on }, { kind: 'fireControl', on }];
}
