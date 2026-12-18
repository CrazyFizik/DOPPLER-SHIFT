import { wrapAngle } from '../../vec';
import { eTrackSource, type eObservationChannel } from '../enums';
import type { SensorCell } from '../Look';
import { SENSOR_TUNING } from '../tuning';
import type { Kinematics } from './IContactPicture';
import type { Contact } from './Contact';
import { DetectionChances } from './DetectionChances';
import type { Held, LookPass } from './LookPass';
import { Resolution } from './Resolution';

/** A cooperative fix's cell: the source's own word places it exactly, finer than any sensor resolves. */
const EXACT: SensorCell = Object.freeze({ Revisit_s: 0, Range_km: 1e-6, Bearing_rad: 1e-9, Radial_kms: 1e-6 });

/** Where the picture holds a source: in the finest ranged cell holding it, and in the narrowest line. */
interface Region
{
    readonly Contact: Contact;
    readonly State: Kinematics;
    readonly Bearing: number;
    Ranged: SensorCell | null;
    Line_rad: number;
    LineSensor: eTrackSource | null;
}

/** How precisely the picture holds a source: its finest ranged cell's area (km·rad), and its narrowest line and that line's channel. */
export interface SourcePrecision
{
    readonly Area: number;
    readonly Line_rad: number;
    readonly LineSensor: eTrackSource | null;
}

/**
 * Which sources the CMS reads as one track. Every source the picture holds has a region, set by the
 * most precise channel holding it: a ranged channel places it in its resolution cell; a bearing
 * channel draws a cone of its line's error, never narrower than half the cell of a channel that
 * images (IR). A receiver sorts pulses by their measured angle of arrival: its cone is its error.
 * Each set retains its own cell until its evidence expires. A sparse search observation cannot
 * overwrite a finer fire-control dwell or keep a discontinued dwell alive.
 * A source its contact holds by its own report (an open transponder's reply, a fleet report) is
 * placed exactly: two such sources are never one, and a line over one belongs to it.
 *
 * Two sources are one track while their regions overlap:
 * - both placed: their separation in the coarser of their ranged cells (range, bearing and radial
 *   speed, `Resolution.Separation`) is under one cell. The radar decides; the lines both carry
 *   change nothing;
 * - otherwise the directions must overlap. A line with no position can join a point along it.
 * Overlapping cells must also agree with any independently held positions.
 * A merged pair parts only beyond `tracker.splitFactor` (1.5) times that bound: the backlash. The
 * separation follows the last sampled geometry carried at constant velocity between detections.
 * An unobserved member may stay with its lead. Its other overlaps expire so they cannot
 * create a new association during a gap.
 *
 * A group is a lead and the sources merged with it, not every chain of merged pairs: a file of ships
 * spaced under one cell reads as several blobs, not as one stretched over all of them. A placed
 * source is led only by a placed one, so two ships a radar tells apart never share a track; a line
 * joins the placed track it overlaps. A new group is led by its most precisely held source, then
 * its brightest. A group keeps its lead until a finer range resolves its members. At equal range
 * precision the larger group leads. A member that no longer overlaps its lead leaves.
 */
export class PatchResolver
{
    /** Per channel, its last measurement of each source it detected and still holds. */
    private readonly _held = new Map<eObservationChannel, Map<number, Held>>();
    /** Merged pairs under both their sources. */
    private readonly _merged = new Map<number, Set<number>>();
    /** Member → its group's lead; a lead and a free source are absent. */
    private readonly _leadOf = new Map<number, number>();
    /** Each source's brightest look power when last detected, to choose a new group's lead. */
    private readonly _power = new Map<number, number>();
    /** The pass's regions. */
    private _regions = new Map<number, Region>();

    /** Visit each unresolved group once, in deterministic order. */
    public Resolve(pass: LookPass, own: Kinematics, time: number, sources: ReadonlyMap<number, Contact>, reported: readonly Contact[]): readonly number[][]
    {
        // A coarser hit replaces a finer cell only after the finer set was due again.
        for (const hit of pass.Detections)
        {
            const { Sensor: sensor, Channel: receiver } = hit.Strongest;
            let channel = this._held.get(receiver);
            if (!channel) this._held.set(receiver, channel = new Map());
            const last = channel.get(hit.Source);
            if (!last || !PatchResolver.Finer(sensor, last, hit.Finest) || time - last.Time >= last.Cell.Revisit_s)
                channel.set(hit.Source, hit.Finest);
        }
        for (const [source, value] of pass.Power) this._power.set(source, value);
        this._regions = this.Regions(own, time, sources, reported);
        this.Pairs(own);
        return this.Groups();
    }

    /** How precisely the pass holds a source, if any channel holds it. */
    public Precision(source: number): SourcePrecision | undefined
    {
        const region = this._regions.get(source);
        if (region === undefined) return undefined;
        return { Area: region.Ranged === null ? Infinity : PatchResolver.Area(region.Ranged), Line_rad: region.Line_rad, LineSensor: region.LineSensor };
    }

    /** A source no longer held releases its pairs. */
    public Forget(source: number): void
    {
        for (const other of [...this._merged.get(source) ?? []]) this.Unpair(source, other);
        for (const [member, lead] of this._leadOf) if (member === source || lead === source) this._leadOf.delete(member);
        this._regions.delete(source);
        this._power.delete(source);
        for (const held of this._held.values()) held.delete(source);
    }

    /** Whether hold `a` places its source more precisely than `b` on one channel: a smaller cell, or a narrower line. */
    public static Finer(sensor: eTrackSource, a: Held, b: Held): boolean
    {
        if (Number.isFinite(a.Cell.Range_km)) return PatchResolver.Area(a.Cell) < PatchResolver.Area(b.Cell);
        return PatchResolver.LineError(sensor, a) < PatchResolver.LineError(sensor, b);
    }

    /**
     * Every source some channel holds, in the finest cell and the narrowest line holding it. A
     * single detection can resolve two sources until the next look is due or misses.
     */
    private Regions(own: Kinematics, time: number, sources: ReadonlyMap<number, Contact>, reported: readonly Contact[]): Map<number, Region>
    {
        const regions = new Map<number, Region>();
        // A fleet report can separate two earlier echoes even when every receiver is silent.
        for (const contact of reported)
        {
            const state = contact.SampleAt(time, true);
            if (!state) continue;
            const bearing = Math.atan2(state.pos.y - own.pos.y, state.pos.x - own.pos.x);
            regions.set(contact.Source, { Contact: contact, State: state, Bearing: bearing, Ranged: EXACT, Line_rad: Infinity, LineSensor: null });
        }
        for (const [receiver, held] of this._held)
        {
            for (const [source, hold] of held)
            {
                const contact = sources.get(source);
                const channel = contact?.Channels.get(receiver);
                if (!contact || !channel || hold.Time !== time && !channel.Resolves(DetectionChances.IsRanged(channel.Sensor), time))
                {
                    held.delete(source);
                    continue;
                }
                let region = regions.get(source);
                const ranged = Number.isFinite(hold.Cell.Range_km);
                if (region === undefined || ranged && region.Ranged === null)
                {
                    const state = contact.SampleAt(time, ranged);
                    if (state === null) continue;
                    const bearing = Math.atan2(state.pos.y - own.pos.y, state.pos.x - own.pos.x);
                    region = { Contact: contact, State: state, Bearing: bearing, Ranged: null,
                        Line_rad: region?.Line_rad ?? Infinity, LineSensor: region?.LineSensor ?? null };
                    regions.set(source, region);
                }
                if (ranged)
                {
                    if (region.Ranged === null || PatchResolver.Area(hold.Cell) < PatchResolver.Area(region.Ranged)) region.Ranged = hold.Cell;
                    continue;
                }
                const sensor = channel.Sensor;
                const error = PatchResolver.LineError(sensor, hold);
                if (error < region.Line_rad)
                {
                    region.Line_rad = error;
                    region.LineSensor = sensor;
                }
            }
        }
        return regions;
    }

    /** Recheck existing pairs, then sweep bearings within reach of the widest region for new overlaps. */
    private Pairs(own: Kinematics): void
    {
        const regions = this._regions;
        // Only membership earns the wider split bound. An unused overlap cannot form a
        // group in a gap, or inherit the previous lead's tolerance after a change of owner.
        for (const [a, others] of this._merged)
        {
            const ra = regions.get(a);
            for (const b of others)
            {
                if (b <= a) continue;
                const rb = regions.get(b);
                const together = this._leadOf.get(a) === b || this._leadOf.get(b) === a;
                if (!ra || !rb)
                {
                    if (!together) this.Unpair(a, b);
                    continue;
                }
                const bound = together ? PatchResolver.SplitFactor : 1;
                const separation = PatchResolver.Separation(ra, rb, own);
                const apart = together ? separation > bound : separation >= bound;
                if (apart || !PatchResolver.Compatible(ra, rb, bound)) this.Unpair(a, b);
            }
        }
        const sorted = [...regions.values()].sort((a, b) => a.Bearing - b.Bearing || a.Contact.Source - b.Contact.Source);
        let widest = 0;
        for (const region of sorted) widest = Math.max(widest, region.Ranged?.Bearing_rad ?? 0, 2 * PatchResolver.Cone(region));
        const window = Math.min(Math.PI, widest);
        const n = sorted.length;
        for (let i = 0; i < n; i++)
        {
            const a = sorted[i];
            for (let j = i + 1; j < i + n; j++)
            {
                const b = sorted[j % n];
                if (b.Bearing - a.Bearing + (j >= n ? 2 * Math.PI : 0) > window) break;
                if (!this.Merged(a.Contact.Source, b.Contact.Source) && PatchResolver.Separation(a, b, own) < 1
                    && PatchResolver.Compatible(a, b, 1)) this.Pair(a.Contact.Source, b.Contact.Source);
            }
        }
    }

    /** Matching range cells share one observation. A distinct resolution can supply an independent point. */
    private static Compatible(a: Region, b: Region, bound: number): boolean
    {
        const x = a.Ranged;
        const y = b.Ranged;
        const shared = x !== null && y !== null && x.Range_km === y.Range_km
            && x.Bearing_rad === y.Bearing_rad && x.Radial_kms === y.Radial_kms;
        return a.Contact.PositionsAgree(b.Contact, bound, shared);
    }

    /** Two regions' separation in units of their overlap bound: under 1 they overlap. */
    private static Separation(a: Region, b: Region, own: Kinematics): number
    {
        if (a.Ranged === EXACT && b.Ranged === EXACT) return Infinity;
        if (a.Ranged !== null && b.Ranged !== null)
            return Resolution.Separation(PatchResolver.Coarser(a.Ranged, b.Ranged), own, a.State, b.State);
        return Math.abs(wrapAngle(a.Bearing - b.Bearing)) / (PatchResolver.Cone(a) + PatchResolver.Cone(b));
    }

    /** A region's half-width in bearing: half its ranged beam, or its narrowest line. */
    private static Cone(region: Region): number
    {
        return Math.min(region.Line_rad, region.Ranged === null ? Infinity : region.Ranged.Bearing_rad / 2);
    }

    /** A line's error as the picture holds it: a receiver's measured error, an imager's never under half its cell. */
    private static LineError(sensor: eTrackSource, hold: Held): number
    {
        return sensor === eTrackSource.Esm ? hold.Err_rad : Math.max(hold.Err_rad, hold.Cell.Bearing_rad / 2);
    }

    private static Area(cell: SensorCell): number
    {
        return cell.Range_km * cell.Bearing_rad;
    }

    /** The cell both sources fall in: the wider on each axis. */
    private static Coarser(a: SensorCell, b: SensorCell): SensorCell
    {
        if (a === b) return a;
        return { Revisit_s: Math.max(a.Revisit_s, b.Revisit_s), Range_km: Math.max(a.Range_km, b.Range_km),
            Bearing_rad: Math.max(a.Bearing_rad, b.Bearing_rad), Radial_kms: Math.max(a.Radial_kms, b.Radial_kms) };
    }

    /** The tracks the merged pairs make, each a lead and the sources merged with it. */
    private Groups(): number[][]
    {
        this.Regroup();
        if (this._leadOf.size === 0) return [];
        const groups = new Map<number, number[]>();
        for (const [member, lead] of this._leadOf)
        {
            let members = groups.get(lead);
            if (members === undefined) groups.set(lead, members = [lead]);
            members.push(member);
        }
        const result = [...groups.values()];
        for (const members of result) members.sort((a, b) => a - b);
        return result;
    }

    /**
     * Members that no longer merge with their lead leave, and so does a placed member led by a line:
     * a line belongs to a placed track, never the other way round. Merged pairs then join free
     * sources and groups to leads.
     */
    private Regroup(): void
    {
        for (const [member, lead] of this._leadOf)
            if (!this.Merged(member, lead) || !this.MayLead(lead, member)) this._leadOf.delete(member);
        for (const [a, others] of this._merged)
        {
            for (const b of others)
            {
                if (b < a) continue;
                const leadA = this.LeadOf(a);
                const leadB = this.LeadOf(b);
                if (leadA === leadB) continue;
                if (a === leadA && b === leadB) this.Unite(leadA, leadB);
                // A free source joins the other's group when it merges with that group's lead.
                else if (b === leadB && this.Size(leadB) === 1 && this.Merged(b, leadA) && this.MayLead(leadA, b)) this._leadOf.set(b, leadA);
                else if (a === leadA && this.Size(leadA) === 1 && this.Merged(a, leadB) && this.MayLead(leadB, a)) this._leadOf.set(a, leadB);
            }
        }
    }

    /** Members of the other group follow only if they overlap the surviving lead. */
    private Unite(a: number, b: number): void
    {
        const [keep, other] = this.Leads(a, b) ? [a, b] : [b, a];
        for (const [member, lead] of this._leadOf)
        {
            if (lead !== other) continue;
            if (this.Merged(member, keep) && this.MayLead(keep, member)) this._leadOf.set(member, keep);
            else this._leadOf.delete(member);
        }
        this._leadOf.set(other, keep);
    }

    /** A coarse group must not bridge two points a finer channel resolves. */
    private MayLead(lead: number, member: number): boolean
    {
        return this.RangeArea(lead) <= this.RangeArea(member);
    }

    private RangeArea(source: number): number
    {
        const cell = this._regions.get(source)?.Ranged;
        return cell ? PatchResolver.Area(cell) : Infinity;
    }

    private LeadOf(source: number): number
    {
        return this._leadOf.get(source) ?? source;
    }

    private Size(lead: number): number
    {
        let size = 1;
        for (const of of this._leadOf.values()) if (of === lead) size++;
        return size;
    }

    private Merged(a: number, b: number): boolean
    {
        return this._merged.get(a)?.has(b) ?? false;
    }

    private Pair(a: number, b: number): void
    {
        for (const [one, other] of [[a, b], [b, a]])
        {
            let others = this._merged.get(one);
            if (others === undefined) this._merged.set(one, others = new Set());
            others.add(other);
        }
    }

    private Unpair(a: number, b: number): void
    {
        for (const [one, other] of [[a, b], [b, a]])
        {
            const others = this._merged.get(one);
            others?.delete(other);
            if (others?.size === 0) this._merged.delete(one);
        }
    }

    /** Finer ranged cells lead. Break ties by group size, direction precision, then brightness. */
    private Leads(a: number, b: number): boolean
    {
        const grainA = this.RangeArea(a);
        const grainB = this.RangeArea(b);
        if (grainA !== grainB) return grainA < grainB;
        const sizeA = this.Size(a);
        const sizeB = this.Size(b);
        if (sizeA !== sizeB) return sizeA > sizeB;
        if (grainA === Infinity)
        {
            const ra = this._regions.get(a);
            const rb = this._regions.get(b);
            if (ra && rb && ra.Line_rad !== rb.Line_rad) return ra.Line_rad < rb.Line_rad;
        }
        const delta = (this._power.get(a) ?? -Infinity) - (this._power.get(b) ?? -Infinity);
        return delta > 0 || delta === 0 && a < b;
    }

    /** The split backlash, read live so tests and tools can tune it. */
    private static get SplitFactor(): number
    {
        return SENSOR_TUNING.tracker.splitFactor;
    }
}
