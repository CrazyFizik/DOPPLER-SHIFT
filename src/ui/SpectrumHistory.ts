import { inspectableTrack } from '../game/contactSelection';
import { spectrumPeaks, type SpectrumPeak } from '../render/spectrum';
import { eTrackStatus } from '../sim/sensors/enums';
import { ePowerState } from '../sim/ship/enums';
import type { ShipView, TrackView } from '../sim/ship/view';

interface SpectrumFrame
{
    readonly Time: number;
    readonly Peaks: readonly SpectrumPeak[];
    readonly Strength: number;
}

/** One frozen display frame per retained contact lifetime, including a temporarily hidden one. */
export class SpectrumHistory
{
    private readonly _frames = new Map<number, SpectrumFrame>();
    private readonly _individuallyVisible = new Map<number, boolean>();
    private _through = -Infinity;

    public Observe(view: ShipView): void
    {
        if (view.time < this._through)
        {
            this._frames.clear();
            this._through = -Infinity;
        }
        const receiving = view.esmAvailable && view.power === ePowerState.On;
        this._individuallyVisible.clear();
        for (const track of view.tracks)
        {
            if (track.reference === undefined) continue;
            const visible = !track.unresolvedBearing && inspectableTrack(track);
            this._individuallyVisible.set(track.reference, visible);
            if (!receiving || !visible || track.status === eTrackStatus.Lost) continue;
            this.Capture(track.reference, track.emitters, view.time);
        }
        for (const reference of this._frames.keys())
        {
            if (!this._individuallyVisible.has(reference) && !view.bearingOwners?.has(reference)) this._frames.delete(reference);
        }
        this._through = view.time;
    }

    public Best(reference: number | undefined): SpectrumFrame | undefined
    {
        if (reference === undefined || !this._individuallyVisible.get(reference)) return undefined;
        return this._frames.get(reference);
    }

    /** Pick the strongest measured line, breaking ties by recency. Keep only its simultaneous peers. */
    private Capture(reference: number, emitters: TrackView['emitters'], now: number): void
    {
        if (!emitters?.length || now === this._through) return;
        const best = this._frames.get(reference);
        let strength = best?.Strength ?? -Infinity;
        let time = best?.Time ?? -Infinity;
        for (const emitter of emitters)
        {
            if (emitter.heard <= this._through || emitter.heard > now || !(emitter.carrier_GHz > 0)) continue;
            const level = emitter.snr ?? 0;
            if (level < strength || (level === strength && emitter.heard <= time)) continue;
            strength = level;
            time = emitter.heard;
        }
        if (time <= this._through) return;
        const peaks = spectrumPeaks(emitters.filter(emitter => emitter.heard === time), time);
        this._frames.set(reference, { Time: time, Peaks: peaks, Strength: strength });
    }
}
