import { CmsTuning } from '../units/CmsTuning';
import type { Vec2 } from '../../vec';
import { eAssessment, eCategory, eObservationChannel, eTrackStatus } from '../enums';
import type { IObservation, MissReceiver } from '../Observation';
import { ObservationBuffer } from '../ObservationBuffer';
import { ContactCalls } from '../picture/ContactCalls';
import { ContactQueries } from '../picture/ContactQueries';
import type { BridgeContact, ContactRecord } from '../picture/ContactRecord';
import type { ICmsPicture, ICmsTrack } from '../picture/ICmsPicture';
import type { IKinematics, INetReport, TruthLookup } from '../picture/IContactPicture';
import { Contact } from './Contact';
import type { ContactPublisher } from './ContactPublisher';
import { MotionEstimate } from './MotionEstimate';
import { ContactMasking } from './ContactMasking';

/** The active observations of one ship. Resolve cells first, then update and publish only their owners. */
export class ContactPicture implements ICmsPicture
{
    private readonly _bySource = new Map<number, Contact>();
    private readonly _byNumber = new Map<number, Contact>();
    private readonly _owners = new Map<number, number>();
    private _contacts: Contact[] = [];
    private readonly _memory = new Map<number, { Row: ContactPublisher; Phase: number }>();
    private _rows: ICmsTrack[] = [];
    private _records: ContactRecord[] = [];
    private _preliminary: ICmsTrack[] = [];
    /** Transmission time of the last message taken from each sender. It outlives a contact the captain clears. */
    private readonly _sent = new Map<number, number>();
    private _reserved: ReadonlySet<number> = new Set();
    private _nextNumber = 1;
    private _nextReference = 1;
    private _time: number | null = null;

    public constructor(private readonly _random: () => number, private readonly _capacity: number)
    {
        if (!Number.isSafeInteger(_capacity) || _capacity < 1) throw new RangeError('Invalid CMS contact capacity');
    }

    public get Contacts(): readonly Contact[] { return this._contacts; }
    public get Tracks(): readonly ICmsTrack[] { return this._rows; }
    public get Preliminary(): readonly ICmsTrack[] { return this._preliminary; }
    public get Records(): readonly ContactRecord[] { return this._records; }
    public get BridgeRecords(): readonly BridgeContact[] { return this.Records; }
    public get BearingOwners(): ReadonlyMap<number, number> { return this._owners; }

    public get OccupiedSlots(): number
    {
        return this._contacts.reduce((sum, contact) => sum + Number(contact.Publisher.Number > 0), 0);
    }

    public RecordByNumber(number: number): ContactRecord | undefined
    {
        return this._byNumber.get(number)?.Publisher.Record;
    }

    public RecordByKey(source: number): ContactRecord | undefined
    {
        const contact = this._bySource.get(source)?.Visible;
        return contact?.Publisher.Number ? contact.Publisher.Record : undefined;
    }

    public OnBearing(origin: Vec2, bearing: number, err: number, time: number, accept: (record: ContactRecord) => boolean = () => true): ContactRecord[]
    {
        return this.Records.filter(record =>
        {
            if (record.status === eTrackStatus.Lost || !accept(record)) return false;
            const predicted = ContactQueries.PredictedBearing(record, origin, time);
            return ContactQueries.Matches(bearing, err, predicted.bearing, predicted.sigma);
        });
    }

    /** Match a flash drawn on this bridge. Two contacts it could belong to leave it unassigned. */
    public AssessBlast(origin: Vec2, pos: Vec2, time: number, bearing: number, error: number, source: number): number | undefined
    {
        let candidate: ContactRecord | undefined;
        for (const row of this.Records)
        {
            if (row.status === eTrackStatus.Lost || row.status === eTrackStatus.Tentative || row.assessment === eAssessment.Kia) continue;
            if (row.categorySure && row.category !== eCategory.Vessel && !row.wreck) continue;
            const matches = row.pos === null ? ContactQueries.Matches(bearing, error, row.bearing, row.gateError) : ContactQueries.InGate(row, origin, pos, time);
            if (!matches) continue;
            if (candidate !== undefined || row.unresolvedBearing) return undefined;
            candidate = row;
        }
        // The referee can refuse an unrelated flash. It cannot choose between matches.
        if (candidate === undefined || candidate.nContacts > 1 || this.RecordByKey(source) !== candidate) return undefined;
        candidate.assessment = eAssessment.Kia;
        return candidate.number;
    }

    public CallsFor(row: BridgeContact): ContactCalls
    {
        const owner = this.RecordByNumber(row.number);
        if (owner === undefined) throw new Error('A published row requires an announcement owner');
        return owner.calls ??= new ContactCalls();
    }

    public SetReservations(numbers: ReadonlySet<number>): void
    {
        this._reserved = numbers;
    }

    /** A miss matters only to a contact that the set has detected before. */
    public readonly Miss: MissReceiver = (channel, source, time, chance, revisit) =>
    {
        if (this._time !== null && time < this._time) return;
        this._bySource.get(source)?.Miss(channel, time, revisit, chance);
    };

    public Integrate(incoming: readonly IObservation[], time: number, own: IKinematics, truth: TruthLookup, reports: readonly INetReport[] = [],
        lock: number | null = null): number | null
    {
        // A second receiver may deliver a different observation at the same epoch.
        if (this._time !== null && time < this._time) return lock;
        this.PrepareRoster(time, own);
        const looks = ObservationBuffer.InCaptureOrder(incoming, time);
        const held = lock === null ? undefined : this._byNumber.get(lock);
        const directed = this.Observe(looks, time, own, held);
        this.ApplyReports(looks, time, own, truth, reports);
        this.Keep(c => !c.Dropped);
        ContactMasking.CoverLines(this._contacts);
        const follows = this.Follow(held, directed);
        this.Admit(follows);
        this.Publish(time);
        // An unused receiver may be bound before the first observation epoch.
        if (this._contacts.length || this._time !== null) this._time = time;
        return follows === undefined || follows.Publisher.Number === 0 ? null : follows.Publisher.Number;
    }

    private PrepareRoster(time: number, own: IKinematics): void
    {
        if (this._memory.size)
        {
            // Expire identities before admitting the very first echo after a restart.
            for (const [source, { Row: row, Phase: phase }] of this._memory)
            {
                const record = row.Record;
                if (time - record.lostAt! >= CmsTuning.Retention_s) continue;
                this.Add(new Contact(record.reference, source, record.createdAt, new MotionEstimate(time, own, phase), row));
            }
            this._memory.clear();
        }
        // Retire the number before resolving a return, even if it completes a tentative run.
        if (this._contacts.some(contact => contact.Expired(time)))
        {
            const previous = this._contacts;
            this.Keep(contact => !contact.Expired(time));
            for (const contact of previous)
            {
                if (!contact.Expired(time)) continue;
                this._byNumber.delete(contact.Publisher.Number);
                const next = contact.Pending(this._nextReference, time);
                if (!next) continue;
                this._nextReference++;
                this.Add(next);
            }
        }
    }

    /** Each receiver has already resolved its cells. Only the lead owns a detection.
     * A covered neighbour keeps its own forecast and can still hear other receivers. */
    private Observe(incoming: readonly IObservation[], time: number, own: IKinematics, held?: Contact): Contact | undefined
    {
        for (const contact of this._contacts) contact.Advance(time, own);
        let directed: Contact | undefined;
        for (const look of incoming)
        {
            if (look.Source === null) continue;
            if (!look.Detected)
            {
                this.Miss(look.Channel, look.Source, time, look.Chance, look.Cell.Revisit_s);
                const existing = look.Plot ? this._bySource.get(look.Source) : undefined;
                if (existing?.Confirmed && existing.LostAt === null) existing.Publisher.Glimpse(look);
                continue;
            }
            if (!(look.Chance > 0 && look.Chance <= 1 && look.Cell.Revisit_s > 0 && Number.isFinite(look.Cell.Revisit_s))) continue;
            const contact = this.ContactOf(look.Source, time, own);
            if (contact.Detect(look) && held && look.Channel === eObservationChannel.FireControl) directed = contact;
        }
        for (const contact of this._contacts)
        {
            // A single beam cannot maintain a second hold on its previous echo.
            if (contact.Publisher.Number && contact !== (directed ?? held) && contact.Holds.get(eObservationChannel.FireControl)?.Engaged)
                contact.Release(eObservationChannel.FireControl);
            contact.Observe();
        }
        return directed;
    }

    private ApplyReports(incoming: readonly IObservation[], time: number, own: IKinematics, truth: TruthLookup, reports: readonly INetReport[]): void
    {
        // A reply was sent before the bearing that delivered it, so its place replaces that of this pass.
        for (const look of incoming)
        {
            // A message is read once it is more likely than not to have come through.
            if (look.Source === null || !ContactMasking.IsReport(look) || look.Chance < 0.5) continue;
            const reply = truth(look.Source)?.reply;
            if (reply !== undefined && reply.Time <= time) this._bySource.get(look.Source)?.Report(reply);
        }
        for (const { Source, Report } of reports)
        {
            if (!Number.isFinite(Report.Time) || Report.Time > time || time - Report.Time > ContactQueries.MemoryDuration) continue;
            // The terminal keeps the last message of every sender. The same one cannot bring a cleared contact back.
            if (Report.Time <= (this._sent.get(Source) ?? -Infinity)) continue;
            this._sent.set(Source, Report.Time);
            this.ContactOf(Source, time, own).Report(Report);
        }
    }

    public Release(channel: eObservationChannel): void
    {
        for (const contact of this._contacts) contact.Release(channel);
    }

    /** An outage ends tracking. Keep only the identities that once had their own numbers. */
    public Suspend(time: number): void
    {
        if (!this._contacts.length) return;
        for (const contact of this._contacts)
        {
            if (!contact.Confirmed || !contact.Publisher.Number) continue;
            contact.Publisher.Suspend(contact.LostAt ?? time);
            this._memory.set(contact.Source, { Row: contact.Publisher, Phase: contact.Estimate.Offset.Phase });
        }
        this.Keep(() => false);
        this.Index();
    }

    public ClearStale(keep: (record: ContactRecord) => boolean): void
    {
        this.Retain(keep, true);
    }

    public Retain(keep: (record: ContactRecord) => boolean, allowDirection = false): void
    {
        const cleared = new Set<Contact>();
        for (const contact of this._contacts)
        {
            if (contact.MaskedBy !== null || contact.Publisher.Number === 0 || keep(contact.Publisher.Record)) continue;
            if (allowDirection && contact.Publisher.Record.assessment !== eAssessment.Kia && contact.ForgetPlace()) continue;
            cleared.add(contact);
        }
        this.Keep(contact => !cleared.has(contact) && !(contact.MaskedBy !== null && cleared.has(contact.MaskedBy)));
        this.Publish(this._time ?? 0);
    }

    public Clone(random: () => number): ContactPicture
    {
        const copy = new ContactPicture(random, this._capacity);
        const twins = new Map<Contact, Contact>();
        const presences = new WeakMap<object, ContactCalls>();
        for (const contact of this._contacts) twins.set(contact, contact.Clone(presences));
        for (const [contact, twin] of twins) twin.MaskedBy = contact.MaskedBy === null ? null : twins.get(contact.MaskedBy) ?? null;
        for (const contact of twins.values()) copy.Add(contact);
        for (const [source, file] of this._memory) copy._memory.set(source, { Row: file.Row.Clone(presences), Phase: file.Phase });
        for (const [source, time] of this._sent) copy._sent.set(source, time);
        copy._reserved = new Set(this._reserved);
        copy._nextNumber = this._nextNumber;
        copy._nextReference = this._nextReference;
        copy._time = this._time;
        copy.Index();
        return copy;
    }

    private Add(contact: Contact): void
    {
        this._contacts.push(contact);
        this._bySource.set(contact.Source, contact);
    }

    private ContactOf(source: number, time: number, own: IKinematics): Contact
    {
        let contact = this._bySource.get(source);
        if (contact !== undefined) return contact;
        const offset = 2 * Math.PI * this._random();
        contact = new Contact(this._nextReference++, source, time, new MotionEstimate(time, own, offset));
        this.Add(contact);
        return contact;
    }

    /** The beam follows the energy: the echo of this dwell, or else the contact it held. */
    private Follow(held: Contact | undefined, directed: Contact | undefined): Contact | undefined
    {
        if (held === undefined) return undefined;
        const original = this._bySource.get(held.Source)?.Visible;
        const next = directed?.Visible;
        return next?.Confirmed && this._bySource.get(next.Source) === next ? next : original;
    }

    /** Give a number to every contact in sight. A full CMS makes room from what nobody holds. */
    private Admit(priority: Contact | undefined): void
    {
        let waiting: Contact[] | undefined;
        for (const c of this._contacts)
            if (c.Confirmed && c.LostAt === null && c.MaskedBy === null && !c.Publisher.Number) (waiting ??= []).push(c);
        if (!waiting) return;
        const fresh = (c: Contact): boolean => c.Status === eTrackStatus.Confirmed || c.LastUpdate === c.Time;
        waiting.sort((a, b) => Number(fresh(b)) - Number(fresh(a)) || Number(b === priority) - Number(a === priority));
        let used = this.OccupiedSlots;
        if (used + waiting.length > this._capacity)
        {
            const needed = waiting.filter(fresh).length;
            const spare = this._contacts.filter(c => c !== priority && c.CanEvict(this._reserved));
            spare.sort((a, b) => Number(b.LostAt !== null) - Number(a.LostAt !== null)
                || (a.LostAt ?? a.LastUpdate) - (b.LostAt ?? b.LastUpdate) || a.Reference - b.Reference);
            const evicted = new Set<Contact>();
            for (const contact of spare)
            {
                if (used + needed <= this._capacity) break;
                used--;
                evicted.add(contact);
            }
            if (evicted.size) this.Keep(c => !evicted.has(c));
        }
        for (const contact of waiting)
        {
            if (used >= this._capacity) break;
            contact.Publisher.Assign(this._nextNumber++);
            used++;
        }
    }

    private Keep(keep: (contact: Contact) => boolean): void
    {
        if (this._contacts.every(keep)) return;
        const kept = this._contacts.filter(keep);
        this._bySource.clear();
        this._contacts = kept;
        for (const contact of kept) this._bySource.set(contact.Source, contact);
        for (const contact of kept) if (contact.MaskedBy !== null && this._bySource.get(contact.MaskedBy.Source) !== contact.MaskedBy) contact.MaskedBy = null;
    }

    private Publish(time: number): void
    {
        for (const contact of this._contacts) if (!contact.MaskedBy) contact.Publisher.Publish(contact, time);
        for (const line of this._contacts)
        {
            if (line.MaskedBy && !line.MaskedBy.Ranged) line.MaskedBy.Publisher.Record.unresolvedBearing = true;
        }
        this.Index();
    }

    private Index(): void
    {
        this._rows = [];
        this._records = [];
        this._preliminary = [];
        this._byNumber.clear();
        this._owners.clear();
        for (const contact of this._contacts)
        {
            if (contact.MaskedBy !== null) this._owners.set(contact.Reference, contact.MaskedBy.Reference);
            else if (contact.Publisher.Number === 0) this._preliminary.push(contact.Publisher);
            else
            {
                this._rows.push(contact.Publisher);
                this._records.push(contact.Publisher.Record);
                this._byNumber.set(contact.Publisher.Number, contact);
            }
        }
    }
}
