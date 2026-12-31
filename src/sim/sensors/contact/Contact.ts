import { eAssessment, eContactHold, eObservationChannel, eSearchStage, eTrackMode, eTrackSource, eTrackStatus } from '../enums';
import type { IObservation } from '../Observation';
import type { ContactCalls } from '../picture/ContactCalls';
import type { ICooperativeReport, IKinematics } from '../picture/IContactPicture';
import { SensorTuning } from '../SensorTuning';
import { DopplerArc } from './DopplerArc';
import { ContactPublisher } from './ContactPublisher';
import { MotionEstimate } from './MotionEstimate';
import { SensorHistory } from './SensorHistory';
import { MotionNoise } from './MotionNoise';
import { CmsTuning } from '../units/CmsTuning';

/**
 * One source as one observer knows it: which sets hold it, where it is estimated to be, and what
 * has been learned of it. It lives from the first detection until its place is known no better than
 * before any.
 */
export class Contact
{
    /** A reproducible order for coincident scalar updates, independent of packet delivery order in a pass. */
    private static readonly Order = [eObservationChannel.Infrared, eObservationChannel.Esm, eObservationChannel.Passive,
        eObservationChannel.Search, eObservationChannel.FireControl];

    public readonly Reference: number;
    public readonly Source: number;
    public readonly CreatedAt: number;
    /** The row the bridge reads, with what the receivers have learned of the source. */
    public readonly Publisher: ContactPublisher;
    public readonly Estimate: MotionEstimate;
    /** A line sharing ink with another. The histories are still separate. */
    public MaskedBy: Contact | null = null;

    /** Kept in the order in which they count. */
    private readonly _holds = new Map<eObservationChannel, SensorHistory>();
    private _time: number;
    private _observed = false;

    private _grip = eContactHold.None;
    /** Position variance when a set last held the contact, km². */
    private _heldVariance = 0;
    // Highest geometry confirmed since acquisition, independent of the current hold.
    private _confirmed = eContactHold.None;
    private _tracked = false;
    private _lostAt: number | null = null;
    private _reviving = false;
    private _lastRange = -Infinity;
    private _lastBearing = -Infinity;
    /** Time between its last two messages, s. */
    private _reportGap = 0;
    private _rangedUpdates = 0;
    private _arc?: DopplerArc;

    public constructor(reference: number, source: number, time: number, estimate: MotionEstimate, row = new ContactPublisher(reference, source, time))
    {
        this.Reference = reference;
        this.Source = source;
        this.CreatedAt = time;
        this._time = time;
        this.Estimate = estimate;
        this.Publisher = row;
        this._lostAt = row.Record.lostAt ?? null;
    }

    public get Visible(): Contact { return this.MaskedBy ?? this; }
    public get Time(): number { return this._time; }

    public CanEvict(reserved: ReadonlySet<number>): boolean
    {
        const number = this.Publisher.Number;
        return number > 0 && !reserved.has(number) && this.Status !== eTrackStatus.Confirmed;
    }

    public get Holds(): ReadonlyMap<eObservationChannel, SensorHistory> { return this._holds; }
    public get Confirmed(): boolean { return this._confirmed !== eContactHold.None || this._lostAt !== null; }
    public get UnresolvedRay(): boolean { return this._confirmed === eContactHold.Bearing; }
    public get Ranged(): boolean { return this.Estimate.Ranged; }
    /** Revisit of the fastest ranging set still holding the contact, seconds. */
    public get RangePeriod(): number | undefined
    {
        if (!this.Ranged) return undefined;
        let period: number | undefined;
        for (const hold of this._holds.values())
            if (hold.Held && hold.Ranges) period = Math.min(period ?? Infinity, hold.Period);
        return period;
    }
    public get TrackEstablished(): boolean { return this.Ranged && this._tracked; }
    public get Supported(): boolean { return this._lostAt === null && this.ReadGrip() !== eContactHold.None; }
    public get LostAt(): number | null { return this._lostAt; }
    public get LastRange(): number { return this._lastRange; }
    public get LastBearing(): number { return this._lastBearing; }
    public get LastUpdate(): number { return Math.max(this._lastRange, this._lastBearing, this.Publisher.NavigationAt); }
    public get RangedUpdates(): number { return this._rangedUpdates; }

    public get Quality(): number { return this._lostAt === null ? this.Estimate.Quality : 0; }

    public get Status(): eTrackStatus
    {
        if (this._lostAt !== null) return eTrackStatus.Lost;
        if (!this.Confirmed) return eTrackStatus.Tentative;
        return this._grip === eContactHold.None ? eTrackStatus.Coasting : eTrackStatus.Confirmed;
    }

    /** The mode names what the error rests on. It is read from the state and decides nothing. */
    public get Mode(): eTrackMode
    {
        if (this._lostAt !== null) return eTrackMode.Lost;
        if (!this.Confirmed) return eTrackMode.Tentative;
        if (!this.Ranged) return eTrackMode.Bearing;
        if (this._grip === eContactHold.Range) return this._tracked ? eTrackMode.Tracking : eTrackMode.Acquiring;
        if (this._grip === eContactHold.Bearing) return eTrackMode.Passive;
        return this._tracked ? eTrackMode.DeadReckoning : eTrackMode.Datum;
    }

    public get SearchStage(): eSearchStage | undefined
    {
        if (!this._holds.get(eObservationChannel.Search)?.Engaged) return undefined;
        switch (this.Mode)
        {
            case eTrackMode.Tentative: return eSearchStage.Search;
            case eTrackMode.Acquiring: return eSearchStage.RangeWhileSearch;
            case eTrackMode.Tracking: return eSearchStage.TrackWhileScan;
        }
    }

    public Expired(time: number): boolean
    {
        return this._lostAt !== null && time - this._lostAt >= CmsTuning.Retention_s;
    }

    /** Carry only the independent measurements that started after loss into a new lifetime. */
    public Pending(reference: number, time: number): Contact | undefined
    {
        if (!this.IsEngaged) return undefined;
        const estimate = this._reviving ? this.Estimate : new MotionEstimate(time, this.Estimate.Own, this.Estimate.Offset.Phase);
        const next = new Contact(reference, this.Source, time, estimate);
        for (const [channel, hold] of this._holds)
        {
            if (!hold.Engaged) continue;
            next._holds.set(channel, hold);
            if (this._reviving)
            {
                next._lastBearing = Math.max(next._lastBearing, hold.LastHit);
                if (hold.Ranges) next._lastRange = Math.max(next._lastRange, hold.LastHit);
            }
        }
        return next;
    }

    public get Dropped(): boolean
    {
        if (this._lostAt !== null) return !this.IsEngaged && !this.Publisher.Number;
        return !this.Confirmed && !this.IsEngaged;
    }

    /** Carry the estimate and its error on to `time` and count what the last looks are worth by now. A lost contact stays where it was lost. */
    public Advance(time: number, own: IKinematics): void
    {
        this._time = time;
        if (this.Publisher.Record.assessment === eAssessment.Kia || this._lostAt !== null && !this._reviving)
            this.Estimate.Freeze(own);
        else this.Estimate.Advance(time, own, MotionNoise.Sigma(this.Publisher.Record), this._holds);
    }

    public Detect(look: IObservation): boolean
    {
        const hold = this.HoldOf(look);
        if (look.Time <= hold.LastVisit) return false;
        this._observed = true;
        hold.Detect(look);
        return true;
    }

    /** A set that has never detected the source has nothing to say about it. */
    public Miss(channel: eObservationChannel, time: number, revisit: number, chance: number): void
    {
        const hold = this._holds.get(channel);
        if (hold?.Engaged && time > hold.LastVisit) hold.Miss(revisit, chance);
    }

    public Release(channel: eObservationChannel): void
    {
        const hold = this._holds.get(channel);
        if (!hold || hold.Hit) return;
        hold.Release();
        // A set that is switched off or turned away changes the mode at once.
        this._grip = Math.min(this._grip, this.ReadGrip());
    }

    /**
     * An unconfirmed TEN contact (or a lost contact awaiting reacquisition) does not exist yet:
     * only a channel that has passed its activation threshold (`hold.Opened`) may activate and feed it.
     * Once live and confirmed, looks on its confirmed geometry class (passive bearings on any live track;
     * FCR or a second ranging set on an already-ranged track) fuse directly, while promoting a bearing-only
     * contact to a ranged point still requires the ranging channel's own activation.
     */
    private CanFeed(hold: SensorHistory): boolean
    {
        if (hold.Opened) return true;
        if (this._lostAt !== null || this._confirmed === eContactHold.None) return false;
        return !hold.Ranges || this.Ranged;
    }

    /** Take this pass's looks: where the source is, how it moves, and who holds it now. */
    public Observe(): void
    {
        const observed = this._observed;
        this._observed = false;
        for (const hold of this._holds.values()) hold.Count(this._time);
        let admitted = false;
        if (observed)
        {
            for (const hold of this._holds.values())
            {
                if (hold.Hit && this.CanFeed(hold))
                {
                    admitted = true;
                    break;
                }
            }
        }
        if (admitted)
        {
            if (this._lostAt !== null && !this._reviving) this.Revive();
            const sigma = MotionNoise.Sigma(this.Publisher.Record);
            const accept = (hold: SensorHistory): boolean => this.CanFeed(hold);
            this.Estimate.Observe(this._holds, sigma, accept);
            for (const hold of this._holds.values()) if (hold.Hit && accept(hold)) this.Estimate.Apply(hold, sigma);
        }
        let ranging = false;
        for (const hold of this._holds.values())
        {
            if (hold.Hit !== null)
            {
                if (this.CanFeed(hold))
                {
                    hold.MarkFed(hold.Hit.Time);
                    for (const look of hold.Hits) this.Publisher.Learn(look, this.Estimate.Mark);
                    if (hold.Ranges)
                    {
                        if (hold.Seen) this.Publisher.AcceptRange(hold.Hit, this);
                        if (hold.Hit.Sensor === eTrackSource.Radar && hold.Hit.Radial !== null)
                            (this._arc ??= new DopplerArc()).Measure(hold, this.Estimate.Own, this.Publisher.Record);
                        this._lastRange = hold.Hit.Time;
                        this._rangedUpdates++;
                    }
                    this._lastBearing = hold.Hit.Time;
                }
                else if (hold.Ranges && hold.Seen)
                {
                    // Unconfirmed TEN channels never update MotionEstimate or ship identity,
                    // but a single clear range echo still supplies a raw preliminary plot for PDS.
                    this.Publisher.AcceptPreliminary(hold.Hit, this.Estimate.Own);
                }
            }
            hold.Close();
            if (hold.Ranges && hold.Engaged && this.CanFeed(hold)) ranging = true;
        }
        // A failed range confirmation must leave the established direction in angular units.
        if (!ranging && !this.Ranged && this.Estimate.Distance > 0) this.Estimate.ForgetRange();
        this.Judge(admitted);
    }

    /** The source's own word on where it is, exact when sent. */
    public Report(report: ICooperativeReport): void
    {
        if (report.Time <= this.Publisher.LastReport || report.Time < this._lastRange ||
            this._lostAt !== null && report.Time <= this._lostAt) return;
        this.Estimate.Report(report, MotionNoise.Sigma(this.Publisher.Record), this._time);
        // The turn of a set that speaks for itself is the time between its messages.
        const gap = report.Time - this.Publisher.NavigationAt;
        if (Number.isFinite(gap) && gap > SensorTuning.iff.burst_s) this._reportGap = gap;
        this._confirmed = eContactHold.Range;
        this._tracked = true;
        this._grip = Math.max(this._grip, eContactHold.Bearing);
        this._heldVariance = this.Estimate.PositionVariance;
        if (this._lostAt !== null) this.Reacquire();
        this.Publisher.Hear(report, this._time);
    }

    /** Give the place up and keep the direction, if a passive set has one. */
    public ForgetPlace(): boolean
    {
        if (!this.Ranged || !this.HoldsBearing) return false;
        this.Estimate.ForgetRange();
        this._tracked = false;
        this._grip = eContactHold.Bearing;
        this._reportGap = 0;
        this.Publisher.ForgetReport();
        for (const hold of this._holds.values()) if (hold.Ranges) hold.Release();
        return true;
    }

    public Clone(presences: WeakMap<object, ContactCalls>): Contact
    {
        const copy = new Contact(this.Reference, this.Source, this.CreatedAt, this.Estimate.Clone(), this.Publisher.Clone(presences));
        const { Publisher, Estimate: estimate, _holds: holds } = copy;
        Object.assign(copy, this, { Publisher, Estimate: estimate, _holds: holds, _arc: this._arc?.Clone(), MaskedBy: null });
        for (const [channel, hold] of this._holds) holds.set(channel, hold.Clone());
        return copy;
    }

    /** A remembered bearing has no current receiver hold. */
    public get Remembered(): boolean { return this.Confirmed && !this.Ranged && this.ReadGrip() === eContactHold.None; }

    private HoldOf(look: IObservation): SensorHistory
    {
        const known = this._holds.get(look.Channel);
        if (known) return known;
        const hold = new SensorHistory(look);
        const all = [...this._holds, [look.Channel, hold] as const]
            .sort(([a], [b]) => Contact.Order.indexOf(a) - Contact.Order.indexOf(b));
        this._holds.clear();
        for (const [channel, item] of all) this._holds.set(channel, item);
        return hold;
    }

    private get IsEngaged(): boolean
    {
        for (const hold of this._holds.values()) if (hold.Engaged) return true;
        return false;
    }

    private get HoldsBearing(): boolean
    {
        for (const hold of this._holds.values()) if (hold.Held && !hold.Ranges) return true;
        return false;
    }

    private Revive(): void
    {
        this._reviving = true;
        this._tracked = false;
        this._grip = eContactHold.None;
        this._heldVariance = 0;
        this._arc?.Restart();
        this.Estimate.Resume(this._time);
    }

    private Reacquire(): void
    {
        this._lostAt = null;
        this._reviving = false;
        this.Publisher.Identity.Reacquire();
    }

    private ReadGrip(): eContactHold
    {
        // A station that tells its place now and then needs nobody to hold it.
        const silent = this._time - this.Publisher.NavigationAt;
        const told = silent <= Math.max(CmsTuning.SourceRecent_s[eTrackSource.Esm], CmsTuning.Run * this._reportGap);
        let grip = told ? eContactHold.Bearing : eContactHold.None;
        for (const hold of this._holds.values()) if (hold.Held) grip = Math.max(grip, hold.Ranges ? eContactHold.Range : eContactHold.Bearing);
        return grip;
    }

    private Judge(observed: boolean): void
    {
        const grip = this.ReadGrip();
        // A signal can qualify before its direction fits a search cell. Keep its history in TEN.
        if ((!this.Confirmed || this._reviving) && grip === eContactHold.Bearing && this.Estimate.Quality === 0) return;
        if (this._lostAt !== null)
        {
            if (this._reviving && grip === eContactHold.None && !this.IsEngaged) this._reviving = false;
            if (!this._reviving || grip === eContactHold.None) return;
            this.Reacquire();
        }
        if (grip > this._confirmed) this._confirmed = grip;
        if (!this.Confirmed || this.Publisher.Record.assessment === eAssessment.Kia) return;
        if (grip === eContactHold.Range) this.Estimate.Resolve();
        if (grip === eContactHold.Range && observed && this.Quality >= CmsTuning.Tracking) this._tracked = true;
        // A receiver's miss counter or a bearing-only channel cannot keep exhausted geometry alive.
        if (this.Estimate.Exhausted)
        {
            if (!this.ForgetPlace() || this.Estimate.Exhausted) this.Lose();
            return;
        }
        // A few missed looks do not change the mode. A forecast of twice the variance does.
        const variance = this.Estimate.PositionVariance;
        if (grip < this._grip && this.Ranged && variance < 2 * this._heldVariance) return;
        this._grip = grip;
        if (grip !== eContactHold.None) this._heldVariance = variance;
    }

    private Lose(): void
    {
        this._lostAt = this._time;
        this._confirmed = eContactHold.None;
        this._reviving = false;
        this._grip = eContactHold.None;
        for (const hold of this._holds.values()) hold.Release();
    }
}
