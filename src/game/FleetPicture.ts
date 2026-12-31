import { eCategory, eStandardIdentity, eTrackMode, eTrackStatus } from '../sim/sensors/enums';
import { ContactAffiliation } from '../sim/sensors/picture/ContactAffiliation';
import { CmsTuning } from '../sim/sensors/units/CmsTuning';
import type { ShipView, TrackView } from '../sim/ship/view';
import type { Vec2 } from '../sim/vec';
import type { Observation } from './ceres/CeresCommand';
import { CERES } from './ceres/tuning';

/** A place on the chart where only other ships have seen enemies. */
export interface IFleetMark
{
    readonly At: Vec2;
    readonly Radius_km: number;
    /** Pennants of the ships that called. */
    readonly Callers: readonly string[];
    /** How many enemies the caller with the longest list has there. */
    readonly Count: number;
    /** When the newest of these places was called, s. */
    readonly Time: number;
}

interface IArea
{
    At: Vec2;
    Radius: number;
}

/** One enemy as one ship calls it. */
interface ICall
{
    readonly Report: Observation;
    /** When the ship called that it had lost the enemy, s. */
    Ended: number | null;
    /** The contact of ours that is the same enemy, and the contacts already compared with this report. */
    Own: number | null;
    readonly Compared: Set<number>;
    readonly Area: IArea;
}

type OwnContact = TrackView & { readonly pos: Vec2; readonly reference: number };

/**
 * Enemies that only the rest of the fleet has seen, as places that stand still. A place is a circle that holds the
 * enemy until the next report is due, so later reports inside it change nothing, and the circle moves only for a
 * report from outside or for a better one. A ship that loses the enemy leaves the circle where it is: somebody has to
 * go there and look.
 *
 * Every ship numbers its contacts for itself, so a report is tied to a contact of ours by its place, in the moment when
 * both are there for the first time. While we hold that contact, the chart shows only the contact.
 */
export class FleetPicture
{
    private readonly _calls = new Map<string, ICall>();
    /** The time of the last word read about each enemy, also of those that are closed. */
    private readonly _read = new Map<string, number>();

    /** The error of the reported place and the way an enemy can go before the next report, km. */
    public static Reach_km(report: Observation): number
    {
        return CmsTuning.ErrorSigmas * report.Error + report.Cruise_kms * CERES.reportInterval;
    }

    /** Call it on every frame, also away from the chart. A report missing from the list is no news, not a lost enemy. */
    public Update(view: Pick<ShipView, 'tracks' | 'identity'> & { readonly own: { readonly pos: Vec2 } }, reports: readonly Observation[], time: number): readonly IFleetMark[]
    {
        for (const report of [...reports].sort((a, b) => a.Time - b.Time)) this.Read(report);
        const held = view.tracks.filter((track): track is OwnContact => FleetPicture.MayBeEnemy(view, track));
        const references = new Set(held.map(track => track.reference));
        for (const ship of new Set([...this._calls.values()].map(call => call.Report.Source)))
            FleetPicture.Match([...this._calls.values()].filter(call => call.Report.Source === ship), held, references, time);
        for (const [key, call] of this._calls)
        {
            for (const reference of references) call.Compared.add(reference);
            if (FleetPicture.Done(call, view.own.pos, time)) this._calls.delete(key);
        }
        return this.Marks([...this._calls.values()].filter(call => !FleetPicture.Held(call, references)));
    }

    private Read(report: Observation): void
    {
        const key = report.Source + '/' + report.Track;
        const known = this._calls.get(key);
        if (report.Time <= (this._read.get(key) ?? -Infinity)) return;
        this._read.set(key, report.Time);
        if (report.Lost)
        {
            if (known) known.Ended ??= report.Time;
            return;
        }
        this._calls.set(key, { Report: report, Ended: null, Own: null, Compared: new Set(), Area: this.Place(report, known) });
    }

    /** Stay where the enemy was as long as the report allows it. */
    private Place(report: Observation, known: ICall | undefined): IArea
    {
        const reach = FleetPicture.Reach_km(report);
        const others = [...this._calls.values()].filter(call => call !== known);
        const areas = [...new Set([...known ? [known.Area] : [], ...others.map(call => call.Area)])];
        // A rough report from outside does not prove that the enemy has left.
        const rough = CmsTuning.ErrorSigmas * report.Error;
        const area = areas.find(place => FleetPicture.Distance(place.At, report.Point) <= place.Radius + rough);
        if (!area) return { At: { ...report.Point }, Radius: reach };
        // A circle that lies wholly within the old one is a better place for the same enemies.
        const better: IArea = { At: { ...report.Point }, Radius: reach };
        if (FleetPicture.Distance(area.At, report.Point) + reach < area.Radius
            && others.every(call => call.Area !== area || FleetPicture.Inside(better, call.Report.Point))) Object.assign(area, better);
        return area;
    }

    /** We have come to the place and the fleet has nothing new to say about it. After its hours the staff forgets it too. */
    private static Done(call: ICall, own: Vec2, time: number): boolean
    {
        const age = time - call.Report.Time;
        if (age > CERES.threatLife) return true;
        return FleetPicture.Inside(call.Area, own)
            && (age > CmsTuning.Lost_s || call.Ended !== null && time - call.Ended > CERES.reportInterval);
    }

    private Marks(calls: readonly ICall[]): readonly IFleetMark[]
    {
        return [...new Set(calls.map(call => call.Area))].map(area =>
        {
            const here = calls.filter(call => call.Area === area);
            // A ship that lost an enemy may have found it again under another number.
            const live = here.filter(call => call.Ended === null);
            const callers = [...new Set(here.map(call => call.Report.Call))].sort();
            const count = Math.max(...callers.map(name => (live.length ? live : here).filter(call => call.Report.Call === name).length));
            return { At: area.At, Radius_km: area.Radius, Callers: callers, Count: count, Time: Math.max(...here.map(call => call.Report.Time)) };
        });
    }

    private static Held(call: ICall, references: ReadonlySet<number>): boolean
    {
        return call.Own !== null && references.has(call.Own);
    }

    /**
     * One ship never holds the same enemy twice, so a contact of ours answers for one of its calls. In a close group the
     * nearest contact may belong to another call: that call then takes its next one, so that as few enemies as possible
     * are left over (an augmenting path of a bipartite matching).
     */
    private static Match(calls: readonly ICall[], held: readonly OwnContact[], references: ReadonlySet<number>, time: number): void
    {
        for (const call of calls)
        {
            if (call.Own === null || references.has(call.Own)) continue;
            // The contact is gone, perhaps it was only a false one: every other contact may be the enemy again.
            call.Own = null;
            call.Compared.clear();
        }
        const nearest = (call: ICall): number => Math.min(...held.map(track => FleetPicture.Distance(track.pos, call.Report.Point)));
        const open = calls.filter(call => !FleetPicture.Held(call, references) && held.some(track => !call.Compared.has(track.reference)));
        for (const call of open.sort((a, b) => nearest(a) - nearest(b))) FleetPicture.Seat(call, calls, held, time, new Set());
    }

    private static Seat(call: ICall, calls: readonly ICall[], held: readonly OwnContact[], time: number, tried: Set<number>): boolean
    {
        const near = held.map(track => ({ track, distance: FleetPicture.Distance(track.pos, call.Report.Point) }))
            .filter(({ track, distance }) => distance <= FleetPicture.Gate_km(call.Report, track, time))
            .sort((a, b) => a.distance - b.distance);
        for (const { track } of near)
        {
            if (tried.has(track.reference)) continue;
            tried.add(track.reference);
            const other = calls.find(known => known.Own === track.reference);
            if (other && !FleetPicture.Seat(other, calls, held, time, tried)) continue;
            call.Own = track.reference;
            return true;
        }
        return false;
    }

    /**
     * Two places of one ship lie within three deviations of each other, and as much farther as it can have gone since
     * the report. An enemy that goes on is reported again after one interval.
     */
    private static Gate_km(report: Observation, track: TrackView, time: number): number
    {
        const gone = Math.min(Math.max(0, time - report.Time), CERES.reportInterval);
        return CmsTuning.SeparateSigmas * Math.hypot(report.Error, track.uncertainty) + report.Cruise_kms * gone;
    }

    /**
     * A contact with a place that is not known to be ours, neutral, a round or debris. A wreck counts: the report may be
     * about it. A DATUM counts for one interval, or a weak echo would make the mark blink; then the fleet knows better.
     */
    private static MayBeEnemy(view: Pick<ShipView, 'identity'>, track: TrackView): track is OwnContact
    {
        if (!track.pos || track.reference === undefined || track.status === eTrackStatus.Tentative || track.status === eTrackStatus.Lost
            || track.mode === eTrackMode.Datum && track.age > CERES.reportInterval
            || track.category === eCategory.Ordnance || track.inert && !track.wreck) return false;
        const side = new ContactAffiliation(track, view.identity.side).Operator;
        return side !== eStandardIdentity.Friend && side !== eStandardIdentity.AssumedFriend && side !== eStandardIdentity.Neutral;
    }

    private static Inside(area: IArea, point: Vec2): boolean
    {
        return FleetPicture.Distance(area.At, point) <= area.Radius;
    }

    private static Distance(a: Vec2, b: Vec2): number
    {
        return Math.hypot(a.x - b.x, a.y - b.y);
    }
}
