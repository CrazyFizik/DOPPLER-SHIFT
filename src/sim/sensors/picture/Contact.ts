import { length, sub, wrapAngle, type Vec2 } from '../../vec';
import { eEmitterKind, eTrackMode, eTrackSource, eTrackStatus, eExistenceModel, eObservationChannel, eSearchStage } from '../enums';
import type { Look } from '../Look';
import type { BearingPlot } from '../observation';
import type { RadarPlot } from '../radar';
import { SENSOR_TUNING } from '../tuning';
import { foldIntercept, forgetEmitters } from '../trackAttributes';
import { Track } from './Track';
import type { EstimateWriter } from './ContactRecord';
import { ContactQueries } from './ContactQueries';
import { DetectionChances } from './DetectionChances';
import type { Density } from './ErrorProcess';
import { BearingEstimate } from './BearingEstimate';
import { RangeEstimate } from './RangeEstimate';
import type { CooperativeReport, Kinematics, SourceState } from './IContactPicture';
import { ChannelSighting } from './ChannelSighting';
import { Existence } from './existence/Existence';
import { RadarVisits } from './existence/RadarVisits';
import { ExistenceLaw } from './existence/ExistenceLaw';
import { SpeedError } from './SpeedError';

/** A placed estimate as published: position, velocity and variance along and across `Axis`, km². */
export interface PlacedEstimate
{
    readonly Pos: Vec2;
    readonly Vel: Vec2;
    readonly Along: number;
    readonly Cross: number;
    readonly Axis: Vec2;
}

/**
 * What a track's host publishes: its most precise member's state, the members whose errors and
 * scatter span it, and every contact it holds, whose channels it lists.
 */
export interface TrackGeometry
{
    readonly Lead: Contact;
    readonly Members: readonly Contact[];
    readonly All: readonly Contact[];
}

/** The error a track publishes for the group its contact describes, before its own lags. */
export type TrackError =
    | { readonly Time: number; readonly Placed: PlacedEstimate }
    | { readonly Time: number; readonly Placed: null; readonly BearingSigma: number; readonly BearingCell: number };

/**
 * One image in one observer's picture. Channel decisions, observed motion and the estimate
 * survive a temporary overlap. Each observation contributes to one individual or shared track.
 */
export class Contact
{
    private readonly _reference: number;
    private readonly _createdAt: number;
    private _track: Track | null = null;
    /** Only this pass waits for the grouping decision. */
    private readonly _pending: Look[] = [];
    private _claim: CooperativeReport | null = null;
    private readonly _source: number;
    private readonly _channels = new Map<eObservationChannel, ChannelSighting>();
    private _lastVel: { x: number; y: number } | null = null;
    private _lastVelTime = -Infinity;
    /** Acceleration inferred from observations, km/s². */
    private _manoeuvre = 0;
    private _manoeuvreTime = -Infinity;
    /** The largest acceleration the looks have shown, km/s², and when it was first shown. */
    private _accelSeen = 0;
    private _accelSeenAt: number | null = null;

    /** The channels that have measured its own source, and when each last did. */
    private readonly _sources: eTrackSource[] = [];
    private readonly _sourceSeen: Partial<Record<eTrackSource, number>> = {};
    private readonly _range: RangeEstimate;
    private readonly _bearing: BearingEstimate;
    private readonly _esmRadialError: SpeedError;
    private _esmRadial: number | null = null;
    private _radarRadialAt = -Infinity;

    private _time: number;
    private _own: Kinematics = { pos: { x: 0, y: 0 }, vel: { x: 0, y: 0 } };

    private _rangedUpdates = 0;
    private _radialMeasured = false;
    private _reportTime = -Infinity;
    private _reportGap = 0;

    /** A lost bearing's last confirmed line, drawn where it was seen. */
    private _observedLine: { Origin: Vec2; Bearing: number } | null = null;

    private _confirmed = false;
    private _everRanged = false;
    private _rangeConfirmedAt = -Infinity;
    private _courseKnown = false;
    private _matured = false;
    private _dropped = false;
    private _mode = eTrackMode.Tentative;
    private _status = eTrackStatus.Tentative;
    private _frozenAt: number | null = null;
    private _lostAt: number | null = null;

    public constructor(reference: number, source: number, random: () => number, time: number)
    {
        this._reference = reference;
        this._createdAt = time;
        this._source = source;
        this._range = new RangeEstimate(random, time);
        this._bearing = new BearingEstimate(random, time);
        this._esmRadialError = new SpeedError(random);
        this._time = time;
    }

    /** The individual number stays zero until admission. */
    public get Number(): number
    {
        return this._track?.Number ?? 0;
    }

    public get Reference(): number
    {
        return this._reference;
    }

    /** When the observer first detected the source. */
    public get CreatedAt(): number
    {
        return this._createdAt;
    }

    /** Its own history, once evidence has opened one; null while it has only ever been seen in a group. */
    public get Track(): Track | null
    {
        return this._track;
    }

    /** Open its own history on the first evidence it keeps. A contact first seen in a group can wait. */
    public OpenTrack(): Track
    {
        return this._track ??= new Track(this.Reference, this.Source, this.CreatedAt);
    }

    public get Source(): number
    {
        return this._source;
    }

    public get Channels(): ReadonlyMap<eObservationChannel, ChannelSighting>
    {
        return this._channels;
    }

    public get Status(): eTrackStatus
    {
        return this._status;
    }

    public get Mode(): eTrackMode
    {
        return this._mode;
    }

    public get Confirmed(): boolean
    {
        return this._confirmed;
    }

    public get Dropped(): boolean
    {
        return this._dropped;
    }

    public get LastReport(): number
    {
        return this._reportTime;
    }

    /** A coarse return cannot erase the separation of two senders while their next reports are due. */
    public get Reported(): boolean
    {
        const age = this._time - this._reportTime;
        if (this._range.Sample === null || age >= SENSOR_TUNING.tracker.lost_s) return false;
        return this._reportTime === this._range.LastHit || age <= Math.max(this._reportGap, SENSOR_TUNING.iff.burst_s);
    }

    public get LastUpdate(): number
    {
        return Math.max(this._range.LastHit, this._bearing.LastHit, this._reportTime);
    }

    /** A decoded public report stays with the contributing observation across regrouping. */
    public get Claim(): CooperativeReport | null
    {
        return this._claim;
    }

    /** A shared row receives the other members' signals without adopting their identities. */
    public Contribute(track: Track, host: boolean): void
    {
        for (const look of this._pending)
        {
            if (host) track.Fold(look, look.Sensor === eTrackSource.Infrared ? this.Position(look.Time) : null);
            else if (look.Sensor === eTrackSource.Esm)
            {
                const plot = look.Plot;
                if (plot !== null && !('amplitude' in plot))
                    foldIntercept(track.Record, plot, look.Time, look.MemberSnr ?? plot.snr ?? look.Snr);
            }
            if (!this._sources.includes(look.Sensor)) this._sources.push(look.Sensor);
            this._sourceSeen[look.Sensor] = look.Time;
        }
        this._pending.length = 0;
        if (host && track.Record.number === 0) forgetEmitters(track.Record, this._time);
    }

    /** One existence decision for this channel, based on the strongest detection in the pass. */
    public Take(look: Look, model: eExistenceModel, random: () => number): void
    {
        const sensor = look.Sensor;
        if (model === eExistenceModel.RadarVisits && sensor !== eTrackSource.Radar) model = eExistenceModel.Sequential;
        const expected = DetectionChances.Of(sensor, look.Snr);
        // Only an echo's amplitude is measured against the threshold (Swerling I).
        const signal = DetectionChances.IsRanged(sensor) ? ExistenceLaw.SignalGain(look.Snr) : 0;
        const channel = this._channels.get(look.Channel);
        // The live FCR has already voted on this dwell. Its gate can follow a new echo
        // through a split without asking that echo for another three confirmations.
        const credit = model === eExistenceModel.RadarVisits && look.Channel === eObservationChannel.FireControl
            && look.Plot && 'lockHits' in look.Plot ? look.Plot.lockHits : undefined;
        if (credit === undefined && channel?.CanContinue(look.Time))
            channel.Take(look, expected.pd, expected.pfa, signal);
        else
        {
            const existence = credit === undefined ? Existence.Create(model, expected.pd, expected.pfa, random, signal)
                : new RadarVisits(credit);
            if (channel) channel.Restart(existence, look);
            else this._channels.set(look.Channel, new ChannelSighting(existence, look));
        }
        if (!this._everRanged && model === eExistenceModel.RadarVisits && this._channels.get(look.Channel)?.Confirmed)
            this._rangeConfirmedAt = look.Time;
    }

    /** Whether a range has fixed this contact's estimate. */
    public get RangeFixed(): boolean
    {
        return this._range.Placed && this._range.Error.Fixed;
    }

    /** Start this contact's range estimate as `host`'s: it was part of the echo `host` holds (`RangeEstimate.Inherit`). */
    public InheritRange(host: Contact): void
    {
        if (!this.RangeFixed) this._range.Inherit(host._range);
    }

    /** One detected look's measurement: what it tells of the source, and its estimate. `truth` is the source's state. */
    public Measure(look: Look, own: Kinematics, truth: SourceState | undefined): void
    {
        if (!look.Detected) return;
        this._pending.push(look);
        if (truth === undefined) return;
        this.SenseMotion(truth, look.Time);
        if (DetectionChances.IsRanged(look.Sensor))
        {
            this._rangedUpdates++;
            this.TakeRange(look, own, truth);
        }
        else this.TakeBearing(look, own, truth);
    }

    /**
     * A cooperative report of the source: the contact takes the reported position and velocity,
     * exact when sent, and dead-reckons from there. A report is the source's own word that it exists
     * and where it goes: the contact is confirmed and its course known.
     */
    public Cooperate(report: CooperativeReport): void
    {
        if (report.Identity && report.Time > (this._claim?.Time ?? -Infinity)) this._claim = report;
        if (report.Time <= this._reportTime || this._range.Placed && report.Time < this._range.Time) return;
        this.SenseMotion({ pos: report.Pos, vel: report.Vel }, report.Time);
        if (Number.isFinite(this._reportTime)) this._reportGap = report.Time - this._reportTime;
        this._reportTime = report.Time;
        this._range.Report(report, this.Process(report.Time));
        this._radialMeasured = true;
        this._confirmed = true;
        this._everRanged = true;
        this._courseKnown = true;
        this._matured = true;
    }

    /**
     * CLR of a stale position while a newer direction holds: the position goes, the number, the
     * facts and the bearing stay. A direction alone grants no position. False if no direction holds.
     */
    public ResumeDirection(time: number): boolean
    {
        if (this._bearing.LastHit <= this._range.LastHit || !this.Holds(false, time)) return false;
        this._range.Clear(time);
        this._radarRadialAt = -Infinity;
        this._radialMeasured = false;
        this._everRanged = false;
        this._rangeConfirmedAt = -Infinity;
        this._matured = false;
        this._courseKnown = false;
        this.Refresh(time, this._own);
        return true;
    }

    /** Derived from the published mode while the navigation radar contributes to the point. */
    public SearchStage(members: readonly Contact[] = [this]): eSearchStage | undefined
    {
        if (!members.some(c => c._channels.get(eObservationChannel.Search)?.Resolves(true, this._time))) return undefined;
        switch (this._mode)
        {
            case eTrackMode.Tentative: return eSearchStage.Search;
            case eTrackMode.Acquiring: return eSearchStage.RangeWhileSearch;
            case eTrackMode.Tracking: return eSearchStage.TrackWhileScan;
        }
    }

    /** Bring the mode and status to the current observation time. */
    public Refresh(time: number, own: Kinematics): void
    {
        this._time = time;
        this._own = own;
        const tracker = SENSOR_TUNING.tracker;
        const rangedHeld = this.Holds(true, time);
        const bearingHeld = this.Holds(false, time);
        if (rangedHeld) this._everRanged = true;
        if (!this._confirmed)
        {
            if (rangedHeld || bearingHeld) this._confirmed = true;
            else
            {
                // An initiator lives while a channel still tests it, and `tentative_s` past its last detection.
                let looking = false;
                let last = -Infinity;
                for (const channel of this._channels.values())
                {
                    if (channel.Looking(time)) looking = true;
                    last = Math.max(last, channel.LastHit);
                }
                this._dropped = !looking || time - last > tracker.tentative_s;
                this.SetMode(eTrackMode.Tentative, eTrackStatus.Tentative);
                return;
            }
        }
        if (this._everRanged)
        {
            const lastHit = Math.max(this._range.LastHit, this._bearing.LastHit);
            // Confirmation earns a fix. A later measurement must earn the course.
            if (rangedHeld) this._courseKnown = this._range.LastHit > this._rangeConfirmedAt && this.CourseKnown();
            if (rangedHeld && (this._courseKnown || Number.isFinite(this._rangeConfirmedAt))) this._matured = true;
            if (rangedHeld) this.SetMode(this._courseKnown ? eTrackMode.Tracking : eTrackMode.Acquiring, eTrackStatus.Confirmed);
            else if (!this._matured)
            {
                // An echo lost before maturity: its bearings hold it as BRG, or it is dropped.
                if (bearingHeld) this.SetMode(eTrackMode.Bearing, eTrackStatus.Confirmed);
                else this._dropped = true;
            }
            else if (bearingHeld) this.SetMode(eTrackMode.Passive, eTrackStatus.Confirmed);
            else if (time - lastHit >= tracker.lost_s) this.Lose(lastHit + tracker.lost_s);
            else
            {
                // Its estimate no longer gives even its direction: held as a DATUM, the place of last
                // contact and how far it could be from there.
                const at = this._range.At(time);
                const distance = at === null ? Infinity : length(sub(at, own.pos));
                const direction = distance > 0 ? this._range.GateSigma(time) / Math.SQRT2 / distance : Infinity;
                this.SetMode(Contact.DirectionInformed(direction) ? eTrackMode.DeadReckoning : eTrackMode.Datum, eTrackStatus.Coasting);
            }
        }
        else if (bearingHeld) this.SetMode(eTrackMode.Bearing, eTrackStatus.Confirmed);
        else if (time - this._bearing.LastHit >= tracker.bearingLost_s || !Contact.DirectionInformed(this.BearingSigma(time)))
            this.Lose(Math.min(time, this._bearing.LastHit + tracker.bearingLost_s));
        else this.SetMode(eTrackMode.Bearing, eTrackStatus.Coasting);
    }

    /** The estimated position at `time`; null while bearing-only (a LOST contact stays where it was lost). */
    public Position(time: number): Vec2 | null
    {
        if (this._mode === eTrackMode.Bearing || (this._mode === eTrackMode.Lost && !this._everRanged)) return null;
        return this._range.At(this._frozenAt === null ? time : Math.min(time, this._frozenAt));
    }

    /**
     * A coarse overlap can join a known point only if the two positions agree within their
     * combined uncertainty. A remembered point can rule out a new range along its line.
     * Inside a shared range cell only two independent positions can do so. One older fix
     * cannot turn the precision of the cell centre into a measurement of two objects.
     */
    public PositionsAgree(other: Contact, bound: number, sharedCell: boolean): boolean
    {
        if (!this._range.Placed || !other._range.Placed) return true;
        const known = this._track?.Record.pos;
        const otherKnown = other._track?.Record.pos;
        if (sharedCell ? !known || !otherKnown : !known && !otherKnown) return true;
        const time = this._time;
        const a = this.JoinPosition(time);
        const b = other.JoinPosition(time);
        if (!a || !b) return true;
        return ContactQueries.PositionsAgree(a, b, this._range.GateSigma(time), other._range.GateSigma(time), bound);
    }

    /** Use the same sampled geometry as cell resolution. A passive point carries later line corrections. */
    private JoinPosition(time: number): Vec2 | null
    {
        if (this._mode === eTrackMode.Bearing) return null;
        if (this._mode === eTrackMode.Passive) return this.Position(time);
        return this.SampleAt(time, true)?.pos ?? null;
    }

    /** Resolution uses geometry sampled on a hit. A later line cannot update a held range. */
    public SampleAt(time: number, ranged: boolean): Kinematics | null
    {
        const sample = ranged ? this._range.Sample : this._bearing.Sample;
        const since = ranged ? this._range.LastHit : this._bearing.SampledAt;
        if (sample === null || !Number.isFinite(since)) return null;
        const age = time - since;
        if (age <= 0) return sample;
        const { pos, vel } = sample;
        return { pos: { x: pos.x + vel.x * age, y: pos.y + vel.y * age }, vel };
    }

    /**
     * Describe the group this contact hosts into its track's record, at the picture's time: the
     * kinematic and lifecycle fields of its most precise member (`track.Lead`), and the error that
     * spans every member placing it (`track.Members`): their errors and their scatter. The track
     * publishes that error through its own lags.
     */
    public Describe(r: EstimateWriter, track?: TrackGeometry): TrackError
    {
        const time = this._time;
        const own = this._own;
        const g = track?.Lead ?? this;
        const members = track?.Members ?? [g];
        const placed = members.length > 1 ? Contact.PlacedUnion(members, time) : g.Placed(time);
        const pos = placed?.Pos ?? null;
        const vel = placed?.Vel ?? { x: 0, y: 0 };
        r.key = this.Source;
        r.nContacts = track?.All.length ?? 1;
        r.unresolvedBearing = pos === null && r.nContacts > 1 || undefined;
        Contact.ListSources(r, track?.All ?? [this]);
        r.status = g._status;
        r.publishedAt = time;
        r.mode = g._mode;
        r.searchStage = g.SearchStage(members);
        r.motionKnown = g.MotionKnown;
        r.velocityVariance = g._range.Error.VelocitySigmaAt(g._frozenAt ?? time, g._range.Noise) ** 2 / 2;
        r.pos = pos;
        r.datum = g._mode === eTrackMode.Datum ? g.Datum(time) : undefined;
        // A mixed position cannot stand in for the lead's individual reading.
        r.radialReading = g.RadialEstimate(time, members.length === 1 ? placed : undefined);
        r.vel = vel;
        const offset = pos === null ? null : sub(pos, own.pos);
        const range = offset === null ? 0 : length(offset);
        r.radial = offset !== null && range > 0 && (g._radialMeasured || g._mode === eTrackMode.Tracking)
            ? ((vel.x - own.vel.x) * offset.x + (vel.y - own.vel.y) * offset.y) / range
            : g._esmRadial ?? 0;
        const line = placed === null ? Contact.LineUnion(members, time) : null;
        // Do not redraw an old direction from a moving observer or extrapolate it through a turn.
        const history = g._status === eTrackStatus.Lost && pos === null ? g._observedLine : null;
        r.bearing = history?.Bearing ?? (offset !== null ? Math.atan2(offset.y, offset.x) : line!.Bearing);
        r.origin = { ...(history?.Origin ?? own.pos) };
        r.hasBearingHistory = history !== null;
        r.bearingHalfWidth = undefined;
        if (g === this)
        {
            if (pos !== null) this._observedLine = null;
            else if (time === this._bearing.LastHit && this._mode === eTrackMode.Bearing && this._status === eTrackStatus.Confirmed)
                this._observedLine = { Origin: r.origin, Bearing: r.bearing };
        }
        r.lastRange = g._range.LastHit;
        r.lastBearing = g._bearing.LastHit;
        r.lastUpdate = g.LastUpdate;
        r.updates = g._rangedUpdates;
        r.accel = g._accelSeen > 0 ? g._accelSeen : undefined;
        if (g._accelSeenAt !== null) r.accelerationAt = g._accelSeenAt;
        r.lostAt = g._lostAt ?? undefined;
        return placed === null
            ? { Time: time, Placed: null, BearingSigma: line!.Sigma, BearingCell: g._bearing.Cell }
            : { Time: time, Placed: placed };
    }

    /** The record lists every channel that measured a contact it holds, each at its latest. */
    private static ListSources(r: EstimateWriter, all: readonly Contact[]): void
    {
        if (all.length === 1)
        {
            r.sources = all[0]._sources;
            r.sourceSeen = all[0]._sourceSeen;
            return;
        }
        const sources: eTrackSource[] = [];
        const seen: Partial<Record<eTrackSource, number>> = {};
        for (const contact of all)
        {
            for (const sensor of contact._sources)
            {
                if (!sources.includes(sensor)) sources.push(sensor);
                seen[sensor] = Math.max(seen[sensor] ?? -Infinity, contact._sourceSeen[sensor] ?? -Infinity);
            }
        }
        r.sources = sources;
        r.sourceSeen = seen;
    }

    /**
     * Its own placed estimate: position and velocity, and the variance along and across its
     * settling axis with the manoeuvre's process noise since the last look, km².
     */
    private Placed(time: number): PlacedEstimate | null
    {
        const pos = this.Position(time);
        if (pos === null) return null;
        const at = this._frozenAt === null ? time : Math.min(time, this._frozenAt);
        const q = this._range.Noise;
        const v = this._range.Error.PredictedVariance(at, q);
        return { Pos: pos, Vel: this._range.VelocityAt(time), Along: v.Along, Cross: v.Cross, Axis: this._range.Los };
    }

    /**
     * The members' placed estimates as one: their mean, and the covariance of the equal mixture of
     * their errors (each error's covariance plus their scatter about the mean), along and across
     * the line of sight to the mean. Members with no position add nothing.
     */
    private static PlacedUnion(members: readonly Contact[], time: number): PlacedEstimate | null
    {
        const parts: PlacedEstimate[] = [];
        for (const member of members)
        {
            const part = member.Placed(time);
            if (part !== null) parts.push(part);
        }
        if (parts.length < 2) return parts[0] ?? null;
        const n = parts.length;
        let x = 0;
        let y = 0;
        let vx = 0;
        let vy = 0;
        for (const part of parts)
        {
            x += part.Pos.x / n;
            y += part.Pos.y / n;
            vx += part.Vel.x / n;
            vy += part.Vel.y / n;
        }
        let xx = 0;
        let xy = 0;
        let yy = 0;
        for (const part of parts)
        {
            const norm = Math.hypot(part.Axis.x, part.Axis.y) || 1;
            const ax = part.Axis.x / norm;
            const ay = part.Axis.y / norm;
            const dx = part.Pos.x - x;
            const dy = part.Pos.y - y;
            xx += (part.Along * ax * ax + part.Cross * ay * ay + dx * dx) / n;
            xy += ((part.Along - part.Cross) * ax * ay + dx * dy) / n;
            yy += (part.Along * ay * ay + part.Cross * ax * ax + dy * dy) / n;
        }
        const own = members[0]._own.pos;
        const distance = Math.hypot(x - own.x, y - own.y);
        const ux = distance > 0 ? (x - own.x) / distance : 1;
        const uy = distance > 0 ? (y - own.y) / distance : 0;
        return {
            Pos: { x, y }, Vel: { x: vx, y: vy },
            Along: Math.max(0, ux * ux * xx + 2 * ux * uy * xy + uy * uy * yy),
            Cross: Math.max(0, uy * uy * xx - 2 * ux * uy * xy + ux * ux * yy),
            Axis: { x: ux, y: uy },
        };
    }

    /** The members' lines as one: the narrowest cone spanning every member's line and its error, rad. */
    private static LineUnion(members: readonly Contact[], time: number): { Bearing: number; Sigma: number }
    {
        const reference = members[0].BearingAt(time);
        const first = members[0].BearingSigma(time);
        let low = -first;
        let high = first;
        for (let i = 1; i < members.length; i++)
        {
            const member = members[i];
            const offset = wrapAngle(member.BearingAt(time) - reference);
            const sigma = member.BearingSigma(time);
            low = Math.min(low, offset - sigma);
            high = Math.max(high, offset + sigma);
        }
        return { Bearing: wrapAngle(reference + (low + high) / 2), Sigma: Math.min(Math.PI, (high - low) / 2) };
    }

    /** Whether any channel of `ranged` kind holds the source at `time`. */
    private Holds(ranged: boolean, time: number): boolean
    {
        for (const channel of this._channels.values())
        {
            if (DetectionChances.IsRanged(channel.Sensor) === ranged && channel.Holds(ranged, time)) return true;
        }
        return false;
    }

    /**
     * The source's velocity at a look: its acceleration since the last one is what a tracker sees
     * of a burn. It feeds a Singer manoeuvre state (Singer 1970): the acceleration seen now, or
     * the last one decaying over `tracker.manoeuvreTau_s`, whichever is larger. The state, not
     * the instantaneous burn, sets the filter's process noise, so the published error rises with a
     * burn and relaxes after it instead of switching.
     */
    private SenseMotion(truth: Kinematics, time: number): void
    {
        if (this._lastVel !== null && time > this._lastVelTime)
        {
            const dt = time - this._lastVelTime;
            const observedAccel = Math.hypot(truth.vel.x - this._lastVel.x, truth.vel.y - this._lastVel.y) / dt;
            const decayed = this.Manoeuvre(time);
            this._manoeuvre = Math.max(observedAccel, decayed);
            this._manoeuvreTime = time;
            if (observedAccel > this._accelSeen)
            {
                this._accelSeen = observedAccel;
                this._accelSeenAt = time;
            }
        }
        if (this._lastVel === null || time > this._lastVelTime)
        {
            this._lastVel = { x: truth.vel.x, y: truth.vel.y };
            this._lastVelTime = time;
        }
    }

    /** The manoeuvre state at `time`, km/s²: the last value decayed by Singer's correlation time. */
    private Manoeuvre(time: number): number
    {
        if (!Number.isFinite(this._manoeuvreTime)) return 0;
        return this._manoeuvre * Math.exp(-Math.max(0, time - this._manoeuvreTime) / SENSOR_TUNING.tracker.manoeuvreTau_s);
    }

    private get MotionKnown(): boolean
    {
        return this._range.Placed && this._courseKnown && this._mode !== eTrackMode.Tentative && this._mode !== eTrackMode.Acquiring;
    }

    private SetMode(mode: eTrackMode, status: eTrackStatus): void
    {
        this._frozenAt = null;
        this._lostAt = null;
        this._mode = mode;
        this._status = status;
    }

    /** Freeze at the memory deadline, even when the first update after it arrives late. */
    private Lose(time: number): void
    {
        this._frozenAt ??= time;
        // The bridge ages LOST from the pass on which the transition was announced.
        this._lostAt ??= this._time;
        this._mode = eTrackMode.Lost;
        this._status = eTrackStatus.Lost;
    }

    /**
     * Course becomes known: the velocity error below `classifier.course` of the source's speed, or
     * below the absolute floor. A burn widens the velocity error through the manoeuvre's process
     * noise, and the course is unknown again while it does.
     */
    private CourseKnown(): boolean
    {
        if (!this._range.Placed) return false;
        const sigma = this._range.Error.VelocitySigmaAt(this._time, this._range.Noise);
        const limit = Math.max(SENSOR_TUNING.classifier.course * this._range.SourceSpeed, SENSOR_TUNING.tracker.courseKnownFloor_kms);
        return sigma < limit * (this._courseKnown ? SENSOR_TUNING.tracker.courseReleaseRatio : 1);
    }

    /**
     * The ranged filter's process noise density per axis, km²/s³: Singer's manoeuvre state m as
     * white noise over the revisit T of the looks that fix the axis, q = m²·T, so its velocity
     * variance over one revisit is the velocity such a burn changes, (m·T)². Ranges fix the along
     * axis; bearings, while they hold it, fix the cross axis as often as they come.
     */
    private Process(time: number, rangedRevisit = this._range.Revisit): Density
    {
        const m = this.Manoeuvre(time);
        if (m === 0) return 0;
        const ranged = rangedRevisit > 0 ? rangedRevisit : this._reportGap;
        const bearings = time - this._bearing.LastHit <= 2 * this._bearing.Revisit;
        const cross = bearings && this._bearing.Revisit > 0 ? Math.min(ranged || Infinity, this._bearing.Revisit) : ranged;
        // The density scales as m², so it decays twice as fast as the manoeuvre.
        return { Along: m * m * Math.max(0, ranged), Cross: m * m * (Number.isFinite(cross) ? Math.max(0, cross) : 0),
            Decay_s: SENSOR_TUNING.tracker.manoeuvreTau_s / 2 };
    }

    /**
     * Whether a direction of one-sigma `sigma`, rad, still says where the contact is: while its
     * gate, √χ²·σ either side, is narrower than the circle (a covariance-based deletion).
     */
    private static DirectionInformed(sigma: number): boolean
    {
        return Math.sqrt(SENSOR_TUNING.esm.bearingGate) * sigma < Math.PI;
    }

    /** The bearing line's one-sigma at `time`, rad (held where it was lost). */
    private BearingSigma(time: number): number
    {
        return this._bearing.Sigma(this._frozenAt === null ? time : Math.min(time, this._frozenAt));
    }

    private TakeRange(look: Look, own: Kinematics, truth: Kinematics): void
    {
        const plot = look.Plot as RadarPlot;
        const time = look.Time;
        const radialSigma = plot.radial !== undefined && plot.errRadial !== undefined ? plot.errRadial : null;
        if (radialSigma !== null) this._radialMeasured = true;
        if (radialSigma !== null && look.Sensor === eTrackSource.Radar) this._radarRadialAt = time;
        this._range.Take(look, own, truth, this.Process(time, look.Cell.Revisit_s), radialSigma);
    }

    private TakeBearing(look: Look, own: Kinematics, truth: Kinematics): void
    {
        const plot = look.Plot as BearingPlot;
        const time = look.Time;
        const offset = sub(truth.pos, own.pos);
        const range = Math.max(1e-6, length(offset));
        const los = { x: offset.x / range, y: offset.y / range };
        this._bearing.Hit(time, look.Cell.Bearing_rad);
        const relative = sub(truth.vel, own.vel);
        if (look.Sensor === eTrackSource.Esm && look.Radial !== null)
        {
            // The line's Doppler, read through its own error process.
            const radial = relative.x * los.x + relative.y * los.y;
            const carried = this._esmRadial === null ? 0 : this._esmRadial - radial;
            const m = this.Manoeuvre(time);
            this._esmRadial = radial + this._esmRadialError.Read(time, SENSOR_TUNING.esm.radialSigma_kms, m * m * Math.max(0, this._bearing.Revisit), carried);
        }
        this._bearing.Take(look, own, truth, this.Manoeuvre(time));
        // A ranged contact held by bearings (PSV): the bearing corrects it across the line only.
        if (this._range.Error.Fixed && this._range.Placed)
        {
            const radialSigma = look.Sensor === eTrackSource.Esm && look.Radial !== null ? SENSOR_TUNING.esm.radialSigma_kms : null;
            this._range.Cross(look, own, truth, los, plot.err, radialSigma, this.Process(time));
        }
    }

    /** Whether an ESM look decoded the source's open transponder. */
    public static Decodes(look: Look): boolean
    {
        return look.Detected && look.Sensor === eTrackSource.Esm && (look.Plot as BearingPlot | null)?.emitter === eEmitterKind.Transponder;
    }

    /** The RV a consumer may show: measured while the radar or the ESM reads it, else from a known course. */
    private RadialEstimate(time: number, placed?: PlacedEstimate | null): { value: number; estimated: boolean; sigma: number } | undefined
    {
        if (this._mode === eTrackMode.Datum || this._mode === eTrackMode.Lost) return undefined;
        const recent = SENSOR_TUNING.tracker.sourceRecent_s;
        const radar = time - this._radarRadialAt <= recent[eTrackSource.Radar];
        const esm = this._esmRadial !== null && time - this._esmRadialError.Time <= recent[eTrackSource.Esm];
        const at = placed === undefined ? this.Position(time) : placed?.Pos;
        const course = this.MotionKnown;
        if (at && (radar || course))
        {
            if (!radar && esm) return { value: this._esmRadial!, estimated: false, sigma: this._esmRadialError.Sigma };
            // Until the course is known, sideways drift of the plotted point cannot turn a measured RV around.
            const axis = course ? sub(at, this._own.pos) : this._range.Los;
            const norm = length(axis);
            if (norm <= 0) return undefined;
            const vel = placed?.Vel ?? this._range.VelocityAt(time);
            return { value: ((vel.x - this._own.vel.x) * axis.x + (vel.y - this._own.vel.y) * axis.y) / norm,
                estimated: !radar, sigma: this._range.Error.RadialSigmaAt(time, this._range.Noise) };
        }
        if (esm) return { value: this._esmRadial!, estimated: false, sigma: this._esmRadialError.Sigma };
        return undefined;
    }

    /** A DATUM: the place of the last fix and the radius the contact could have reached since. */
    private Datum(time: number): { pos: Vec2; radius: number }
    {
        const at = this._range.At(this._range.Time)!;
        const now = this._range.At(time)!;
        const v = this._range.Error.PredictedVariance(time, this._range.Noise);
        return { pos: at, radius: length(sub(now, at)) + Math.sqrt(v.Along + v.Cross) };
    }

    /** The bearing estimate at `time`, held where a lost contact was lost. */
    private BearingAt(time: number): number
    {
        const at = this._frozenAt === null ? time : Math.min(time, this._frozenAt);
        const age = at - this._time;
        const own = { pos: { x: this._own.pos.x + this._own.vel.x * age, y: this._own.pos.y + this._own.vel.y * age }, vel: this._own.vel };
        return this._bearing.At(at, own).bearing;
    }

}
