import type { RadarState } from '../sim/sensors/radar';
import type { Order } from '../sim/ship/spaceShip';

export function radarSwitchOrders(station: string, control: 'radar' | 'fireControl',
  radar: Pick<RadarState, 'on' | 'fireControlOn'>): Order[] {
  if (station === 'station-navigation' && control === 'radar') {
    const on = !(radar.on && radar.fireControlOn);
    return [{ kind: 'radar', on }, { kind: 'fireControl', on }];
  }
  if (station === 'station-weapon') {
    const on = control === 'radar' ? !radar.on : !radar.fireControlOn;
    return [{ kind: control, on }];
  }
  return [];
}
