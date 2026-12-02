// The passive sensors and the combat management system as ship units (sensor-model §7): each
// passive receiver processes its own returns, and the CMS fuses them into numbered tracks. The
// blueprint's sensors mass, less both radars and the EW suite, is split among them by `share`.
//   cms   Combat management system: the tracker, IFF and the fire-control and datalink hand-off.
//   esm   ESM receiver: bearings to transmitters, and the radar warning receiver (RWR).
//   irst  Infrared search and track: bearings to drive plumes and flares.
//   pcl   Passive coherent location: echoes of other ships' radars, with a range when the
//         illuminator is known.

import sensors from '../../../data/sensors.json';
import { checkShape, dataError, withIds } from '../data';

export type SensorUnitKey = 'cms' | 'esm' | 'irst' | 'pcl';

export interface SensorUnitSpec {
  id: string;
  /** System type: the unit's role (the damage board's name). */
  systemType: string;
  /** Model name: the make of the set (ENG). */
  model: string;
  /** Share of the blueprint's remaining sensors mass. */
  share: number;
}

export const SENSOR_UNITS: Readonly<Record<SensorUnitKey, SensorUnitSpec>> = withIds(sensors);
checkShape('sensors.json', sensors, sensors.cms);
const total = Object.values(SENSOR_UNITS).reduce((sum, unit) => sum + unit.share, 0);
if (Math.abs(total - 1) > 1e-9) dataError('sensors.json', 'share', `the shares add up to ${total}, not 1`);
