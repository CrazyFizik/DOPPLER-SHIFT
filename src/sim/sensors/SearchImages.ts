import { add, fromAngle, type Vec2 } from '../vec';
import { eSearchPattern } from './enums';
import type { ObservationBuffer } from './ObservationBuffer';
import type { IRadarPlot } from './radar/RadarEcho';
import type { IRadarSweep } from './units/RadarControls';
import { Detection } from './signals/Detection';
import { ContactQueries } from './picture/ContactQueries';

interface IImageHistory
{
    readonly Trip: number;
    Last: number;
    Alternate: boolean;
    Name?: string;
}

/** The game display's repeating scale. Only the observer's own observations can settle an image. */
export class SearchImages
{
    private readonly _history = new Map<number, IImageHistory>();
    private readonly _independent = new Map<number, number>();
    private _serial = 0;
    private _width?: number;
    private _remainingArc = 0;

    /** A restarted or replaced set cannot reuse the earlier picture's private image keys. */
    public Clear(): void
    {
        this._history.clear();
        this._independent.clear();
        this._width = undefined;
        this._remainingArc = 0;
    }

    /** Once all channels have reported, settle the search portion of the pass before numbering it. */
    public Resolve(log: ObservationBuffer, from: number, end: number, origin: Vec2, sweep: Pick<IRadarSweep, 'range_km' | 'swept'>,
        pattern: eSearchPattern, diffuse?: number): void
    {
        const time = log.Time;
        const width = sweep.range_km;
        // Dragging NAV through successive scales must not issue a number at every intermediate width.
        if (this._width !== undefined && this._width !== width)
        {
            this._history.clear();
            this._remainingArc = 2 * Math.PI;
        }
        this._width = width;
        const settling = this._remainingArc > 0;
        if (settling) this._remainingArc -= sweep.swept;
        this.OtherRanges(log, end);
        const majority = pattern === eSearchPattern.Majority;
        for (const [id, history] of this._history)
            if (time - history.Last > ContactQueries.MemoryDuration) this._history.delete(id);

        for (let i = from; i < end; i++)
        {
            const look = log.Looks[i];
            if (!look.Detected || !look.Plot) continue;
            const plot = look.Plot as IRadarPlot;
            const fold = plot.fold;
            const source = fold?.source ?? look.Source;
            if (source === null || source === diffuse || (!fold && (look.Absorbed || plot.ghost))) continue;
            if (this._independent.has(source))
            {
                if (fold) log.Image(i, { ...plot, ghost: undefined });
                this._history.delete(source);
                continue;
            }
            if (!fold && !majority)
            {
                this._history.delete(source);
                continue;
            }

            const trip = fold?.trip ?? 0;
            let history = this._history.get(source);
            if (!history || history.Trip !== trip)
            {
                history = { Trip: trip, Last: -Infinity, Alternate: false };
                this._history.set(source, history);
            }
            // A second visit in a three-visit window settles a faint reading.
            const age = time - history.Last;
            history.Last = time;
            if (majority && (look.Snr >= Detection.ReferenceSnr || (age > 0 && Math.round(age / look.Cell.Revisit_s) <= 2)))
            {
                history.Name = undefined;
                if (fold) log.Image(i, { ...plot, ghost: undefined });
                continue;
            }

            const staggered = pattern === eSearchPattern.Staggered;
            const alternate = staggered ? history.Alternate : !fold;
            if (staggered) history.Alternate = !history.Alternate;
            else if (!settling) history.Name ??= 'fold:' + source + ':' + this._serial++;
            const range = alternate ? (plot.range + width / 2) % width : plot.range;
            const pos = alternate ? add(origin, fromAngle(plot.bearing, range)) : plot.pos;
            log.Image(i, { ...plot, objectId: null, range, pos, ghost: history.Name,
                paintOnly: staggered || settling ? true : undefined, profileQuality: undefined });
        }
    }

    /** Independent positions last until the next expected visit. A bearing cannot supply range. */
    private OtherRanges(log: ObservationBuffer, end: number): void
    {
        for (const [id, until] of this._independent) if (log.Time >= until) this._independent.delete(id);
        for (let i = end; i < log.Looks.length; i++)
        {
            const look = log.Looks[i];
            if (!look.Detected || look.Absorbed || look.Range_km === null || look.Source === null || look.Plot?.ghost) continue;
            this._history.delete(look.Source);
            const until = Math.max(this._independent.get(look.Source) ?? 0, look.Time + look.Cell.Revisit_s);
            this._independent.set(look.Source, until);
        }
    }

    public CopyFrom(other: SearchImages): void
    {
        this._serial = other._serial;
        this._width = other._width;
        this._remainingArc = other._remainingArc;
        this._history.clear();
        this._independent.clear();
        for (const [id, entry] of other._history) this._history.set(id, { ...entry });
        for (const [id, at] of other._independent) this._independent.set(id, at);
    }
}
