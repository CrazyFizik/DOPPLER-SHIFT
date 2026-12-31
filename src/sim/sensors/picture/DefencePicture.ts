import type { eSide } from '../../ship/enums';
import { wrapAngle, type Vec2 } from '../../vec';
import { eStandardIdentity, eCategory, eClosureSource, eDefenceReason, eTrackMode, eTrackStatus } from '../enums';
import { ContactAffiliation } from './ContactAffiliation';
import { ContactQueries } from './ContactQueries';
import { CmsTuning } from '../units/CmsTuning';
import type { BridgeContact } from './ContactRecord';
import type { ICmsPicture } from './ICmsPicture';

interface IDistanceReading
{
    readonly at: number;
    readonly distance: number;
    readonly sigma: number;
}

/** A local range visit. Reports and extrapolation cannot write this stamp. */
export interface IRangeSample extends IDistanceReading
{
    readonly reference: number;
    readonly until: number;
    readonly doppler: boolean;
    readonly earlier?: IDistanceReading;
    /** A local point for a new acquisition that still has no published position. */
    readonly fix?: { readonly pos: Readonly<Vec2>; readonly vel: Readonly<Vec2>; readonly error: number;
        readonly origin: Readonly<Vec2>; readonly radial?: number };
}

/** An observer's decision at the current tick, before testing a mount's reach and availability. */
export interface IDefenceContact
{
    readonly reference: number;
    readonly number: number | null;
    /** Continued range service can outlast a particular firing observation. */
    readonly rangeHeld: boolean;
    readonly measuredAt: number | null;
    readonly validUntil: number | null;
    readonly centre: Readonly<Vec2> | null;
    readonly range: number | null;
    readonly bearing: number;
    readonly uncertainty: number;
    readonly radial: number | null;
    readonly category?: eCategory;
    readonly identity: eStandardIdentity;
    readonly closure: eClosureSource | null;
    readonly reason: eDefenceReason;
}

/** One immutable reading per resolved return. UI, captain and mounts all use this same estimate. */
export class DefencePicture
{
    public static readonly Empty: readonly IDefenceContact[] = Object.freeze([]);

    private constructor() {}

    public static Capture(picture: ICmsPicture, side: eSide, now: number, cutoff: number): readonly IDefenceContact[]
    {
        const plots: IDefenceContact[] = [];
        for (const track of picture.Tracks)
        {
            const record = track.Record;
            // Keep aged and bearing-only weapon rows to explain a hold, without duplicating the contact list.
            if (record.category !== eCategory.Ordnance && !track.Range) continue;
            plots.push(DefencePicture.Read(record, track.Range, side, now, cutoff));
        }
        for (const track of picture.Preliminary)
        {
            const sample = track.Range;
            if (!sample || sample.at <= cutoff || !DefencePicture.Current(sample.at, sample.until, now)) continue;
            plots.push(DefencePicture.Read(track.Record, sample, side, now, cutoff));
        }
        return plots.length ? Object.freeze(plots) : DefencePicture.Empty;
    }

    /** The nearest round that comes at us inside the alert range. The bridge and the captain take the same alarm from it. */
    public static Inbound(plots: readonly IDefenceContact[]): IDefenceContact | null
    {
        let nearest: IDefenceContact | null = null;
        for (const plot of plots)
        {
            if (plot.reason !== eDefenceReason.Inbound || plot.range === null || plot.range > CmsTuning.InboundAlert_km) continue;
            if (!nearest || plot.range < nearest.range!) nearest = plot;
        }
        return nearest;
    }

    public static Current(at: number | null, until: number | null, now: number): boolean
    {
        return at !== null && until !== null && (at === now || (at < now && now < until));
    }

    /** Match a bearing to a single observed round. A distant flash on the same line can mislead this observer. */
    public static Locate(plots: readonly IDefenceContact[], own: Vec2, bearing: number, error: number, time: number): Readonly<Vec2> | null
    {
        let match: Readonly<Vec2> | null = null;
        for (const plot of plots)
        {
            if (plot.category !== eCategory.Ordnance || !plot.centre || plot.range === null || plot.reason === eDefenceReason.Stale
                || !DefencePicture.Current(plot.measuredAt, plot.validUntil, time)) continue;
            const dx = plot.centre.x - own.x;
            const dy = plot.centre.y - own.y;
            const distance = Math.hypot(dx, dy);
            if (!(distance > plot.uncertainty) || !Number.isFinite(distance)) continue;
            const miss = Math.abs(wrapAngle(Math.atan2(dy, dx) - bearing));
            if (miss > 3 * Math.hypot(error, plot.uncertainty / distance)) continue;
            if (match) return null;
            match = plot.centre;
        }
        return match;
    }

    public static Read(row: BridgeContact, sample: IRangeSample | null, side: eSide, now: number, cutoff: number): IDefenceContact
    {
        const fix = sample && sample.at > cutoff && DefencePicture.Current(sample.at, sample.until, now) ? sample.fix : undefined;
        // A tentative return or a revived local plot uses its direct single-look fix without touching track state.
        const preliminary = Boolean(fix && sample && (row.status === eTrackStatus.Tentative || row.lostAt !== undefined && sample.at > row.lostAt));
        // During the opening ACQ cell contraction, point defence aims from its sharper fresh skin echo while keeping the track number.
        const trackError = ContactQueries.ErrorAt(row, now, row.uncertainty);
        const useFix = preliminary || Boolean(fix && sample && fix.error < trackError);
        const centre = useFix && fix && sample
            ? { x: fix.pos.x + fix.vel.x * (now - sample.at), y: fix.pos.y + fix.vel.y * (now - sample.at) }
            : ContactQueries.Position(row, now);
        const origin = useFix && fix ? fix.origin : row.origin;
        const range = centre ? Math.hypot(centre.x - origin.x, centre.y - origin.y) : null;
        const bearing = useFix && centre ? Math.atan2(centre.y - origin.y, centre.x - origin.x) : row.bearing;
        const speed = row.radialReading;
        const radial = fix ? fix.radial ?? null : speed && !speed.estimated && sample?.doppler ? speed.value : null;
        const earlier = sample?.earlier;
        const trend = earlier && sample && earlier.at > cutoff && earlier.at < sample.at
            && earlier.distance - sample.distance > Math.hypot(earlier.sigma, sample.sigma);
        const closure = radial !== null ? (radial < 0 ? eClosureSource.Doppler : null) : trend ? eClosureSource.Range : null;
        const identity = new ContactAffiliation(row, side).Operator;
        let reason: eDefenceReason;
        if (identity === eStandardIdentity.Friend) reason = eDefenceReason.Friendly;
        else if (!sample || !centre || !Number.isFinite(range)) reason = eDefenceReason.NoRange;
        else if (sample.at <= cutoff || !DefencePicture.Current(sample.at, sample.until, now) || row.status === eTrackStatus.Coasting
            || row.status === eTrackStatus.Lost && !preliminary || row.mode === eTrackMode.Datum) reason = eDefenceReason.Stale;
        else if (!row.category) reason = eDefenceReason.Unclassified;
        else if (row.category !== eCategory.Ordnance) reason = eDefenceReason.Other;
        else if (!closure) reason = eDefenceReason.NoClosure;
        else reason = eDefenceReason.Inbound;
        return Object.freeze({
            reference: row.reference || sample?.reference || 0, number: preliminary ? null : row.number || null,
            rangeHeld: !!row.rangeHeld, measuredAt: sample?.at ?? null, validUntil: sample?.until ?? null,
            centre: centre ? Object.freeze({ ...centre }) : null, range, bearing,
            uncertainty: useFix && fix ? fix.error : trackError, radial, identity, category: row.category, closure, reason,
        });
    }
}
