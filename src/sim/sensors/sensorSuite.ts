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
import { eSensorUnitKey } from './enums';
import type { RfReceiver } from './radarEquation';

export interface PclDirectReceiver extends RfReceiver {
  bearingSigma_deg: number;
  bearingFloor_deg: number;
}

export interface SensorUnitSpec {
  id: string;
  role: eSensorUnitKey;
  description: string;
  /** System type: the unit's role (the damage board's name). */
  systemType: string;
  /** Model name: the make of the set (ENG). */
  model: string;
  /** Share of the blueprint's remaining sensors mass. */
  share: number;
  /** Effective intercept threshold for ESM, dBm; other sensor roles do not use it. */
  sensitivity_dBm?: number;
  /** PCL's own direct-pulse receiver; absent for other roles. */
  directReceiver?: PclDirectReceiver;
}

checkShape('sensors.json', sensors, sensors.cms, ['sensitivity_dBm', 'directReceiver']);
const roles = Object.values(eSensorUnitKey);
export const SENSOR_UNITS: Readonly<Record<string, SensorUnitSpec>> = freezeData(Object.fromEntries(
  Object.entries(withIds(sensors)).map(([id, model]) => {
    const role = checkOneOf('sensors.json', `${id}.role`, model.role, roles);
    if (!model.model.trim() || !model.description.trim() || !model.systemType.trim() || !(model.share > 0 && model.share <= 1)) {
      dataError('sensors.json', id, 'expected model and system names and a mass share in (0, 1]');
    }
    const sensitivity = 'sensitivity_dBm' in model ? model.sensitivity_dBm : undefined;
    if (role === eSensorUnitKey.Esm ? !Number.isFinite(sensitivity) : sensitivity !== undefined) {
      dataError('sensors.json', `${id}.sensitivity_dBm`, 'expected a finite ESM threshold, absent for other sensor roles');
    }
    // The JSON union loses optional member types; validate the asserted shape below.
    const direct = ('directReceiver' in model ? model.directReceiver : undefined) as PclDirectReceiver | undefined;
    if (role === eSensorUnitKey.Pcl) {
      const path = `${id}.directReceiver`;
      checkShape('sensors.json', { [path]: direct }, {
        sensitivity_dBm: 0, maxRange_km: 1, gain_dBi: 0, bearingSigma_deg: 1, bearingFloor_deg: 0,
      });
      if (!direct || !Object.values(direct).every(Number.isFinite) || direct.maxRange_km <= 0
        || direct.bearingSigma_deg < 0 || direct.bearingFloor_deg < 0) {
        dataError('sensors.json', path, 'expected finite receiver parameters, positive range and nonnegative angular errors');
      }
    } else if (direct !== undefined) dataError('sensors.json', `${id}.directReceiver`, 'only a PCL unit has a direct receiver');
    return [id, { ...model, role }];
  }),
));
