import { CmsTuning } from '../units/CmsTuning';
import { add, scale, wrapAngle, type Vec2 } from '../../vec';
import { eTrackMode, eTrackSource, eTrackStatus } from '../enums';
import { SensorTuning } from '../SensorTuning';
import type { BridgeContact, ContactRecord } from './ContactRecord';

export interface IBearingCandidate
{
    track: ContactRecord;
    bearing: number;
    sigma: number;
}

/** Queries over one publication. Copies have exactly the same semantics as the original. */
export class ContactQueries
{
    private constructor() {}

    /** A temporary group can publish a member. Its borrowed display number never owns that member. */
    public static DisplayedReference(reference: number, owners?: ReadonlyMap<number, number>): number
    {
        return owners?.get(reference) ?? reference;
    }

    /** Age in game seconds beyond which a history and its last fleet report both expire. */
    public static get MemoryDuration(): number
    {
        return CmsTuning.Lost_s + CmsTuning.Retention_s;
    }

    /** Only the prediction continues inside the filter. A datum is a fixed area for all consumers. */
    public static Velocity(record: BridgeContact): Vec2
    {
        return record.mode === eTrackMode.Datum ? { x: 0, y: 0 } : record.vel;
    }

    public static Position(record: BridgeContact, time: number): Vec2 | null
    {
        if (record.mode === eTrackMode.Datum) return record.datum?.pos ?? record.pos;
        if (record.pos === null || record.status === eTrackStatus.Lost || record.publishedAt === time) return record.pos;
        return add(record.pos, scale(record.vel, time - record.publishedAt));
    }

    /** The publication already includes error at its own tick. Grow only the unsampled gap. */
    public static ErrorAt(record: BridgeContact, time: number, error: number): number
    {
        if (record.mode === eTrackMode.Datum && record.datum) return record.datum.radius;
        const gap = time - record.publishedAt;
        if (record.pos === null || gap <= 0 || record.status === eTrackStatus.Lost) return error;
        // A first beam fix can constrain only the radial rate. Propagate the finite part of
        // the covariance between publications, as the contact does during initialization.
        const variance = Number.isFinite(record.velocityVariance) ? 2 * record.velocityVariance : record.radialVariance;
        return variance !== undefined && Number.isFinite(variance) ? Math.hypot(error, gap * Math.sqrt(variance)) : error;
    }

    public static RecentSources(record: BridgeContact, time: number): eTrackSource[]
    {
        return record.sources.filter((sensor) => ContactQueries.HasRecentSource(record, sensor, time));
    }

    public static HasRecentSource(record: BridgeContact, sensor: eTrackSource, time: number): boolean
    {
        const hit = record.sourceSeen[sensor];
        return hit !== undefined && time - hit <= CmsTuning.SourceRecent_s[sensor];
    }

    public static PredictedBearing(record: ContactRecord, origin: Vec2, time: number): { bearing: number; sigma: number }
    {
        const p = ContactQueries.Position(record, time);
        if (p === null) return { bearing: record.bearing, sigma: record.gateError };
        const dx = p.x - origin.x;
        const dy = p.y - origin.y;
        const range = Math.max(1, Math.hypot(dx, dy));
        return { bearing: Math.atan2(dy, dx), sigma: Math.min(Math.PI, ContactQueries.ErrorAt(record, time, record.gateError) / Math.SQRT2 / range) };
    }

    /** The existing one square kilometre floor belongs to association only. */
    public static AxisVariance(error: number): number
    {
        const minimumVarianceKm2 = 1;
        return Math.max(minimumVarianceKm2, error ** 2 / 2);
    }

    /** The same combined uncertainty applies to two positions and to a new plot after a coast. */
    public static PositionsAgree(a: Vec2, b: Vec2, errorA: number, errorB: number, bound = 1): boolean
    {
        const variance = ContactQueries.AxisVariance(errorA) + ContactQueries.AxisVariance(errorB);
        const distance2 = (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
        return distance2 <= CmsTuning.Gate * variance * bound ** 2;
    }

    public static InGate(record: BridgeContact, origin: Vec2, at: Vec2, time: number): boolean
    {
        return ContactQueries.Gate(record, origin, time)(at, 0);
    }

    /** One test for a row against a fixed snapshot. Reuse directions only for that origin and index order. */
    public static Gate(record: BridgeContact, origin: Vec2, time: number, bearings?: number[]): (at: Vec2, index: number) => boolean
    {
        const p = ContactQueries.Position(record, time);
        if (p === null)
        {
            const angles = bearings ?? [];
            return (at, index) => ContactQueries.Matches(record.bearing, record.gateError,
                angles[index] ??= Math.atan2(at.y - origin.y, at.x - origin.x), 0);
        }
        const variance = ContactQueries.AxisVariance(ContactQueries.ErrorAt(record, time, record.gateError));
        return at => ((at.x - p.x) ** 2 + (at.y - p.y) ** 2) / variance <= CmsTuning.Gate;
    }

    public static Candidates(records: readonly ContactRecord[], origin: Vec2, time: number,
        accept: (record: ContactRecord) => boolean): IBearingCandidate[]
    {
        const candidates: IBearingCandidate[] = [];
        for (const track of records)
        {
            if (track.status === eTrackStatus.Lost || track.status === eTrackStatus.Tentative || !accept(track)) continue;
            candidates.push({ track, ...ContactQueries.PredictedBearing(track, origin, time) });
        }
        return candidates;
    }

    public static OnBearing(candidates: readonly IBearingCandidate[], bearing: number, err: number): ContactRecord[]
    {
        const result: ContactRecord[] = [];
        for (const candidate of candidates)
        {
            if (ContactQueries.Matches(bearing, err, candidate.bearing, candidate.sigma)) result.push(candidate.track);
        }
        return result;
    }

    public static Matches(a: number, errorA: number, b: number, errorB: number): boolean
    {
        return wrapAngle(a - b) ** 2 / Math.max(1e-12, errorA ** 2 + errorB ** 2) <= SensorTuning.esm.bearingGate;
    }
}
