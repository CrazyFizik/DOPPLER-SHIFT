import { inspectableTrack, type ContactSelection } from '../../game/contactSelection';
import { contactIdentity } from '../../game/contactIdentity';
import { CONTACT_COLORS, ContactSymbol } from '../../game/ContactSymbol';
import { eAssessment, eCategory, eStandardIdentity, eTrackMode, eTrackStatus } from '../../sim/sensors/enums';
import type { ShipView, TrackView } from '../../sim/ship/view';
import { angleOf, length, sub, toBearingDeg } from '../../sim/vec';
import { ContactReadout } from '../ContactReadout';
import { eBridgeStation } from '../enums';

export interface IContactRow
{
    readonly selection: NonNullable<ContactSelection>;
    readonly cells: readonly string[];
    readonly color: string;
    readonly group: number;
    readonly identification: string;
    readonly identityConflict?: boolean;
    readonly mode?: eTrackMode;
    /** VE hides a known rock, debris or decoy unless fire control is tracking it. */
    readonly inert?: boolean;
}

/**
 * The contact list. Sensor tracks and own datalinks share it. Rows stand by group and inside it by number, the
 * order of discovery. Never sort by a measured value: at ×60 it changes several times a second and the row under
 * the pointer runs away.
 */
export class ContactRows
{
    /** Own rounds, hostile, unknown, neutral, friendly, lost. */
    private static readonly OwnRounds = 0;
    private static readonly Lost = 5;
    private static readonly Group: Readonly<Record<eStandardIdentity, number>> = {
        [eStandardIdentity.Hostile]: 1, [eStandardIdentity.Suspect]: 1,
        [eStandardIdentity.Unknown]: 2, [eStandardIdentity.Pending]: 2,
        [eStandardIdentity.Neutral]: 3,
        [eStandardIdentity.AssumedFriend]: 4, [eStandardIdentity.Friend]: 4,
    };
    /** ? first plot, ~ bearings only (PSV), ° virtual (DR, DATUM), × lost. */
    private static readonly StatusMark: Readonly<Record<eTrackStatus, string>> = {
        [eTrackStatus.Tentative]: '?', [eTrackStatus.Confirmed]: ' ', [eTrackStatus.Coasting]: '~', [eTrackStatus.Lost]: '×',
    };
    private static readonly Kilometres = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

    private constructor() {}

    /** `vesselsOnly` (VE) also hides lost contacts, except the selected one. A decoy that takes the LOCK stays visible. */
    public static Read(view: ShipView, station: eBridgeStation = eBridgeStation.Weapon, vesselsOnly = false,
        selected: ContactSelection = null): IContactRow[]
    {
        const nav = station === eBridgeStation.Navigation;
        const rows = view.tracks.filter(track => ContactRows.Shown(view, track, vesselsOnly, selected)).map(track => ContactRows.Track(view, track, nav));
        for (const round of view.torpedoes) rows.push(ContactRows.Round(view, round, nav));
        return rows.sort((a, b) => a.group - b.group || a.selection.number - b.selection.number);
    }

    private static Shown(view: ShipView, track: TrackView, vesselsOnly: boolean, selected: ContactSelection): boolean
    {
        if (!inspectableTrack(track)) return false;
        if (!vesselsOnly || track.number === view.lock || selected?.kind === 'track' && selected.number === track.number) return true;
        return (!track.inert || track.wreck === true) && track.status !== eTrackStatus.Lost;
    }

    /** The heading of the list: how many contacts it shows and how many are lost. */
    public static Count(view: ShipView, rows: readonly IContactRow[]): string
    {
        const lost = view.tracks.filter(track => inspectableTrack(track) && track.status === eTrackStatus.Lost).length;
        const shown = rows.filter(row => row.group !== ContactRows.Lost).length;
        return lost ? `${shown} LOST ${lost}` : String(shown);
    }

    /** What CLR would forget: contacts that no sensor holds and wrecks. */
    public static Ghosts(view: ShipView): number
    {
        return view.tracks.filter(track => track.pos !== null && track.status === eTrackStatus.Coasting || track.assessment === eAssessment.Kia).length;
    }

    private static Track(view: ShipView, track: TrackView, nav: boolean): IContactRow
    {
        const reading = new ContactReadout(track, view.own.pos);
        const symbol = new ContactSymbol(track, view.identity.side);
        const mark = track.mode === eTrackMode.Passive ? '~' : track.mode === eTrackMode.DeadReckoning || track.mode === eTrackMode.Datum ? '°'
            : ContactRows.StatusMark[track.status];
        const number = `T${String(track.number).padStart(2, '0')}${track.hostileAction ? mark.trim() + '!' : mark}`;
        const radial = track.radialEstimated && reading.Radial !== '—' ? '~' + reading.Radial : reading.Radial;
        const range = track.mode === eTrackMode.Datum ? 'DATUM' : reading.Range;
        const named = contactIdentity(track);
        // A world object's role alone is no identification by this observer.
        const kind = track.categorySure && track.category === eCategory.Vessel ? 'SHIP'
            : track.category === eCategory.Ordnance ? track.categorySure ? 'TORP' : 'TORP?' : track.inert ? track.category : undefined;
        const identity = named?.compact ?? kind ?? (track.iff === undefined ? '—' : 'UNK');
        const evidence = named?.description ?? kind ?? `No IFF identification / ${identity}`;
        const id = symbol.Affiliation === eStandardIdentity.Unknown ? identity : symbol.Mark + identity;
        return {
            selection: { kind: 'track', number: track.number, reference: track.reference },
            group: track.status === eTrackStatus.Lost ? ContactRows.Lost : ContactRows.Group[symbol.Affiliation],
            color: symbol.Color, mode: track.mode, inert: track.inert,
            identification: `${evidence} / ${symbol.Iff}${track.hostileAction ? ' / ICW' : ''}`,
            identityConflict: named?.conflict ?? false,
            cells: nav ? [number, id, reading.Bearing, range] : [number, reading.Bearing, range, radial, id],
        };
    }

    private static Round(view: ShipView, round: ShipView['torpedoes'][number], nav: boolean): IContactRow
    {
        const offset = sub(round.pos, view.own.pos);
        const range = length(offset);
        const velocity = sub(round.vel, view.own.vel);
        const radial = range > 0 ? (offset.x * velocity.x + offset.y * velocity.y) / range : 0;
        const number = `W${String(round.launchNumber).padStart(2, '0')}`;
        const distance = ContactRows.Kilometres.format(range);
        const bearing = `${String(Math.round(toBearingDeg(angleOf(offset))) % 360).padStart(3, '0')}°`;
        return {
            selection: { kind: 'ownTorpedo', number: round.launchNumber }, group: ContactRows.OwnRounds, color: CONTACT_COLORS.OwnTorpedo,
            identification: `Own torpedo ${number} / ΔV ${ContactReadout.Drive(round)}`,
            cells: nav ? [number, 'OWN', bearing, distance]
                : [number, bearing, distance, `${radial < 0 ? '−' : '+'}${Math.abs(radial).toFixed(2)}`, 'OWN'],
        };
    }
}
