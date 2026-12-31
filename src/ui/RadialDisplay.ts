import { hasRadialEstimate } from '../game/contactSelection';
import { eTrackMode, eTrackStatus } from '../sim/sensors/enums';
import { InformationLadder, type IDisplayReading } from '../sim/sensors/InformationLadder';
import type { TrackView } from '../sim/ship/view';

/** One bridge. Only the last visible frame can lend a graduation to the same contact lifetime. */
export class RadialDisplay
{
    private readonly _previous = new Map<number, TrackView>();

    /** Prepare the player's snapshot once for the list and both cards. Never write to a contact record. */
    public Update(tracks: readonly TrackView[]): void
    {
        for (const track of tracks)
        {
            const previous = track.reference === undefined ? undefined : this._previous.get(track.reference);
            const held = previous?.radialEstimated === track.radialEstimated ? previous?.radialDisplay : undefined;
            track.radialDisplay = RadialDisplay.Read(track, InformationLadder.Confidence, held);
        }
        this._previous.clear();
        for (const track of tracks)
            if (track.reference !== undefined && track.radialDisplay) this._previous.set(track.reference, track);
    }

    public static Read(track: TrackView, k: number, held?: IDisplayReading | null): IDisplayReading | null
    {
        if (track.mode === eTrackMode.Datum || track.status === eTrackStatus.Lost || !hasRadialEstimate(track)
            || track.radialSigma === undefined) return null;
        const value = track.radial;
        const sigma = track.radialSigma;
        const scale = InformationLadder.KilometresPerSecond;
        const current = InformationLadder.Scalar(value, sigma, scale, k);
        if (!held || !current || sigma === 0 || Math.sign(current.Value) !== Math.sign(held.Value)) return current;

        // Coarsen immediately. Refine only when the whole uncertainty interval fits a finer division.
        let step = current.Step;
        if (step < held.Step) step = Math.min(held.Step, InformationLadder.DisplayStep(2 * sigma, scale, k) ?? held.Step);
        // Keep a digit while the measurement interval still overlaps its rounding cell.
        if (step === held.Step && Math.abs(value - held.Value) <= step / 2 + k * sigma) return held;
        if (step === current.Step) return current;
        return InformationLadder.Scalar(value, sigma, [step], k) ?? current;
    }
}
