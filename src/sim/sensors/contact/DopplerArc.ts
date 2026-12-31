import type { eObservationChannel } from '../enums';
import type { ContactWriter } from '../picture/ContactRecord';
import type { IKinematics } from '../picture/IContactPicture';
import { SensorTuning } from '../SensorTuning';
import type { SensorHistory } from './SensorHistory';

interface IEndpoint
{
    readonly Time: number;
    readonly Angle: number;
    readonly Range: number;
    readonly Radial: number;
    readonly Own: IKinematics;
    readonly RadialError: number;
    readonly RangeError: number;
    readonly AngleError: number;
    readonly Pointing: number;
}

/** A past lower bound on manoeuvring capability from two monostatic Doppler returns. */
export class DopplerArc
{
    private readonly _start = new Map<eObservationChannel, IEndpoint>();
    private _trials = 0;

    public Restart(): void
    {
        this._start.clear();
    }

    public Clone(): DopplerArc
    {
        const copy = new DopplerArc();
        copy._trials = this._trials;
        for (const [channel, endpoint] of this._start) copy._start.set(channel, endpoint);
        return copy;
    }

    public Measure(hold: SensorHistory, own: IKinematics, record: ContactWriter): void
    {
        const look = hold.Hit;
        const plot = look?.Plot;
        if (!look || !plot || !('range' in plot) || plot.ghost || look.Radial === null || plot.errRadial === undefined
            || look.Range_km === null || !(look.Range_km > 0)) return;

        const sample: IEndpoint = {
            Time: look.Time, Angle: look.Bearing, Range: look.Range_km, Radial: look.Radial,
            Own: { pos: { ...own.pos }, vel: { ...own.vel } },
            RadialError: plot.errRadial, RangeError: plot.errAlong,
            AngleError: Math.sqrt(hold.Precision!.Bearing), Pointing: Math.sqrt(hold.Precision!.BearingOwn),
        };
        const first = this._start.get(look.Channel);
        const limit = SensorTuning.classifier.arc_s;
        if (!first || sample.Time - first.Time >= limit) this._start.set(look.Channel, sample);
        if (!first || sample.Time <= first.Time || sample.Time - first.Time > limit + look.Cell.Revisit_s) return;
        this.Compare(first, sample, record);
    }

    private Compare(a: IEndpoint, b: IEndpoint, record: ContactWriter): void
    {
        const dt = b.Time - a.Time;
        // Spend a lifetime error budget over all comparisons. Sum 1/(n(n+1)) = 1.
        // Six Gaussian bounds cover rate at both ends, summed range, relative angle and two absolute angles.
        const n = ++this._trials;
        const bounds = 6;
        const z = Math.sqrt(2 * Math.log(bounds * n * (n + 1) / SensorTuning.classifier.epsilon.accel));
        const vx = (b.Own.pos.x - a.Own.pos.x) / dt;
        const vy = (b.Own.pos.y - a.Own.pos.y) / dt;
        const relative = (p: IEndpoint): number => p.Radial
            + (p.Own.vel.x - vx) * Math.cos(p.Angle) + (p.Own.vel.y - vy) * Math.sin(p.Angle);
        const error = (p: IEndpoint): number => z * (p.RadialError
            + Math.hypot(p.Own.vel.x - vx, p.Own.vel.y - vy) * Math.hypot(p.AngleError, p.Pointing));

        // Subtract the chord velocity dotted with the change in sight line.
        // A constant world velocity then gives zero, even through a close crossing.
        const angle = b.Angle - a.Angle;
        const turn = 1 - Math.cos(angle);
        const sum = a.Range + b.Range;
        const change = relative(b) - relative(a) - sum * turn / dt;
        // Same set throughout the arc. Common pointing bias cancels in the difference.
        const da = z * Math.hypot(a.AngleError, b.AngleError, b.Pointing - a.Pointing);
        const turnError = Math.abs(Math.sin(angle)) * da + da * da / 2;
        const rangeError = z * (a.RangeError + b.RangeError);
        const rotationError = (rangeError * turn + (sum + rangeError) * turnError) / dt;
        const margin = (error(a) + error(b) + rotationError) / dt;
        const lower = Math.abs(change) / dt - margin;
        if (!(lower > (record.accel ?? 0))) return;
        record.accel = lower;
        record.accelerationAt = b.Time;
        record.accelerationSpan = dt;
        record.accelerationMargin = margin;
    }
}
