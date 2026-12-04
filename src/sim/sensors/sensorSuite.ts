// The passive sensors and the combat management system as ship units (sensor-model §7): each
// passive receiver processes its own returns, and the CMS fuses them into numbered tracks. The
// blueprint's sensors mass, less both radars and the EW suite, is split among them by `share`.
//   cms   Combat management system: the tracker, IFF and the fire-control and datalink hand-off.
//   esm   ESM receiver: bearings to transmitters, and the radar warning receiver (RWR).
//   irst  Infrared search and track: bearings to drive plumes and flares.
//   pcl   Passive coherent location: echoes of other ships' radars, with a range when the
//         illuminator is known.

import sensors from '../../../data/sensors.json';
import { checkOneOf, checkShape, dataError, freezeData, withIds } from '../data';

export type SensorUnitKey = 'cms' | 'esm' | 'irst' | 'pcl';

export interface SensorUnitSpec {
  id: string;
  role: SensorUnitKey;
  description: string;
  /** System type: the unit's role (the damage board's name). */
  systemType: string;
  /** Model name: the make of the set (ENG). */
  model: string;
  /** Share of the blueprint's remaining sensors mass. */
  share: number;
}

checkShape('sensors.json', sensors, sensors.cms);
const roles = ['cms', 'esm', 'irst', 'pcl'] as const;
export const SENSOR_UNITS: Readonly<Record<string, SensorUnitSpec>> = freezeData(Object.fromEntries(
  Object.entries(withIds(sensors)).map(([id, model]) => {
    const role = checkOneOf('sensors.json', `${id}.role`, model.role, roles);
    if (!model.model.trim() || !model.description.trim() || !model.systemType.trim() || !(model.share > 0 && model.share <= 1)) {
      dataError('sensors.json', id, 'expected model and system names and a mass share in (0, 1]');
    }
    return [id, { ...model, role }];
  }),
));
