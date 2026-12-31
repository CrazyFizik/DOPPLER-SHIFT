import type { IDefenceContact } from './DefencePicture';
import { TrackProjection } from '../../ship/TrackProjection';
import type { TrackView } from '../../ship/view';
import { ContactQueries } from './ContactQueries';
import type { IContactPicture } from './IContactPicture';

export type PublishedTrack = Readonly<TrackView & {
    readonly reference: number;
    readonly observedAt: number;
    readonly rangedAt: number;
}>;

export interface IPublication
{
    readonly defence: readonly IDefenceContact[];
    readonly owner: number;
    readonly time: number;
    readonly available: boolean;
    readonly lock: number | null;
    readonly supported: boolean;
    /** The row whose echo the fire-control beam rides. */
    readonly echo: number | null;
    readonly searchOn: boolean;
    readonly launchReferences: readonly number[];
    readonly CanHold: (number: number) => boolean;
}

/** A detached observer-local publication. It holds no source association or writable receiver. */
export class TacticalPicture
{
    private readonly _defence: readonly IDefenceContact[];
    private readonly _tracks: readonly PublishedTrack[];
    private readonly _owners: ReadonlyMap<number, number>;
    private readonly _owner: number;
    private readonly _time: number;
    private readonly _available: boolean;
    private readonly _lock: number | null;
    private readonly _supportedTarget: PublishedTrack | null;
    private readonly _echo: number | null;

    public constructor(contacts: Pick<IContactPicture, 'BearingOwners' | 'BridgeRecords'>, publication: IPublication)
    {
        this._defence = publication.defence;
        this._owner = publication.owner;
        this._time = publication.time;
        this._available = publication.available;
        this._lock = publication.lock;
        this._echo = publication.echo;
        this._owners = new Map(publication.available ? contacts.BearingOwners : undefined);
        const visible = publication.available ? contacts.BridgeRecords : [];
        this._tracks = Object.freeze(visible.map(track =>
        {
            const row = TrackProjection.Create(track, publication.time, {
                eligible: publication.CanHold(track.number),
                hostileAction: publication.launchReferences.includes(track.reference),
                searchOn: publication.searchOn,
            });
            if (row.pos) Object.freeze(row.pos);
            Object.freeze(row.vel);
            Object.freeze(row.origin);
            Object.freeze(row.sources);
            if (row.iff) Object.freeze(row.iff);
            if (row.lastIff) Object.freeze(row.lastIff);
            if (row.claim)
            {
                Object.freeze(row.claim.reply);
                Object.freeze(row.claim);
            }
            if (row.hull) Object.freeze(row.hull);
            if (row.clues) Object.freeze(row.clues);
            if (row.activeEmitters) Object.freeze(row.activeEmitters);
            if (row.emitters)
            {
                for (const emitter of row.emitters) Object.freeze(emitter);
                Object.freeze(row.emitters);
            }
            return Object.freeze(row);
        }));
        const target = publication.supported && this._lock !== null ? this.Resolve(this._lock) : undefined;
        this._supportedTarget = target?.fireControlEligible ? target : null;
        Object.freeze(this);
    }

    public get Owner(): number { return this._owner; }
    public get Time(): number { return this._time; }
    public get Available(): boolean { return this._available; }
    public get Lock(): number | null { return this._lock; }
    public get SupportedTarget(): PublishedTrack | null { return this._supportedTarget; }
    /** For the semi-active rounds alone: the bridge is not told where the beam has gone. */
    public get Echo(): number | null { return this._echo; }
    public get DefenceContacts(): readonly IDefenceContact[] { return this._defence; }
    public get PreliminaryPlots(): readonly IDefenceContact[] { return this._defence.filter(plot => plot.number === null); }
    public get Tracks(): readonly PublishedTrack[] { return this._tracks; }

    public CopyOwners(): ReadonlyMap<number, number> { return new Map(this._owners); }

    /** A number borrowed by a group does not automatically carry its previous lifetime. */
    public Resolve(number: number, reference?: number): PublishedTrack | undefined
    {
        const row = this._tracks.find(track => track.number === number);
        return reference === undefined || ContactQueries.DisplayedReference(reference, this._owners) === row?.reference ? row : undefined;
    }
}
