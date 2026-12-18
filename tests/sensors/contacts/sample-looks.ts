import type { Kinematics } from '../../../src/sim/sensors/picture/IContactPicture';
import { eBearingSensor, eEmitterKind, eRangeSensor, eObservationChannel } from '../../../src/sim/sensors/enums';
import { LookLog } from '../../../src/sim/sensors/Look';
import type { BearingPlot } from '../../../src/sim/sensors/observation';
import { esmCell, irCell } from '../../../src/sim/sensors/passive';
import type { RadarPlot } from '../../../src/sim/sensors/radar';

export const DEG = Math.PI / 180;
export function point(x: number, y = 0, vx = 0, vy = 0): Kinematics
{
    return { pos: { x, y }, vel: { x: vx, y: vy } };
}
export const OWN = point(0);

/** Neutral test inputs. The caller supplies the scene and integrates exactly one log per tick. */
export function frame(time: number, revisit = 1): LookLog
{
    const log = new LookLog(time);
    const cell = { Revisit_s: revisit, Range_km: 2, Bearing_rad: 2 * DEG, Radial_kms: 0.8 };
    log.Configure(eObservationChannel.Search, cell);
    log.Configure(eObservationChannel.FireControl, cell);
    log.Configure(eObservationChannel.Passive, cell);
    log.Configure(eObservationChannel.Esm, esmCell());
    log.Configure(eObservationChannel.Infrared, irCell());
    return log;
}

export function fix(log: LookLog, id: number | null, state: Kinematics, overrides: Partial<RadarPlot> = {}): void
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

export function line(log: LookLog, id: number, bearing: number, err: number, overrides: Partial<BearingPlot> = {}): void
{
    const ir = overrides.kind === eBearingSensor.Ir;
    const plot: BearingPlot = {
        kind: eBearingSensor.Esm, objectId: id, bearing, err, origin: OWN.pos, radial: 0, snr: 10,
        ...(ir ? { emitter: 'plume', intensity: 1 } : { emitter: eEmitterKind.Radar }),
        ...overrides,
    };
    log.HitBearing(plot, plot.snr!);
}
