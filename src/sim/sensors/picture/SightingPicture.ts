import { createRng } from '../../rng';
import type { Vec2 } from '../../vec';
import { eAssessment, eCategory, eTrackMode, eObservationChannel, eTrackSource, eTrackStatus, type eExistenceModel } from '../enums';
import { LookLog, type Look, type MissReceiver } from '../Look';
import { SENSOR_UNITS } from '../sensorSuite';
import type { ChannelSighting } from './ChannelSighting';
import { ContactCalls } from './ContactCalls';
import { ContactQueries } from './ContactQueries';
import type { BridgeContact, ContactRecord } from './ContactRecord';
import { DetectionChances } from './DetectionChances';
import type { ICmsPicture, ICmsTrack } from './ICmsPicture';
import type { Kinematics, NetReport, TruthLookup } from './IContactPicture';
import { LookPass } from './LookPass';
import { PatchResolver } from './PatchResolver';
import { Resolution } from './Resolution';
import { Contact, type TrackGeometry } from './Contact';
import type { Track } from './Track';
import { TrackRoster } from './TrackRoster';

/** A held member's place in its track's precision order (`SightingPicture.Rank`). */
interface TrackRank
{
    readonly Contact: Contact;
    readonly Class: number;
    readonly Grain: number;
    readonly Sensor: eTrackSource | null;
}

/**
 * Each keyed image keeps its own channel decisions and motion estimate. A single or shared
 * track accumulates evidence while waiting for a CMS slot. Only numbered tracks are published.
 * Unresolved members can retain individual numbers until separation. The finest live tier
 * supplies geometry. A coarser line can still contribute its spectrum.
 */
export class SightingPicture implements ICmsPicture
{
    private readonly _random: () => number;
    private readonly _existenceRandom: () => number;
    private readonly _roster: TrackRoster;
    private readonly _model: eExistenceModel;
    private readonly _contacts: Contact[] = [];
    private readonly _bySource = new Map<number, Contact>();
    private readonly _missed = new Set<ChannelSighting>();
    private readonly _byNumber = new Map<number, Track>();
    private readonly _reported: Contact[] = [];
    private readonly _reportTimes = new Map<number, number>();
    private readonly _resolver = new PatchResolver();
    private readonly _owners = new Map<number, number>();
    private _records: ContactRecord[] = [];
    private _shown: Track[] = [];
    private _time = 0;

    public constructor(random: () => number, model: eExistenceModel, capacity = SENSOR_UNITS.cms.contactCapacity!,
        existenceRandom = createRng(random() * 0x100000000))
    {
        this._roster = new TrackRoster(capacity);
        this._random = random;
        this._existenceRandom = existenceRandom;
        this._model = model;
    }

    public get Contacts(): readonly Contact[]
    {
        return this._contacts;
    }

    public get Tracks(): readonly ICmsTrack[]
    {
        return this._shown;
    }

    public get OccupiedSlots(): number
    {
        return this._roster.OccupiedSlots(this._contacts);
    }

    public get Records(): readonly ContactRecord[]
    {
        return this._records;
    }

    public get BridgeRecords(): readonly BridgeContact[]
    {
        // PatchResolver has already resolved the channels. Overlapping display cones are not
        // a second observation and must never combine independently resolved lifetimes.
        return this.Records;
    }

    public get BearingOwners(): ReadonlyMap<number, number>
    {
        return this._owners;
    }

    public RecordByNumber(number: number): ContactRecord | undefined
    {
        return this._byNumber.get(number)?.Record;
    }

    public RecordByKey(source: number): ContactRecord | undefined
    {
        const contact = this._bySource.get(source);
        return contact && this._roster.TrackOf(contact)?.Record;
    }

    public EstimateOf(source: number, time: number): Vec2 | null
    {
        const contact = this._bySource.get(source);
        const track = contact && this._roster.TrackOf(contact);
        if (!track || !contact) return null;
        if (track.Record.nContacts === 1) return contact.Position(time);
        // A track is drawn where it is published, carried on at its published velocity.
        const r = track.Record;
        if (r.pos === null) return null;
        const age = time - r.publishedAt;
        return { x: r.pos.x + r.vel.x * age, y: r.pos.y + r.vel.y * age };
    }

    public OnBearing(origin: Vec2, bearing: number, err: number, time: number,
        accept: (record: ContactRecord) => boolean = () => true): ContactRecord[]
    {
        const out: ContactRecord[] = [];
        for (const record of this.Records)
        {
            if (record.status === eTrackStatus.Lost || !accept(record)) continue;
            const predicted = ContactQueries.PredictedBearing(record, origin, time);
            if (ContactQueries.Matches(bearing, err, predicted.bearing, predicted.sigma)) out.push(record);
        }
        return out;
    }

    /** Match the flash drawn on this bridge. A destroyed vessel says nothing about its crew. */
    public AssessBlast(origin: Vec2, pos: Vec2, time: number, bearing: number, error: number, source: number): number | undefined
    {
        let candidate: BridgeContact | undefined;
        for (const row of this.BridgeRecords)
        {
            if (row.status === eTrackStatus.Lost || row.status === eTrackStatus.Tentative || row.assessment === eAssessment.Kia) continue;
            if (row.categorySure && row.category !== eCategory.Vessel) continue;
            const matches = row.pos === null
                ? ContactQueries.Matches(bearing, error, row.bearing, row.gateError)
                : ContactQueries.InGate(row, origin, pos, time);
            if (!matches) continue;
            if (candidate || row.unresolvedBearing) return undefined;
            candidate = row;
        }
        if (!candidate) return undefined;
        // A track of several contacts cannot tell which of them flashed.
        if (candidate.nContacts > 1) return undefined;
        // The referee can veto an unrelated flash. It cannot choose between matches.
        const record = this.RecordByNumber(candidate.number);
        if (!record || this.RecordByKey(source) !== record) return undefined;
        record.assessment = eAssessment.Kia;
        return record.number;
    }

    public CallsFor(row: BridgeContact): ContactCalls
    {
        const owner = this.RecordByNumber(row.number);
        if (!owner) throw new Error('A published row requires an announcement owner');
        return owner.calls ??= new ContactCalls();
    }

    public SetReservations(numbers: ReadonlySet<number>): void
    {
        this._roster.SetReservations(numbers);
    }

    /** Unknown sources and channels spend no storage on misses. A held channel has one decision. */
    public readonly Miss: MissReceiver = (receiver, source, time, snr, revisit) =>
    {
        const channel = this._bySource.get(source)?.Channels.get(receiver);
        if (!channel || channel.Existence.Status === eTrackStatus.Lost) return;
        channel.Miss(time, snr, revisit);
        this._missed.add(channel);
    };

    public Integrate(incoming: readonly Look[], time: number, own: Kinematics, truth: TruthLookup, reports: readonly NetReport[] = [],
        lock: number | null = null): number | null
    {
        // Remember this publication's members only for the transition to the next publication.
        const held = lock === null ? undefined : this._byNumber.get(lock);
        const host = held && this._contacts.find(contact => this._roster.HostedBy(contact) === held);
        const members = host && this._roster.Members(host);
        const looks = SightingPicture.Holdable(LookLog.InCaptureOrder(incoming), own, truth);
        const oldest = time - ContactQueries.MemoryDuration;
        // Expire before accepting evidence: an expired number never revives.
        if (oldest > 0)
        {
            this.Keep(contact => contact.LastUpdate >= oldest);
            for (const [sender, sent] of this._reportTimes) if (sent < oldest) this._reportTimes.delete(sender);
        }
        for (const { Source, Report } of reports)
        {
            if (!Number.isFinite(Report.Time) || Report.Time > time || Report.Time < oldest) continue;
            if (Report.Time <= (this._reportTimes.get(Source) ?? -Infinity)) continue;
            this._reportTimes.set(Source, Report.Time);
            this.ContactOf(Source, time).Cooperate(Report);
        }
        const pass = LookPass.Capture(looks, time, this.Miss);
        let directed: Contact | undefined;
        for (const hit of pass.Detections)
        {
            const contact = this.ContactOf(hit.Source, hit.Strongest.Time);
            contact.Take(hit.Strongest, this._model, this._existenceRandom);
            if (held && hit.Strongest.Channel === eObservationChannel.FireControl) directed = contact;
        }
        for (const channel of this._missed) channel.Finish(time);
        this._missed.clear();
        // A reply was sent before the bearing that delivered it. Decode every reply, including
        // one sharing an ESM pass with a stronger line, before advancing the estimate to this pass.
        for (const look of looks)
        {
            if (look.Source === null || !Contact.Decodes(look)) continue;
            const reply = truth(look.Source)?.reply;
            if (reply && reply.Time <= time && reply.Time >= oldest) this._bySource.get(look.Source)?.Cooperate(reply);
        }
        // Measurements, ranges first: a bearing of a ranged contact corrects its estimate across the line.
        this.Measure(looks, own, truth, true, held?.PointSource);
        this.Measure(looks, own, truth, false);
        this._reported.length = 0;
        let kept = 0;
        for (const contact of this._contacts)
        {
            contact.Refresh(time, own);
            if (contact.Dropped) this.Forget(contact);
            else
            {
                if (contact.Reported) this._reported.push(contact);
                this._contacts[kept++] = contact;
            }
        }
        this._contacts.length = kept;
        const groups = this._resolver.Resolve(pass, own, time, this._bySource, this._reported);
        this._roster.Assemble(groups, this._bySource, time);
        // A successful dwell follows its measured return, including a repeater. Only the physical
        // illuminator needs the transmitter's location. Reserve the same echo we will publish.
        const continuing = directed ?? (held && host && members ? this.SplitLock(host, members, held.PointSource, time) : host);
        const evicted = this._roster.Admit(this._contacts, time, continuing);
        if (evicted) this.Keep(contact => !evicted.has(contact));
        // Route every successful observation to the lifetime that owns this pass, including a split.
        for (const contact of this._contacts) this._roster.Contribute(contact);
        this.Publish(time);
        if (!host) return lock;
        if (!continuing || this._bySource.get(continuing.Source) !== continuing) return null;
        const next = this._roster.TrackOf(continuing);
        if (next && held && next !== held && continuing.Channels.get(eObservationChannel.FireControl)?.Resolves(true, time))
            next.Identity.FollowEcho(held.Record);
        return next?.Number ?? null;
    }

    /** Between dwells, follow the last directed return still held. Before the first dwell
     * use the strongest live search echo in the group. A direction alone cannot take a LOCK. */
    private SplitLock(host: Contact, members: readonly Contact[], point: Contact | null, time: number): Contact | undefined
    {
        const group = this._roster.Members(host);
        if (group && (group === members || members.every(member => this._roster.Members(member) === group))) return host;
        let directed: Contact | undefined;
        let latest = -Infinity;
        let strongest: Contact | undefined;
        let strength = -Infinity;
        for (const member of members)
        {
            if (this._bySource.get(member.Source) !== member) continue;
            const hit = member.Channels.get(eObservationChannel.FireControl);
            if (hit?.Resolves(true, time) && hit.LastHit > latest)
            {
                directed = member;
                latest = hit.LastHit;
            }
            const search = member.Channels.get(eObservationChannel.Search);
            if (search?.Resolves(true, time) && search.Strength > strength)
            {
                strongest = member;
                strength = search.Strength;
            }
        }
        return directed ?? strongest ?? point ?? undefined;
    }

    public ClearStale(keep: (record: ContactRecord) => boolean): void
    {
        this.Retain(keep, true);
    }

    public Retain(keep: (record: ContactRecord) => boolean, allowDirection = false): void
    {
        const time = this._time;
        const removed = new Set<Contact>();
        const resumed = new Set<Contact>();
        for (const host of this._contacts)
        {
            const track = this._roster.HostedBy(host);
            if (!track || keep(track.Record)) continue;
            for (const contact of this._roster.Members(host) ?? [host])
            {
                if (allowDirection && track.Record.assessment !== eAssessment.Kia && contact.ResumeDirection(time))
                    resumed.add(contact);
                else removed.add(contact);
            }
        }
        if (removed.size === 0 && resumed.size === 0) return;
        this.Keep(contact => !removed.has(contact));
        for (const contact of removed) this._roster.Forget(contact);
        // A clear never pulls an unrelated waiting source into the row it just removed.
        if (resumed.size > 0)
        {
            const continuing = this._contacts.filter(contact => resumed.has(contact) || this._roster.TrackOf(contact) !== null);
            const evicted = this._roster.Admit(continuing, time);
            if (evicted) this.Keep(contact => !evicted.has(contact));
        }
        this.Publish(time);
    }

    /**
     * An unsteered observation slips when the bearing moves more than one cell per revisit.
     * A LOCK return has already passed the dwell's gate around the predicted track. Its resolution
     * cell separates neighbouring echoes. It does not limit motion across the previous bearing.
     */
    private static Holdable(looks: readonly Look[], own: Kinematics, truth: TruthLookup): readonly Look[]
    {
        let out: Look[] | undefined;
        for (let i = 0; i < looks.length; i++)
        {
            const look = looks[i];
            if (look.Detected && look.Source !== null && look.Channel !== eObservationChannel.FireControl
                && SightingPicture.Slips(look, own, truth(look.Source)))
            {
                out ??= looks.slice();
                out[i] = { ...look, Detected: false, Density: 0, Absorbed: false, Range_km: null, Radial: null, Power: null, Emitter: null, Plot: null };
            }
        }
        return out ?? looks;
    }

    /** Whether the source's bearing turns more than the look's cell in one revisit. */
    private static Slips(look: Look, own: Kinematics, state: Kinematics | undefined): boolean
    {
        if (state === undefined || look.Cell.Revisit_s <= 0) return false;
        const x = state.pos.x - own.pos.x;
        const y = state.pos.y - own.pos.y;
        const r2 = x * x + y * y;
        if (r2 <= 0) return false;
        const rate = Math.abs(x * (state.vel.y - own.vel.y) - y * (state.vel.x - own.vel.x)) / r2;
        return rate * look.Cell.Revisit_s > look.Cell.Bearing_rad;
    }

    /** Each detected look measures its own source's contact. */
    private Measure(looks: readonly Look[], own: Kinematics, truth: TruthLookup, ranged: boolean, held?: Contact | null): void
    {
        for (const look of looks)
        {
            if (look.Source === null || !look.Detected || DetectionChances.IsRanged(look.Sensor) !== ranged) continue;
            const contact = this._bySource.get(look.Source);
            if (contact === undefined) continue;
            const state = truth(look.Source);
            if (ranged && state !== undefined && !contact.RangeFixed)
            {
                const host = this.GateHolder(contact, look, own, state, truth, held);
                if (host) contact.InheritRange(host);
            }
            contact.Measure(look, own, state);
        }
    }

    /**
     * Track splitting: the ranged contact whose gate this look's first range of another source fell
     * in. That source was part of the contact's echo, so its own track starts from that estimate.
     * A LOCK dwell's gate is the locked track's: its range and velocity gate sit on that estimate
     * and take the strongest echo inside (range-gate capture by chaff or a repeater). Any other
     * look's gate is its resolution cell: the contact whose source it cannot tell from `state`'s
     * (separation under one cell, `Resolution.Separation`), the nearest if several.
     */
    private GateHolder(contact: Contact, look: Look, own: Kinematics, state: Kinematics, truth: TruthLookup, held?: Contact | null): Contact | undefined
    {
        if (held !== undefined && look.Channel === eObservationChannel.FireControl)
        {
            return held !== contact && held?.RangeFixed ? held : undefined;
        }
        let best: Contact | undefined;
        let bestSeparation = 1;
        for (const other of this._contacts)
        {
            if (other === contact || !other.RangeFixed) continue;
            const held = truth(other.Source);
            if (held === undefined) continue;
            const separation = Resolution.Separation(look.Cell, own, state, held);
            if (separation < bestSeparation)
            {
                best = other;
                bestSeparation = separation;
            }
        }
        return best;
    }

    /**
     * What a host publishes for its track: the most precise equipment holding a member sets it, and
     * the coarser equipment only adds the members it alone holds. The finest held member is ranked
     * first: a ranged channel's track before a position placed some other way, before a line; the
     * finest cell among the tracks, the narrowest line among the lines. The members its equipment
     * cannot tell from it share its rank: tracks in the same cell, every placed position, lines on
     * the same channel. Their errors and scatter span the track; its state is the host's when the
     * host is among them, else the finest's. The others are attributed to the track without moving
     * or widening it. A contact alone publishes itself.
     */
    private Geometry(contact: Contact, time: number): TrackGeometry | undefined
    {
        const track = this._roster.Members(contact);
        if (track === undefined) return undefined;
        const ranked: TrackRank[] = [];
        for (const member of track) if (member.Status === eTrackStatus.Confirmed) ranked.push(this.Rank(member, time));
        if (ranked.length === 0) return { Lead: contact, Members: [contact], All: track };
        ranked.sort(SightingPicture.Finer);
        const best = ranked[0];
        const members = ranked.filter(rank => SightingPicture.SameTier(rank, best)).map(rank => rank.Contact);
        return { Lead: members.includes(contact) ? contact : members[0], Members: members, All: track };
    }

    /**
     * Rank a current report or a held range by its cell area, a carried position next,
     * and finally a direction by its line error and channel.
     */
    private Rank(contact: Contact, time: number): TrackRank
    {
        const precision = this._resolver.Precision(contact.Source);
        if (contact.Reported || contact.Mode === eTrackMode.Tracking || contact.Mode === eTrackMode.Acquiring)
            return { Contact: contact, Class: 3, Grain: precision?.Area ?? Infinity, Sensor: null };
        if (contact.Position(time) !== null) return { Contact: contact, Class: 2, Grain: 0, Sensor: null };
        return { Contact: contact, Class: 1, Grain: precision?.Line_rad ?? Infinity, Sensor: precision?.LineSensor ?? null };
    }

    /** Orders ranks finest first: the higher class, then the smaller grain. */
    private static Finer(a: TrackRank, b: TrackRank): number
    {
        if (a.Class !== b.Class) return b.Class - a.Class;
        return a.Grain < b.Grain ? -1 : a.Grain > b.Grain ? 1 : 0;
    }

    /** Whether the finest member's equipment cannot tell `rank` from it: a track in the same cell, any placed position, a line on the same channel. */
    private static SameTier(rank: TrackRank, best: TrackRank): boolean
    {
        if (rank.Class !== best.Class) return false;
        if (rank.Class === 3) return rank.Grain === best.Grain;
        return rank.Class === 2 || rank.Sensor === best.Sensor;
    }

    private ContactOf(source: number, time: number): Contact
    {
        let contact = this._bySource.get(source);
        if (contact === undefined)
        {
            contact = new Contact(this._roster.NextReference(), source, this._random, time);
            this._contacts.push(contact);
            this._bySource.set(source, contact);
        }
        return contact;
    }

    /** Publish one row per visible lifetime. Number and selection indexes describe this same pass. */
    private Publish(time: number): void
    {
        // A line joining or leaving a point can change the row without changing the estimate.
        // Transfer its lag only to a newly visible row with the same sole position source.
        let carry: Map<Contact, Track> | undefined;
        for (const previous of this._shown)
        {
            const source = previous.PointSource;
            if (!source) continue;
            const next = this._roster.TrackOf(source);
            if (!next || next === previous || this._byNumber.get(next.Number) === next) continue;
            (carry ??= new Map()).set(source, previous);
        }
        this._records = [];
        this._shown = [];
        this._byNumber.clear();
        this._owners.clear();
        for (const contact of this._contacts)
        {
            this._roster.MapOwners(contact, this._owners);
            const track = this._roster.HostedBy(contact);
            if (!track) continue;
            const geometry = this.Geometry(contact, time);
            track.Sync(contact, geometry, carry?.get(geometry?.Lead ?? contact), this._time);
            this._byNumber.set(track.Number, track);
            this._shown.push(track);
            this._records.push(track.Record);
        }
        this._time = time;
    }

    /** Clearing, expiry and capacity pressure release the same indexes, preserving encounter order. */
    private Keep(keep: (contact: Contact) => boolean): void
    {
        let kept = 0;
        for (const contact of this._contacts)
        {
            if (keep(contact)) this._contacts[kept++] = contact;
            else this.Forget(contact);
        }
        this._contacts.length = kept;
    }

    private Forget(contact: Contact): void
    {
        if (this._bySource.get(contact.Source) === contact)
        {
            this._bySource.delete(contact.Source);
            this._resolver.Forget(contact.Source);
        }
    }
}
