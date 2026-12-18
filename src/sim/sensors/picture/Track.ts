import type { Vec2 } from '../../vec';
import { Transponder } from '../../comms/Transponder';
import { eTrackMode, eTrackSource, eTrackStatus } from '../enums';
import { ContactIdentity } from '../identity/ContactIdentity';
import type { Look } from '../Look';
import { SENSOR_TUNING } from '../tuning';
import { foldEcho, foldInfrared, foldIntercept, forgetEmitters } from '../trackAttributes';
import type { ClassifierContext } from '../classifier';
import type { ContactWriter } from './ContactRecord';
import type { ICmsTrack, IffResponse } from './ICmsPicture';
import { PublishedError } from './PublishedError';
import { ContactQueries } from './ContactQueries';
import type { Contact, TrackGeometry } from './Contact';

/** Only a published estimate needs smoothing. Waiting and hidden histories still own their evidence. */
interface DisplayErrors
{
    readonly Ranged: boolean;
    readonly Total: PublishedError;
    readonly Along: PublishedError;
    readonly Cross: PublishedError;
}

/**
 * One observer's history of a single contact or an unresolved group. Measurements belong here
 * even before admission. A shared track can borrow a number while keeping its own reference.
 */
export class Track implements ICmsTrack
{
    private _errors?: DisplayErrors;
    private _pointSource: Contact | null = null;
    private _lastReport = -Infinity;
    private readonly _record: ContactWriter & { number: number; reference: number };
    private readonly _identity: ContactIdentity;

    /** An anonymous group can collect a pass while it waits for a public reference. */
    public constructor(reference: number | null, source: number, time: number)
    {
        this._record = {
            number: 0, reference: reference ?? 0, createdAt: time, key: source, nContacts: 1, status: eTrackStatus.Tentative, sources: [], sourceSeen: {},
            pos: null, vel: { x: 0, y: 0 }, radial: 0, errAlong: 0, errCross: 0, bearing: 0, origin: { x: 0, y: 0 },
            lastRange: -Infinity, lastBearing: -Infinity, lastUpdate: time, updates: 0,
            publishedAt: time, mode: eTrackMode.Tentative, motionKnown: false,
            velocityVariance: Infinity, gateError: Infinity, uncertainty: Infinity,
        };
        this._identity = new ContactIdentity(this._record);
    }

    public get Record(): ContactWriter
    {
        return this._record;
    }

    public get Identity(): ContactIdentity
    {
        return this._identity;
    }

    /** Fold at observation time, even if this history is still waiting for a number. */
    public Fold(look: Look, position: Vec2 | null): void
    {
        const r = this._record;
        const plot = look.Plot;
        const time = look.Time;
        if (plot !== null)
        {
            if ('amplitude' in plot)
            {
                // Compare the first measured fix after a gap before smoothing can pull it
                // toward the old course. The decision concerns only the remembered reply.
                const staleRange = time - r.lastRange > SENSOR_TUNING.tracker.sourceRecent_s[eTrackSource.Radar];
                if (r.lastIff && (staleRange || r.status === eTrackStatus.Coasting || r.mode === eTrackMode.Passive))
                {
                    const predicted = ContactQueries.Position(r, time);
                    const error = ContactQueries.ErrorAt(r, time, r.gateError);
                    if (predicted && !ContactQueries.PositionsAgree(predicted, plot.pos, error, Math.hypot(plot.errAlong, plot.errCross)))
                        this._identity.BreakAssociation();
                }
                foldEcho(r, plot, time);
            }
            else if (look.Sensor === eTrackSource.Esm) foldIntercept(r, plot, time, look.MemberSnr ?? plot.snr ?? look.Snr);
            else if (look.Sensor === eTrackSource.Infrared) foldInfrared(r, plot, time, position);
            this._identity.Observe(look);
        }
        if (look.Sensor === eTrackSource.Radar && look.Radial !== null)
            (r.radialObservations ??= {})[eTrackSource.Radar] = { value: look.Radial, time };
        r.sourceSeen[look.Sensor] = time;
    }

    public Assign(number: number, reference = this._record.reference): void
    {
        if (this._record.number !== 0 || !Number.isSafeInteger(number) || number < 1)
            throw new RangeError('A contact requires one permanent positive display number');
        if (!Number.isSafeInteger(reference) || reference < 1 || this._record.reference !== 0 && reference !== this._record.reference)
            throw new RangeError('A contact requires one permanent positive reference');
        this._record.reference = reference;
        this._record.number = number;
    }

    public get Number(): number
    {
        return this._record.number;
    }

    public get Status(): eTrackStatus
    {
        return this._record.status;
    }

    public get LastReport(): number
    {
        return this._lastReport;
    }

    public get PointSource(): Contact | null
    {
        return this._pointSource;
    }

    /** A challenge is timed against a measured position. A bearing or a blended range
     * cannot identify the answering point. A source can veto a coincidence, never select a row. */
    public AcceptReply(response: IffResponse | null | undefined, time: number): void
    {
        const r = this._record;
        if (!response || response.Source !== this._pointSource?.Source)
        {
            r.iff = response === null ? null : undefined;
            return;
        }
        r.iff = r.lastIff = response.Reply;
        r.replyAt = time;
    }

    public Identify(context: ClassifierContext): void
    {
        this._identity.Update(context);
    }

    /** Only a change of row with the same sole point may carry the previous display's lag. */
    public Sync(host: Contact, geometry?: TrackGeometry, previous?: Track, lastPublication = this._record.publishedAt): void
    {
        const r = this._record;
        const wasLost = r.status === eTrackStatus.Lost;
        const wasHidden = r.publishedAt !== lastPublication;
        const lead = geometry?.Lead ?? host;
        const shown = host.Describe(r, geometry);
        this._lastReport = lead.LastReport;
        const ranged = shown.Placed !== null;
        const point = ranged && (!geometry || geometry.Members.length === 1) ? lead : null;
        // A remembered answer is about a continuous point. Reusing a number after LOST
        // or coming out of a blended position does not authenticate the new echo.
        const changedPoint = geometry && point !== this._pointSource || wasHidden && previous?._pointSource !== point;
        if (changedPoint || wasLost && r.status !== eTrackStatus.Lost)
            this._identity.BreakAssociation();
        this._pointSource = point;
        const claim = point?.Claim;
        if (claim?.Identity && claim.Time > (r.replyAt ?? -Infinity) && Transponder.IsCurrent(claim.Time, shown.Time))
            this._identity.HearClaim(claim.Identity, claim.Time);
        if (this._errors?.Ranged !== ranged)
        {
            this._errors = { Ranged: ranged, Total: new PublishedError(), Along: new PublishedError(), Cross: new PublishedError() };
        }
        const errors = this._errors;
        if (this._pointSource && previous?._pointSource === this._pointSource && previous._errors)
        {
            errors.Total.CopyFrom(previous._errors.Total);
            errors.Along.CopyFrom(previous._errors.Along);
            errors.Cross.CopyFrom(previous._errors.Cross);
        }
        const time = shown.Time;
        if (shown.Placed !== null)
        {
            const placed = shown.Placed;
            // An independent reply or emission does not share the first fix's offset.
            r.gateError = Math.sqrt(placed.Along + placed.Cross);
            r.uncertainty = errors.Total.Publish(r.gateError, time, PublishedError.FloorKm);
            r.errAlong = errors.Along.Publish(Math.sqrt(placed.Along), time, PublishedError.FloorKm);
            r.errCross = errors.Cross.Publish(Math.sqrt(placed.Cross), time, PublishedError.FloorKm);
            r.errAxis = Math.atan2(placed.Axis.y, placed.Axis.x);
        }
        else
        {
            r.uncertainty = 0;
            r.errAlong = 0;
            r.errAxis = undefined;
            r.gateError = shown.BearingSigma;
            r.errCross = errors.Cross.Publish(Math.min(Math.PI, shown.BearingSigma), time, PublishedError.FloorRad);
            r.bearingHalfWidth = Math.min(Math.PI, Math.max(shown.BearingCell / 2, 2 * r.errCross));
        }
        forgetEmitters(r, time);
    }
}
