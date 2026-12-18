import { eTrackStatus } from '../enums';
import type { Contact } from './Contact';
import { Track } from './Track';

/** One unresolved lifetime. Members retain any individual tracks they already owned. */
interface Patch
{
    readonly Host: Contact;
    readonly Track: Track;
    readonly Members: readonly Contact[];
    /** A smaller row that remained together while extra points shared its number. */
    readonly Previous?: Patch;
}

/** Number allocation and ownership for a single CMS. Geometry and observation stay with the picture. */
export class TrackRoster
{
    private readonly _capacity: number;
    private readonly _reserved = new Set<number>();
    private _patches = new Map<Contact, Patch>();
    private _nextNumber = 1;
    private _nextReference = 1;

    public constructor(capacity: number)
    {
        if (!Number.isSafeInteger(capacity) || capacity < 1) throw new RangeError('Invalid CMS contact capacity');
        this._capacity = capacity;
    }

    public NextReference(): number
    {
        return this._nextReference++;
    }

    public SetReservations(numbers: ReadonlySet<number>): void
    {
        if (numbers.size === 0 && this._reserved.size === 0) return;
        this._reserved.clear();
        for (const number of numbers) this._reserved.add(number);
    }

    /** All members read the same public row, even members without a number of their own. */
    public TrackOf(contact: Contact): Track | null
    {
        const patch = this._patches.get(contact);
        if (patch) return patch.Track.Number ? patch.Track : null;
        return contact.Number ? contact.Track : null;
    }

    /** The visible row this contact publishes: its own, or its group's at the group's host. */
    public HostedBy(contact: Contact): Track | null
    {
        const patch = this._patches.get(contact);
        if (!patch) return contact.Number ? contact.Track : null;
        return patch.Track.Number && patch.Host === contact ? patch.Track : null;
    }

    /**
     * While a group shows, a member's own number and every smaller group it grew from point at the
     * group's reference, so a selection made on them follows the shared row until the group splits.
     */
    public MapOwners(contact: Contact, owners: Map<number, number>): void
    {
        const patch = this._patches.get(contact);
        if (!patch || !patch.Track.Number) return;
        const reference = patch.Track.Record.reference;
        if (contact.Number) owners.set(contact.Reference, reference);
        if (patch.Host !== contact) return;
        for (let group = patch.Previous; group; group = group.Previous)
            owners.set(group.Track.Record.reference, reference);
    }

    public Members(contact: Contact): readonly Contact[] | undefined
    {
        return this._patches.get(contact)?.Members;
    }

    /** A full roster defers numbering. Each pass still belongs to its current group or individual. */
    public Contribute(contact: Contact): void
    {
        const patch = this._patches.get(contact);
        contact.Contribute(patch?.Track ?? contact.OpenTrack(), !patch || patch.Host === contact);
    }

    /** An expanded group borrows the number while its own claims stay on a separate history. */
    public Assemble(groups: readonly (readonly number[])[], sources: ReadonlyMap<number, Contact>, time: number): void
    {
        if (groups.length === 0)
        {
            this._patches.clear();
            return;
        }
        const next = new Map<Contact, Patch>();
        for (const keys of groups)
        {
            const members: Contact[] = [];
            for (const key of keys)
            {
                const contact = sources.get(key);
                if (contact?.Confirmed) members.push(contact);
            }
            if (members.length < 2) continue;
            const host = this.Host(members);
            const prior = this.Continuing(host, members);
            const patch = prior?.Members.length === members.length ? prior : this.Expand(host, members, prior, time);
            for (const member of members) next.set(member, patch);
        }
        this._patches = next;
    }

    /** The expanded group borrows a number and retains the smaller group until a genuine split. */
    private Expand(host: Contact, members: Contact[], prior: Patch | undefined, time: number): Patch
    {
        const previous = prior?.Track.Number ? prior : undefined;
        const lender = previous?.Track ?? (host.Number ? host.Track : null);
        // A group consumes a reference only when it can publish, including on a borrowed number.
        const track = new Track(null, host.Source, time);
        if (lender)
        {
            track.Assign(lender.Number, this.NextReference());
            const calls = lender.Record.calls ?? (host.Number ? host.Track?.Record.calls : undefined);
            if (calls) track.Record.calls = calls.Fork();
        }
        return { Host: host, Members: members, Track: track, Previous: previous };
    }

    /** Only a previously observed group whose entire membership survived may resume. */
    private Continuing(host: Contact, members: readonly Contact[]): Patch | undefined
    {
        let prior = this._patches.get(host);
        if (prior?.Host !== host) return undefined;
        while (prior && !prior.Members.every(member => members.includes(member))) prior = prior.Previous;
        return prior;
    }

    /** Prefer a reserved number among live contacts, then the oldest owner, then the first seen. */
    private Host(members: readonly Contact[]): Contact
    {
        let host = members[0];
        let best = Infinity;
        let number = Infinity;
        for (const member of members)
        {
            const owned = member.Number || this.Continuing(member, members)?.Track.Number || Infinity;
            const priority = (member.Status === eTrackStatus.Lost ? 2 : 0) + (this._reserved.has(owned) ? 0 : 1);
            if (priority < best || priority === best && (owned < number || owned === number && member.Reference < host.Reference))
            {
                host = member;
                number = owned;
                best = priority;
            }
        }
        return host;
    }

    /** An anonymous patch pays through its host. A borrowed number already has an owner. */
    private static UsesSlot(contact: Contact, patch?: Patch): boolean
    {
        return contact.Number > 0 || patch?.Host === contact && patch.Track.Number > 0;
    }

    /** ENG reads this on demand, including immediately after a manual clear. */
    public OccupiedSlots(contacts: readonly Contact[]): number
    {
        let used = 0;
        for (const contact of contacts)
            if (TrackRoster.UsesSlot(contact, this._patches.get(contact))) used++;
        return used;
    }

    /**
     * Each individual number costs one slot, including a hidden one. An anonymous patch needs
     * just one number. Only a live return or a new report can displace an unreserved memory.
     */
    public Admit(contacts: readonly Contact[], time: number, locked?: Contact): ReadonlySet<Contact> | undefined
    {
        let held = 0;
        const waiting: Contact[] = [];
        for (const contact of contacts)
        {
            const patch = this._patches.get(contact);
            if (TrackRoster.UsesSlot(contact, patch)) held++;
            else if ((!patch || patch.Host === contact) && contact.Confirmed && contact.Status !== eTrackStatus.Lost) waiting.push(contact);
        }
        if (waiting.length === 0) return;
        let evicted: Set<Contact> | undefined;
        if (held + waiting.length > this._capacity)
        {
            const fresh = (contact: Contact): boolean => contact.Status === eTrackStatus.Confirmed
                || contact.LastUpdate === time || contact.CreatedAt === time;
            const priority = locked && (this._patches.get(locked)?.Host ?? locked);
            waiting.sort((a, b) => Number(fresh(b)) - Number(fresh(a)) || Number(b === priority) - Number(a === priority));
            const needed = waiting.filter(fresh).length;
            if (held + needed > this._capacity)
            {
                const spare = contacts.filter(contact => this.CanRelease(contact));
                spare.sort((a, b) => Number(b.Status === eTrackStatus.Lost) - Number(a.Status === eTrackStatus.Lost)
                    || a.LastUpdate - b.LastUpdate || a.Reference - b.Reference);
                for (const host of spare)
                {
                    if (held + needed <= this._capacity) break;
                    evicted ??= new Set();
                    for (const member of this.Members(host) ?? [host])
                    {
                        if (member === host || member.Number > 0) held--;
                        evicted.add(member);
                        this._patches.delete(member);
                    }
                }
            }
        }
        for (const contact of waiting)
        {
            if (held >= this._capacity) break;
            const patch = this._patches.get(contact);
            if (patch) patch.Track.Assign(this._nextNumber++, this.NextReference());
            else contact.OpenTrack().Assign(this._nextNumber++);
            held++;
        }
        return evicted;
    }

    /** Clearing a shared row releases every membership, including unnumbered members. */
    public Forget(contact: Contact): void
    {
        const patch = this._patches.get(contact);
        if (patch) for (const member of patch.Members) this._patches.delete(member);
    }

    private CanRelease(host: Contact): boolean
    {
        const track = this.HostedBy(host);
        if (!track || this._reserved.has(track.Number)) return false;
        const members = this.Members(host);
        if (!members) return host.Status !== eTrackStatus.Confirmed;
        return members.every(member => member.Status !== eTrackStatus.Confirmed && !this._reserved.has(member.Number));
    }
}
