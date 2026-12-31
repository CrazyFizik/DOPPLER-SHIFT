import type { IKinematics } from '../../../src/sim/sensors/picture/IContactPicture';
import { eBearingSensor, eEmitterKind, eRangeSensor, eObservationChannel } from '../../../src/sim/sensors/enums';
import { ObservationBuffer } from '../../../src/sim/sensors/ObservationBuffer';
import type { IBearingPlot } from '../../../src/sim/sensors/Observation';
import { EsmReceiver } from '../../../src/sim/sensors/units/EsmReceiver';
import { Irst } from '../../../src/sim/sensors/units/Irst';
import type { IRadarPlot } from '../../../src/sim/sensors/radar/RadarEcho';

export const DEG = Math.PI / 180;
export function point(x: number, y = 0, vx = 0, vy = 0): IKinematics
{
    return { pos: { x, y }, vel: { x: vx, y: vy } };
}
export const OWN = point(0);

/** Neutral test inputs. The caller supplies the scene and integrates exactly one log per tick. */
export function frame(time: number, revisit = 1): ObservationBuffer
{
    const log = new ObservationBuffer(time);
    const cell = { Revisit_s: revisit, Range_km: 2, Bearing_rad: 2 * DEG, Radial_kms: 0.8 };
    log.Configure(eObservationChannel.Search, cell);
    log.Configure(eObservationChannel.FireControl, cell);
    log.Configure(eObservationChannel.Passive, cell);
    log.Configure(eObservationChannel.Esm, EsmReceiver.Cell());
    log.Configure(eObservationChannel.Infrared, Irst.Cell());
    return log;
}

export function fix(log: ObservationBuffer, id: number | null, state: IKinematics, overrides: Partial<IRadarPlot> = {}): void
{
    const { x, y } = state.pos;
    const passive = overrides.kind === eRangeSensor.Passive;
    log.Hit({
        kind: eRangeSensor.Radar, objectId: id, pos: { x, y }, range: Math.hypot(x, y), bearing: Math.atan2(y, x),
        ...(passive ? {} : { radial: 0, errRadial: 0.01 }),
        errAlong: 1, errCross: 1, amplitude: 1_010, snr: 1_000, perRcs: 1_000, accuracy_km: 1, refinement: 1,
        ...overrides,
    });
}

export function line(log: ObservationBuffer, id: number, bearing: number, err: number, overrides: Partial<IBearingPlot> = {}): void
{
    const ir = overrides.kind === eBearingSensor.Ir;
    const plot: IBearingPlot = {
        kind: eBearingSensor.Esm, objectId: id, bearing, err, origin: OWN.pos, radial: 0, snr: 10,
        ...(ir ? { emitter: 'plume', intensity: 1 } : { emitter: eEmitterKind.Radar }),
        ...overrides,
    };
    log.HitBearing(plot, plot.snr!);
}
