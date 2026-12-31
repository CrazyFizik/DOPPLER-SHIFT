import { eDuty } from '../../game/ceres/enums';
import { CERES } from '../../game/ceres/tuning';
import { sideNames } from '../../sim/factions';
import { eSide } from '../../sim/ship/enums';
import type { IComRun } from './IComRun';

/** The order in force as the card on COM shows it. */
export interface IStandingOrder
{
    readonly Serial: string;
    readonly Link: string;
    readonly Title: string;
    readonly Purpose: string;
    readonly Instruction: string;
    /** A fleet contact near the order, or `null`. */
    readonly Alert: string | null;
    readonly Range: string;
    readonly Progress: string;
    readonly Bar: { readonly Value: number; readonly Max: number; readonly Label: string } | null;
}

export class StandingOrderReadout
{
    private constructor() {}

    public static Read(run: IComRun, time: number): IStandingOrder
    {
        const sector = run.ceres;
        const current = sector.Current;
        const offer = current.Offer;
        const place = run.duel.player.helm.s.pos;
        const linked = sector.Connected && !run.over;
        const range = current.Range(place);
        const departure = current.Duty === eDuty.Depart;
        const watch = !departure && current.Duty !== eDuty.Return && current.Duty !== eDuty.Interdict;

        const waiting = current.Duty === eDuty.Escort && !current.Met;
        const visit = waiting ? sector.Sailings.find(sailing => sailing.Id === offer.Voyage) : null;
        const minutes = visit ? Math.ceil(((offer.MeetAt ?? visit.Crosses) - time) / 60) : 0;
        const meeting = visit ? minutes > 0 ? `MEET IN ${Math.floor(minutes / 60)}H ${minutes % 60}M` : 'AWAIT CARRIER' : '';
        const refit = StandingOrderReadout.Refit(run, time);
        const minute = (seconds: number): number => Math.floor(seconds / 60);
        const proof = departure ? current.CanComplete ? 'AWAITING LINK' : 'OUTBOUND'
            : current.CanComplete ? 'READY TO REPORT'
                : watch ? `${meeting ? meeting + ' / ' : 'WATCH '}${minute(Math.min(current.Watch, current.Seconds))} / ${minute(current.Watch)} MIN`
                    : current.Duty === eDuty.Return ? refit || 'BERTH / 30 MIN' : 'BILL ' + offer.Voyage;
        const enRoute = !current.CanComplete && range > offer.Radius && current.Seconds === 0 && current.RangeAtIssue > offer.Radius;
        const approach = Math.floor(100 * current.Approach(place));
        const phase = departure ? 'GATE' : meeting || (current.Covers(place) ? 'ON SURVEY ROAD' : 'TRANSIT');

        const yard = sector.Service(time);
        const servicing = current.Duty === eDuty.Return && !!yard;
        const bar = enRoute ? { Value: approach, Max: 100, Label: 'Approach' }
            : servicing ? { Value: yard.Seconds, Max: CERES.serviceSeconds, Label: 'Refit' }
                : watch ? { Value: current.CanComplete ? current.Watch : Math.min(current.Seconds, current.Watch), Max: current.Watch, Label: 'Time on watch' } : null;
        return {
            Serial: 'STANDING ORDER ' + current.Id,
            Link: linked ? sideNames(eSide.Blue).label + ' NET / LINKED' : 'NET OFFLINE',
            Title: current.Title, Purpose: offer.Reason, Instruction: current.Detail,
            Alert: StandingOrderReadout.Alert(run, time, linked),
            Range: (range <= offer.Radius ? 'INSIDE' : Math.round(range).toLocaleString('en-US') + ' KM') + ' / R ' + offer.Radius.toLocaleString('en-US') + ' KM',
            Progress: enRoute ? `${phase} ${approach}%` : proof,
            Bar: bar,
        };
    }

    /** The berth that serves us now, with its state. Empty when we are not alongside. */
    public static Refit(run: IComRun, time: number): string
    {
        const sector = run.ceres;
        const yard = sector.Service(time);
        if (!yard) return '';
        const poor = sector.Connected && !run.over && sector.Market.Balance(eSide.Blue) < CERES.serviceCost;
        return yard.Name.toUpperCase() + ' / ' + (yard.Stock === 0 ? 'AWAITING STORES' : poor ? 'AWAITING CREDIT'
            : `${Math.floor(yard.Seconds / 60)} / ${CERES.serviceSeconds / 60} MIN`);
    }

    private static Alert(run: IComRun, time: number, linked: boolean): string | null
    {
        const sector = run.ceres;
        const current = sector.Current;
        const place = run.duel.player.helm.s.pos;
        const fix = linked ? sector.AlliedFix : null;
        if (!fix || current.Duty === eDuty.Depart || current.Duty === eDuty.Return || current.CanComplete) return null;
        const gap = Math.hypot(fix.Point.x - place.x, fix.Point.y - place.y);
        if (gap > CERES.localRange[1]) return null;
        const target = current.Offer.Point;
        const relevant = current.Covers(fix.Point) || Math.hypot(fix.Point.x - target.x, fix.Point.y - target.y) <= CERES.area * 2;
        const answered = sector.AlliedOrders.some(order => order.Offer.Cause === fix.Cause);
        return `FLEET CONTACT / ${Math.round(gap).toLocaleString('en-US')} KM TO FIX / ${Math.floor((time - fix.Time) / 60)} MIN AGO.`
            + (answered ? ' SUPPORT ASSIGNED.' : relevant ? ' CONTINUE ALONE OR REQUEST SUPPORT.' : '');
    }
}
