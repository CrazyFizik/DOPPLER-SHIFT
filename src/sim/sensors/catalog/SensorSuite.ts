// The passive sensors and the combat management system as ship units: each
// passive receiver processes its own returns, and the CMS fuses them into numbered tracks. The
// blueprint's sensors mass, less both radars and the EW suite, is split among them by `share`.
//   cms   Combat management system: the tracker, IFF and the fire-control and datalink hand-off.
//   esm   ESM receiver: bearings to transmitters, and the radar warning receiver (RWR).
//   irst  Infrared search and track: bearings to drive plumes and flares.
//   pcl   Passive coherent location: echoes of other ships' radars, with a range when the
//         illuminator is known.

import sensors from '../../../../data/sensors.json';
import { checkOneOf, checkShape, dataError, freezeData, withIds } from '../../data';
import { eSensorUnitKey } from '../enums';
import type { IInfraredPassBand } from '../InfraredBand';
import type { IRfReceiver } from '../radar/RadarEquation';

/**
 * A direction finder by amplitude comparison over `dfAntennas` squinted spiral antennas, each
 * covering 360°/N: its bearing error is that beam over 1.6·√(2 SNR), as a monopulse, never better
 * than the calibration floor (see passive.dfError_rad).
 */
export interface IDirectionFinder
{
    dfAntennas: number;
    /** No bearing is better than this, degrees: the DF calibration. */
    bearingFloor_deg: number;
}

export interface IPclDirectReceiver extends IRfReceiver, IDirectionFinder
{
}

export interface ISensorUnitSpec
{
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
    /** ESM only: the direction finder's antennas and calibration floor (see DirectionFinder). */
    dfAntennas?: number;
    bearingFloor_deg?: number;
    /** Maximum retained contact lifetimes, including tentative and lost records. CMS only. */
    contactCapacity?: number;
    /** PCL's own direct-pulse receiver; absent for other roles. */
    directReceiver?: IPclDirectReceiver;
    /** IRST only: its pass band, µm, low and high edge. */
    band_um?: readonly number[];
}

checkShape('sensors.json', sensors, sensors.cms, ['contactCapacity', 'sensitivity_dBm', 'dfAntennas', 'bearingFloor_deg', 'directReceiver', 'band_um']);
const Roles = Object.values(eSensorUnitKey);

export class SensorSuite
{
    private constructor() {}

    public static readonly Models: Readonly<Record<string, ISensorUnitSpec>> = freezeData(Object.fromEntries(
        Object.entries(withIds(sensors)).map(([id, model]) =>
        {
            const role = checkOneOf('sensors.json', `${id}.role`, model.role, Roles);
            if (!model.model.trim() || !model.description.trim() || !model.systemType.trim() || !(model.share > 0 && model.share <= 1))
            {
                dataError('sensors.json', id, 'expected model and system names and a mass share in (0, 1]');
            }
            const capacity = 'contactCapacity' in model ? model.contactCapacity : undefined;
            if (role === eSensorUnitKey.Cms ? !Number.isSafeInteger(capacity) || !(Number(capacity) > 0) : capacity !== undefined)
            {
                dataError('sensors.json', id + '.contactCapacity', 'expected a positive integer for the CMS only');
            }
            const sensitivity = 'sensitivity_dBm' in model ? model.sensitivity_dBm : undefined;
            if (role === eSensorUnitKey.Esm ? !Number.isFinite(sensitivity) : sensitivity !== undefined)
            {
                dataError('sensors.json', `${id}.sensitivity_dBm`, 'expected a finite ESM threshold, absent for other sensor roles');
            }
            const antennas = 'dfAntennas' in model ? model.dfAntennas : undefined;
            const floor = 'bearingFloor_deg' in model ? model.bearingFloor_deg : undefined;
            if (role === eSensorUnitKey.Esm
                ? !(Number.isInteger(antennas) && Number(antennas) >= 2 && Number.isFinite(floor) && Number(floor) >= 0)
                : antennas !== undefined || floor !== undefined)
            {
                dataError('sensors.json', `${id}.dfAntennas`, 'expected an ESM direction finder: at least 2 antennas and a nonnegative floor');
            }
            // The JSON union loses optional member types; validate the asserted shape below.
            const direct = ('directReceiver' in model ? model.directReceiver : undefined) as IPclDirectReceiver | undefined;
            if (role === eSensorUnitKey.Pcl)
            {
                const path = `${id}.directReceiver`;
                checkShape('sensors.json', { [path]: direct }, {
                    sensitivity_dBm: 0, maxRange_km: 1, gain_dBi: 0, dfAntennas: 1, bearingFloor_deg: 0,
                });
                if (!direct || !Object.values(direct).every(Number.isFinite) || direct.maxRange_km <= 0
        || !Number.isInteger(direct.dfAntennas) || direct.dfAntennas < 2 || direct.bearingFloor_deg < 0)
                {
                    dataError('sensors.json', path, 'expected finite receiver parameters, positive range and nonnegative angular errors');
                }
            }
            else if (direct !== undefined) dataError('sensors.json', `${id}.directReceiver`, 'only a PCL unit has a direct receiver');
            const band = ('band_um' in model ? model.band_um : undefined) as readonly number[] | undefined;
            if (role === eSensorUnitKey.Irst
                ? !(band?.length === 2 && band.every(Number.isFinite) && band[0] > 0 && band[1] > band[0])
                : band !== undefined)
            {
                dataError('sensors.json', `${id}.band_um`, 'expected an IRST pass band [low, high] in µm, low > 0; absent for other roles');
            }
            return [id, { ...model, role }];
        }),
    ));

    /** The pass band of `spec`, an IRST model the loader has checked. */
    public static InfraredBand(spec: ISensorUnitSpec): IInfraredPassBand
    {
        if (spec.band_um === undefined) throw new Error(`${spec.id} has no infrared band`);
        return { Low_um: spec.band_um[0], High_um: spec.band_um[1] };
    }

    /** The ESM direction finder of `spec`, an ESM model the loader has checked. */
    public static DirectionFinder(spec: ISensorUnitSpec): IDirectionFinder
    {
        if (spec.dfAntennas === undefined || spec.bearingFloor_deg === undefined) throw new Error(`${spec.id} has no direction finder`);
        return { dfAntennas: spec.dfAntennas, bearingFloor_deg: spec.bearingFloor_deg };
    }

    /**
     * The reference ESM: the set Burevestnik fits. Measurement helpers that are not given a receiver,
     * and the design's accuracy order, use it.
     */
    public static readonly ReferenceEsm: ISensorUnitSpec = SensorSuite.Models.esm90;
}
