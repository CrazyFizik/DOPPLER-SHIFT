import { Transponder } from '../../comms/Transponder';
import type { Vec2 } from '../../vec';
import { type IClassifierContext, ContactIdentity } from '../identity/ContactIdentity';
import { eCategory, eTrackMode, eTrackSource, eTrackStatus } from '../enums';
import type { Registration } from '../identity/ContactDisclosure';
import type { IObservation } from '../Observation';
import type { ContactCalls } from '../picture/ContactCalls';
import type { ContactWriter } from '../picture/ContactRecord';
import type { IRangeSample } from '../picture/DefencePicture';
import type { ICmsTrack, IIffResponse } from '../picture/ICmsPicture';
import type { ICooperativeReport, IKinematics } from '../picture/IContactPicture';
import { IdentityFeatures } from '../identity/IdentityFeatures';
import { SensorTuning } from '../SensorTuning';
import type { Contact } from './Contact';
import { CmsTuning } from '../units/CmsTuning';

/** The latest range visit of this pass, before it becomes a sample for the mounts. */
interface IReceiverVisit
{
    readonly At: number;
    readonly Until: number;
    readonly Doppler: boolean;
    readonly Along: number;
    readonly RawFix?: IRangeSample['fix'];
}

/** What the bridge, the captain and the mounts read of one contact, and what the receivers have learned of the source. */
export class ContactPublisher implements ICmsTrack
{
    private readonly _record: ContactWriter & { number: number; readonly reference: number };
    private readonly _identity: ContactIdentity;
    private _range: IRangeSample | null = null;
    private _visit: IReceiverVisit | null = null;
    private _datum?: Vec2;
    // Consuming a transmission and using its position have separate lifetimes.
    private _lastReport = -Infinity;
    /** Where the last direction was heard from. It is drawn there after the contact is lost. */
    private _line: { readonly Origin: Vec2; readonly Bearing: number } | null = null;
    /** Its echo is that of this source alone, at a known distance. */
    private _alone = false;

    public constructor(reference: number, source: number, time: number)
    {
        this._record = {
            number: 0, reference, createdAt: time, key: source, nContacts: 1, status: eTrackStatus.Tentative, sources: [], sourceSeen: {},
            pos: null, vel: { x: 0, y: 0 }, radial: 0, errAlong: 0, errCross: 0, bearing: 0, origin: { x: 0, y: 0 },
            lastRange: -Infinity, lastBearing: -Infinity, lastUpdate: time, updates: 0,
            publishedAt: time, mode: eTrackMode.Tentative, motionKnown: false,
            velocityVariance: Infinity, gateError: Infinity, uncertainty: Infinity,
        };
        this._identity = new ContactIdentity(this._record);
    }

    public get Number(): number { return this._record.number; }
    public get Record(): ContactWriter { return this._record; }
    public get Range(): IRangeSample | null { return this._range; }
    public get Status(): eTrackStatus { return this._record.status; }
    public get LastReport(): number { return this._lastReport; }
    public get NavigationAt(): number { return this._record.navigationAt ?? -Infinity; }
    public get Identity(): ContactIdentity { return this._identity; }

    public Assign(number: number): void
    {
        if (this._record.number !== 0 || !Number.isSafeInteger(number) || number < 1)
            throw new RangeError('A contact requires one permanent positive display number');
        this._record.number = number;
    }

    /** What one detection tells of the source beside its place. */
    public Learn(look: IObservation, position: Vec2 | null): void
    {
        const r = this._record;
        const { Plot: plot, Time: time } = look;
        if (plot === null) return;
        if (!r.sources.includes(look.Sensor)) r.sources = [...r.sources, look.Sensor];
        if (!look.Absorbed || look.Power !== null)
        {
            if ('amplitude' in plot) IdentityFeatures.FoldEcho(r, plot, time);
            else if (look.Sensor === eTrackSource.Esm)
            {
                // A continuous signal remains usable between complete identification samples.
                if (IdentityFeatures.Heard(r, plot)) IdentityFeatures.FoldIntercept(r, plot, time, plot.snr ?? look.Snr, look.Centre?.Radial);
                else if (plot.emitter !== 'plume' && r.emitterSeen?.[plot.emitter] !== undefined) r.emitterSeen[plot.emitter] = time;
            }
            else if (look.Sensor === eTrackSource.Infrared) IdentityFeatures.FoldInfrared(r, plot, time, position);
            this._identity.Observe(look);
        }
        r.sourceSeen[look.Sensor] = time;
    }

    /** A signal too faint to hold the source by. Enough of them make one whole intercept. */
    public Glimpse(look: IObservation): void
    {
        const plot = look.Plot;
        if (!plot || 'range' in plot || !IdentityFeatures.Heard(this._record, plot)) return;
        IdentityFeatures.FoldIntercept(this._record, plot, look.Time, look.Snr, look.Centre?.Radial);
        this._identity.Observe({ ...look, Detected: true, Chance: 1 });
    }

    /** Qualify one raw pre-admission range echo strictly for point defence without touching the contact filter. */
    public AcceptPreliminary(look: IObservation, own: IKinematics): void
    {
        const { Plot: plot, Time: time } = look;
        if (!plot || !('range' in plot) || look.Absorbed && look.Power === null) return;
        const doppler = look.Sensor === eTrackSource.Radar && look.Radial !== null && plot.errRadial !== undefined;
        const last = this._range;
        const recent = CmsTuning.SourceRecent_s;
        const earlier = last !== null && last.at < time && time - last.at <= recent[eTrackSource.Radar]
            ? Object.freeze({ at: last.at, distance: last.distance, sigma: last.sigma }) : undefined;
        const age = Math.min(recent[look.Sensor], Math.max(0, look.Cell.Revisit_s));
        const pos = look.Centre?.Motion ? look.Centre.Motion.pos : plot.pos;
        const vel = look.Centre?.Motion ? look.Centre.Motion.vel : { x: 0, y: 0 };
        const radial = doppler ? (look.Centre?.Radial ?? look.Radial!) : undefined;
        const error = Math.hypot(plot.errAlong, plot.errCross);
        this._range = Object.freeze({
            at: time, until: time + age, doppler, reference: this._record.reference, earlier,
            distance: Math.hypot(pos.x - own.pos.x, pos.y - own.pos.y), sigma: plot.errAlong,
            fix: Object.freeze({ pos: Object.freeze({ ...pos }), vel: Object.freeze({ ...vel }), error,
                origin: Object.freeze({ ...own.pos }), radial }),
        });
        if (this._record.status === eTrackStatus.Tentative) this._identity.Observe(look);
    }

    /** Qualify the shared mark for defence with the range visit used by this receiver. */
    public AcceptRange(look: IObservation, contact: Contact): void
    {
        const { Plot: plot, Time: time } = look;
        if (!plot || !('range' in plot) || look.Absorbed && look.Power === null) return;
        const doppler = look.Sensor === eTrackSource.Radar && look.Radial !== null && plot.errRadial !== undefined;
        const previous = this._visit;
        if (previous?.At === time)
        {
            if (previous.Doppler && !doppler) return;
            if (previous.Doppler === doppler && previous.Along <= plot.errAlong) return;
        }
        if (doppler) this.AcceptDoppler(look, contact, plot.errRadial!);
        const age = Math.min(CmsTuning.SourceRecent_s[look.Sensor], Math.max(0, look.Cell.Revisit_s));
        const rawError = Math.hypot(plot.errAlong, plot.errCross);
        const pos = look.Centre?.Motion ? look.Centre.Motion.pos : plot.pos;
        const vel = look.Centre?.Motion ? look.Centre.Motion.vel : { x: 0, y: 0 };
        const rawFix = rawError < contact.Estimate.Error
            ? Object.freeze({ pos: Object.freeze({ ...pos }), vel: Object.freeze({ ...vel }), error: rawError,
                origin: Object.freeze({ ...contact.Estimate.Own.pos }),
                radial: doppler ? (look.Centre?.Radial ?? look.Radial!) : undefined })
            : undefined;
        this._visit = { At: time, Until: time + age, Doppler: doppler, Along: plot.errAlong, RawFix: rawFix };
    }

    private AcceptDoppler(look: IObservation, contact: Contact, error: number): void
    {
        const mean = look.Centre?.Radial, variance = contact.Estimate.RadialVariance;
        (this._record.radialObservations ??= {})[eTrackSource.Radar] = { value: mean ?? look.Radial!, time: look.Time,
            sigma: mean !== undefined && Number.isFinite(variance) ? Math.sqrt(variance) : error };
    }

    /** The source's own word. An open message carries a claim of who it is. */
    public Hear(report: ICooperativeReport, time: number): void
    {
        this._lastReport = this._record.navigationAt = report.Time;
        const { replyAt } = this._record;
        if (report.Identity && report.Time > (replyAt ?? -Infinity) && Transponder.IsCurrent(report.Time, time))
            this._identity.HearClaim(report.Identity, report.Time);
    }

    /** Keep the identity file and its last observation time. No motion or live channel survives a restart. */
    public Suspend(time: number): void
    {
        const r = this._record;
        this._line = null;
        this._datum = undefined;
        this._alone = false;
        this._range = this._visit = null;
        this.Bury();
        r.mode = eTrackMode.Lost;
        r.status = eTrackStatus.Lost;
        r.lostAt = time;
        r.navigationAt = undefined;
        r.iff = r.claim = undefined;
        r.sources = [];
        r.sourceSeen = {};
        r.emitterSeen = r.radialObservations = r.velocityProjection = undefined;
        r.searchSignal = r.esmReceived = undefined;
        r.pos = null;
        r.vel = { x: 0, y: 0 };
        r.bearingAvailable = r.hasBearingHistory = false;
        r.bearingHalfWidth = r.unresolvedBearing = r.rangeError = undefined;
        r.bearing = r.radial = r.errAlong = r.errCross = r.updates = 0;
        r.quality = undefined;
        r.radialVariance = undefined;
        r.velocityVariance = r.uncertainty = r.gateError = Infinity;
        r.lastRange = r.lastBearing = -Infinity;
    }

    public ForgetReport(): void { this._record.navigationAt = undefined; }

    /** An answer is timed against the echo. A bare direction cannot establish the responder's range. */
    public AcceptReply(response: IIffResponse | null | undefined, time: number): void
    {
        const r = this._record;
        if (!response || response.Source !== r.key || !this._alone)
        {
            r.iff = response === null ? null : undefined;
            return;
        }
        r.iff = r.lastIff = response.Reply;
        r.replyAt = time;
    }

    public Preview(context: IClassifierContext): void
    {
        if (this._range?.at === context.time) this._identity.Preview(context);
    }

    public Identify(context: IClassifierContext, registration?: Registration): void
    {
        this._identity.Update(context, registration);
    }

    /** Write one record for every reader of this observer's estimate. */
    public Publish(contact: Contact, time: number): void
    {
        const r = this._record;
        const at = contact.Estimate;
        const own = at.Own;
        const mode = contact.Mode;
        r.status = contact.Status;
        r.supported = contact.Supported;
        r.mode = mode;
        r.lostAt = contact.LostAt ?? undefined;
        if (mode === eTrackMode.Lost)
        {
            this.Bury();
            // A fresh local return is available to defence before the contact reacquires its hold.
            if (this._range && this._range.at <= r.lostAt!) this._range = null;
            this.Sample(contact, time);
            return;
        }
        r.publishedAt = time;
        r.searchStage = contact.SearchStage;
        r.motionKnown = contact.TrackEstablished && mode !== eTrackMode.Tentative && mode !== eTrackMode.Acquiring;
        r.velocityVariance = contact.Ranged ? at.SpeedVariance : Infinity;
        r.radialVariance = contact.Ranged ? at.RadialVariance : undefined;
        r.origin = { x: own.pos.x, y: own.pos.y };
        r.lastRange = Math.max(contact.LastRange, this.NavigationAt);
        r.rangePeriod = contact.RangePeriod;
        r.rangeHeld = r.rangePeriod !== undefined;
        r.lastBearing = contact.LastBearing;
        r.lastUpdate = contact.LastUpdate;
        r.updates = contact.RangedUpdates;
        r.quality = contact.Quality;
        r.hasBearingHistory = false;
        this._alone = contact.Ranged;
        const mark = contact.Ranged ? at.Mark : null;
        if (mark) this.PublishPoint(contact, mark, time);
        else this.PublishBearing(contact, time);
        r.radialReading = this.RadialReading(contact, time);
        this.Sample(contact, time);
        IdentityFeatures.ForgetEmitters(r, time);
    }

    private PublishPoint(contact: Contact, mark: Vec2, time: number): void
    {
        const r = this._record;
        const at = contact.Estimate;
        r.vel = at.MarkVelocity;
        r.radial = at.Radial;
        r.bearing = Math.atan2(mark.y - r.origin.y, mark.x - r.origin.x);
        r.pos = mark;
        r.errAlong = at.ErrorAlong;
        r.errCross = at.ErrorAcross;
        r.errAxis = at.ErrorAxis;
        r.rangeError = r.errAlong;
        r.gateError = r.uncertainty = Math.hypot(r.errAlong, r.errCross);
        // A dead-reckoned source can lie on any side of us once we are as close to its mark as the source may be.
        r.bearingAvailable = r.mode !== eTrackMode.DeadReckoning
            || Math.hypot(r.pos.x - r.origin.x, r.pos.y - r.origin.y) > CmsTuning.ErrorSigmas * r.gateError;
        r.bearingHalfWidth = undefined;
        r.unresolvedBearing = undefined;
        this._line = null;
        if (r.lastRange === time || !this._datum || at.Contracting) this._datum = mark;
        // The mark slides on with its error. The source itself may have gone as far as its last speed carries it, and
        // that is no error: count it once in a radius that is read in deviations.
        const gone = Math.hypot(at.Velocity.x, at.Velocity.y) * (time - r.lastRange);
        r.datum = r.mode === eTrackMode.Datum
            ? { pos: { ...this._datum }, radius: r.uncertainty + gone / CmsTuning.ErrorSigmas } : undefined;
    }

    private PublishBearing(contact: Contact, time: number): void
    {
        const r = this._record;
        r.bearing = contact.Estimate.MarkBearing;
        this._datum = r.datum = undefined;
        r.vel = { x: 0, y: 0 };
        r.radial = 0;
        r.pos = null;
        r.bearingAvailable = true;
        r.errAlong = r.uncertainty = 0;
        r.errAxis = r.rangeError = undefined;
        r.errCross = r.gateError = contact.Estimate.ErrorBearing;
        r.bearingHalfWidth = Math.min(Math.PI, CmsTuning.ErrorSigmas * r.errCross);
        r.unresolvedBearing = undefined;
        if (contact.LastBearing === time) this._line = { Origin: r.origin, Bearing: r.bearing };
    }

    private RadialReading(contact: Contact, time: number): ContactWriter['radialReading']
    {
        const r = this._record;
        if (r.mode === eTrackMode.Datum) return;
        const recent = CmsTuning.SourceRecent_s;
        const radar = r.radialObservations?.[eTrackSource.Radar];
        if (radar && time - radar.time <= recent[eTrackSource.Radar])
            return { value: radar.value, time: radar.time, sigma: radar.sigma, estimated: false };
        const esm = r.radialObservations?.[eTrackSource.Esm];
        if (esm && time - esm.time <= recent[eTrackSource.Esm])
            return { value: esm.value, time: esm.time, estimated: false, sigma: SensorTuning.esm.radialSigma_kms };
        if (contact.TrackEstablished && r.bearingAvailable)
            return { value: r.radial, estimated: true, sigma: Math.sqrt(contact.Estimate.RadialVariance) };
    }

    public Clone(presences: WeakMap<object, ContactCalls>): ContactPublisher
    {
        const copy = new ContactPublisher(this._record.reference, this._record.key, this._record.createdAt);
        const { calls, ...record } = this._record;
        Object.assign(copy._record, structuredClone(record));
        if (calls) copy._record.calls = calls.Clone(presences);
        copy._identity.CopyFrom(this._identity);
        copy._range = this._range;
        copy._visit = this._visit;
        copy._datum = this._datum;
        copy._line = this._line;
        copy._lastReport = this._lastReport;
        copy._alone = this._alone;
        return copy;
    }

    /** A lost point stays where it was lost. A lost direction stays on the line where it was last heard. */
    private Bury(): void
    {
        const r = this._record;
        r.searchStage = undefined;
        r.radialReading = undefined;
        r.datum = undefined;
        r.rangePeriod = undefined;
        r.rangeHeld = r.motionKnown = false;
        r.quality = 0;
        if (r.pos !== null || this._line === null || r.hasBearingHistory) return;
        r.hasBearingHistory = true;
        r.bearing = this._line.Bearing;
        r.origin = { ...this._line.Origin };
    }

    /** The same estimated motion, qualified by a fresh range visit. */
    private Sample(contact: Contact, time: number): void
    {
        const visit = this._visit;
        this._visit = null;
        if (visit === null || visit.At !== time) return;
        const last = this._range;
        const recent = CmsTuning.SourceRecent_s;
        const earlier = last !== null && last.at < visit.At && visit.At - last.at <= recent[eTrackSource.Radar]
            ? Object.freeze({ at: last.at, distance: last.distance, sigma: last.sigma }) : undefined;
        const at = contact.Estimate;
        const fix = at.Mark;
        if (!fix) return;
        const own = at.Own.pos;
        const useRaw = visit.RawFix !== undefined && this._record.category === eCategory.Ordnance && visit.RawFix.error < at.Error;
        const defenceFix = useRaw
            ? visit.RawFix!
            : Object.freeze({ pos: Object.freeze(fix), vel: Object.freeze(at.MarkVelocity), error: at.Error,
                origin: Object.freeze({ ...own }), radial: visit.Doppler ? this._record.radialObservations?.[eTrackSource.Radar]?.value : undefined });
        const refPos = defenceFix.pos;
        this._range = Object.freeze({ at: visit.At, until: visit.Until, doppler: visit.Doppler, reference: this._record.reference, earlier,
            distance: Math.hypot(refPos.x - own.x, refPos.y - own.y), sigma: visit.Along, fix: defenceFix });
    }
}
