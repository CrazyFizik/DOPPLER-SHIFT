import { CmsTuning } from '../sim/sensors/units/CmsTuning';
import type { TrackView } from '../sim/ship/view';
import { eTrackMode, eTrackSource, eTrackStatus } from '../sim/sensors/enums';
import { SensorTuning } from '../sim/sensors/SensorTuning';
import { TrackQuality } from '../sim/sensors/contact/TrackQuality';

/** Shared visibility of the line on the chart and under the pointer. */
export class BearingInk
{
    /** Ink of a bearing whose signal just clears its receiver's threshold. */
    private static readonly Faint = 0.2;
    /** A signal this many times the threshold (13 dB) is drawn in full. */
    private static readonly FullSignal = 20;

    /** A weak signal draws a faint line, so that distant bearings stay behind the near ones. Decibels map evenly to ink. */
    public static Signal(track: Pick<TrackView, 'bearingSignal'>): number
    {
        const margin = track.bearingSignal;
        if (margin === undefined) return 1;
        const level = Math.log(Math.max(1, margin)) / Math.log(BearingInk.FullSignal);
        return BearingInk.Faint + (1 - BearingInk.Faint) * Math.min(1, level);
    }

    public static History(track: TrackView): number
    {
        const age = track.lostAge;
        if (track.status !== eTrackStatus.Lost || track.mode !== eTrackMode.Lost || track.pos !== null ||
            !track.hasBearingHistory || age === undefined || !(age >= 0 && age < CmsTuning.BearingLost_s)) return 0;
        return 1 - (age / CmsTuning.BearingLost_s) ** 2;
    }

    /** Coasting ink vanishes when the direction is no more informative than a full circle. */
    public static Information(sigma: number): number
    {
        return Math.max(0, Math.min(1, 1 - Math.sqrt(SensorTuning.esm.bearingGate) * sigma / Math.PI));
    }

    /** Whether a receiver hears it now. A remembered direction has no sector, only a fading line. */
    public static Heard(track: Pick<TrackView, 'sources'>): boolean
    {
        return track.sources.includes(eTrackSource.Esm) || track.sources.includes(eTrackSource.Infrared);
    }

    public static Live(track: TrackView): number
    {
        if (track.pos === null && track.quality !== undefined)
            return Math.min(1, track.quality / TrackQuality.BearingCeiling);
        // An envelope is a union of directions. It loses its axis only at a full turn.
        if (track.unresolvedBearing && track.bearingHalfWidth !== undefined)
            return Math.max(0, 1 - track.bearingHalfWidth / Math.PI);
        return BearingInk.Information(track.errCross);
    }
}
