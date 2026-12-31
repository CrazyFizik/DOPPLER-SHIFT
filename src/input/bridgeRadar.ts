import type { IRadarState } from '../sim/sensors/units/RadarControls';
import type { Order } from '../sim/ship/spaceShip';

/** With both sets available one key arms the pair. A lone active transmitter must always be stoppable. */
export function radarSwitchOrders(radar: Pick<IRadarState, 'on' | 'fireControlOn'> & {
  available?: boolean; fireControlAvailable?: boolean;
}): Order[] {
  const partial = radar.available === false || radar.fireControlAvailable === false;
  const on = partial ? !(radar.on || radar.fireControlOn) : !(radar.on && radar.fireControlOn);
  return [{ kind: 'radar', on }, { kind: 'fireControl', on }];
}
