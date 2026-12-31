import type { ContactRecord } from '../../src/sim/sensors/picture/ContactRecord';
import { ContactQueries } from '../../src/sim/sensors/picture/ContactQueries';
import { wrapAngle, type Vec2 } from '../../src/sim/vec';
import { eTrackMode, eTrackSource, eTrackStatus } from '../../src/sim/sensors/enums';
import type { IBearingPlot } from '../../src/sim/sensors/Observation';
import { SensorTuning } from '../../src/sim/sensors/SensorTuning';
import { CmsTuning } from '../../src/sim/sensors/units/CmsTuning';

interface PassiveLook
{
    effectiveness: number;
    heading: number;
    throttle: number;
}

interface Miss
{
    readonly time: number;
    readonly exposure: number;
}

/** Only the measurement reference uses negative infrared evidence. Keep it off the game's rows. */
export class InfraredAbsence
{
    private static readonly _history = new WeakMap<ContactRecord, { lastLook: number; misses: Miss[] }>();

    public static Misses(record: ContactRecord): readonly Miss[]
    {
        const history = InfraredAbsence._history.get(record);
        if (!history) return [];
        // A direct observation may arrive between calls to the reference classifier.
        if ((record.sourceSeen[eTrackSource.Infrared] ?? -Infinity) >= history.lastLook)
        {
            InfraredAbsence._history.delete(record);
            return [];
        }
        return history.misses;
    }

    /** One IRST pass: `plots` are its detected IR bearings, `receiver` the set's state. */
    public static Record(records: readonly ContactRecord[], plots: readonly IBearingPlot[], time: number, origin: Vec2, receiver: PassiveLook): void
    {
        const ir = SensorTuning.ir;
        for (const record of records)
        {
            if (!InfraredAbsence.Valid(record, time) || receiver.effectiveness <= 0 || record.mode === eTrackMode.Datum)
            {
                InfraredAbsence._history.delete(record);
                continue;
            }
            const history = InfraredAbsence._history.get(record) ?? { lastLook: -Infinity, misses: [] };
            if (time - history.lastLook < ir.update_s - 1e-6) continue;
            history.misses = InfraredAbsence.Misses(record).filter(look => time - look.time < ir.smoothing_s);
            history.lastLook = time;
            InfraredAbsence._history.set(record, history);
            const at = record.pos!;
            const bearing = Math.atan2(at.y - origin.y, at.x - origin.x);
            const distance = Math.max(1, Math.hypot(at.x - origin.x, at.y - origin.y));
            const uncertainty = record.uncertainty;
            const baffle = SensorTuning.baffle_deg * Math.PI / 180 + Math.min(Math.PI, 3 * uncertainty / distance);
            if (receiver.throttle > 0 && Math.abs(wrapAngle(bearing - receiver.heading - Math.PI)) <= baffle) continue;
            // A heat plot anywhere in the bearing gate defeats absence, whoever it came from.
            const heat = plots.some((plot) =>
            {
                const predicted = ContactQueries.PredictedBearing(record, plot.origin, time);
                return wrapAngle(plot.bearing - predicted.bearing) ** 2 / Math.max(1e-12, plot.err ** 2 + predicted.sigma ** 2) <= SensorTuning.esm.bearingGate;
            });
            if (heat)
            {
                history.misses = [];
                continue;
            }
            // The far edge of the position estimate is conservative: uncertainty cannot make absence stronger.
            const range = distance + 3 * uncertainty;
            history.misses.push({ time, exposure: (ir.rangeRef_km / range) ** 2 * receiver.effectiveness });
            const limit = Math.ceil(ir.smoothing_s / ir.update_s);
            if (history.misses.length > limit) history.misses.splice(0, history.misses.length - limit);
        }
    }

    private static Valid(record: ContactRecord, time: number): boolean
    {
        return record.status === eTrackStatus.Confirmed && record.pos !== null && record.mode !== eTrackMode.Acquiring
            && time - record.lastRange <= CmsTuning.SourceRecent_s[eTrackSource.Radar];
    }
}
