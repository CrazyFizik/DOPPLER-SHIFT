import type { TrackView } from '../sim/ship/view';
import { eTrackMode, eTrackStatus } from '../sim/sensors/enums';
import { SENSOR_TUNING } from '../sim/sensors/tuning';

/** Shared visibility of the line on the chart and under the pointer. */
export class BearingInk
{
    public static History(track: TrackView): number
    {
        const age = track.lostAge;
        if (track.status !== eTrackStatus.Lost || track.mode !== eTrackMode.Lost || track.pos !== null ||
            !track.hasBearingHistory || age === undefined || !(age >= 0 && age < SENSOR_TUNING.tracker.bearingLost_s)) return 0;
        return 1 - (age / SENSOR_TUNING.tracker.bearingLost_s) ** 2;
    }

    /** Coasting ink vanishes when the direction is no more informative than a full circle. */
    public static Information(sigma: number): number
    {
        return Math.max(0, Math.min(1, 1 - Math.sqrt(SENSOR_TUNING.esm.bearingGate) * sigma / Math.PI));
    }

    public static Live(track: TrackView): number
    {
        // An envelope is a union of directions. It loses its axis only at a full turn.
        if (track.unresolvedBearing && track.bearingHalfWidth !== undefined)
            return Math.max(0, 1 - track.bearingHalfWidth / Math.PI);
        return BearingInk.Information(track.errCross);
    }
}
