import { eCategory, eStandardIdentity, eTrackMode, eTrackStatus } from '../sim/sensors/enums';
import { CmsTuning } from '../sim/sensors/units/CmsTuning';
import type { ShipView, TrackView } from '../sim/ship/view';

/** The round that arrives first, by the estimate on the plot. */
export class IncomingRound
{
    private constructor() {}

    public static IsWeapon(track: Pick<TrackView, 'category' | 'inert'>): boolean
    {
        return track.category === eCategory.Ordnance && !track.inert;
    }

    /**
     * Display number of the closing weapon with the least time to go. Rounds of friends do not count. One that flies past
     * is asked for only when nothing comes closer, because a round can still turn.
     */
    public static Nearest(view: Pick<ShipView, 'own' | 'tracks' | 'weapons'>): number | null
    {
        let nearest: number | null = null, least = Infinity, past = true;
        for (const track of view.tracks)
        {
            if (!track.pos || !IncomingRound.IsWeapon(track) || track.status === eTrackStatus.Lost || track.mode === eTrackMode.Datum
                || track.identity === eStandardIdentity.Friend || track.identity === eStandardIdentity.AssumedFriend) continue;
            const x = track.pos.x - view.own.pos.x, y = track.pos.y - view.own.pos.y;
            const vx = track.vel.x - view.own.vel.x, vy = track.vel.y - view.own.vel.y;
            // d/dt of half the squared distance. Distance over closing speed is the time to go.
            const closing = -(x * vx + y * vy);
            if (!(closing > 0)) continue;
            const time = (x * x + y * y) / closing;
            // The closest pass on a straight course, against what the estimate leaves open and the reach of our guns.
            const pass = Math.abs(x * vy - y * vx) / Math.hypot(vx, vy);
            const open = CmsTuning.ErrorSigmas * Math.hypot(track.uncertainty, (track.velocitySigma ?? 0) * time);
            const wide = pass > open + view.weapons.pds.range_km;
            if (wide === past ? time < least : past) [nearest, least, past] = [track.number, time, wide];
        }
        return nearest;
    }
}
