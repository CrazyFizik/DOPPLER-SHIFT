import { type eTrackSource, eTrackStatus } from '../enums';
import type { Look } from '../Look';
import { SENSOR_TUNING } from '../tuning';
import { DetectionChances } from './DetectionChances';
import { RadarVisits } from './existence/RadarVisits';
import type { IExistence } from './existence/IExistence';

/** What one channel holds of one source: its existence test and when it last looked and saw. */
export class ChannelSighting
{
    public readonly Sensor: eTrackSource;
    private _existence: IExistence;
    private _lastLook: number;
    private _lastHit: number;
    private _strength: number;
    private _revisit: number;
    private _missTime = -Infinity;
    private _missSnr = 0;
    private _missRevisit = 0;

    public constructor(existence: IExistence, look: Look)
    {
        this.Sensor = look.Sensor;
        this._existence = existence;
        this._lastLook = look.Time;
        this._lastHit = look.Time;
        this._strength = look.MemberSnr ?? look.Snr;
        this._revisit = look.Cell.Revisit_s;
    }

    public get Existence(): IExistence
    {
        return this._existence;
    }

    public get LastLook(): number
    {
        return this._lastLook;
    }

    public get LastHit(): number
    {
        return this._lastHit;
    }

    /** The member's own return on the last detection, before combining a shared plot. */
    public get Strength(): number
    {
        return this._strength;
    }

    public get Revisit(): number
    {
        return this._revisit;
    }

    /** Whether its test has confirmed the source and not dropped it since. */
    public get Confirmed(): boolean
    {
        return this._existence.Status === eTrackStatus.Confirmed;
    }

    /** After a radar stops looking, a fresh run must earn support. Even a miss would
     * otherwise refresh the old look time and revive a previously confirmed hold. */
    public CanContinue(time: number): boolean
    {
        return this._existence instanceof RadarVisits ? this.Looking(time) : this._existence.Status !== eTrackStatus.Lost;
    }

    /** Reduce a pass's failed checks to one pending decision. A hit on any line overrides it. */
    public Miss(time: number, snr: number, revisit: number): void
    {
        if (time === this._missTime && this._missSnr >= snr) return;
        this._missTime = time;
        this._missSnr = snr;
        this._missRevisit = revisit;
    }

    public Finish(time: number): void
    {
        if (this._missTime !== time || this._lastLook >= time || this._existence.Status === eTrackStatus.Lost) return;
        const { pd, pfa } = DetectionChances.Of(this.Sensor, this._missSnr);
        this._existence.Look(pd, pfa, false, 0);
        this._lastLook = time;
        this._revisit = this._missRevisit;
    }

    /** One detection, using the strongest detected line of this channel. */
    public Take(look: Look, pd: number, pfa: number, signal: number): void
    {
        this._existence.Look(pd, pfa, true, signal);
        this._lastLook = look.Time;
        this._revisit = look.Cell.Revisit_s;
        this._lastHit = look.Time;
        this._strength = look.MemberSnr ?? look.Snr;
    }

    /** A dropped test born again on a new detection. */
    public Restart(existence: IExistence, look: Look): void
    {
        this._existence = existence;
        this._lastLook = look.Time;
        this._lastHit = look.Time;
        this._strength = look.MemberSnr ?? look.Snr;
        this._revisit = look.Cell.Revisit_s;
    }

    /**
     * Whether this channel still holds the source at `time`: confirmed, its last detection within its
     * memory (`lost_s` for a ranging channel, `bearingLost_s` for a bearing), and its last look, hit or
     * miss, no older than two of its revisits. A channel switched off, out of reach or shadowed stops
     * looking, and its test stops speaking for the source.
     */
    public Holds(ranged: boolean, time: number): boolean
    {
        if (!this.Confirmed) return false;
        const tracker = SENSOR_TUNING.tracker;
        if (time - this._lastHit >= (ranged ? tracker.lost_s : tracker.bearingLost_s)) return false;
        return this.Looking(time);
    }

    /**
     * A single detection can distinguish existing contacts until a miss or the next scheduled
     * look. Keeping its cell grants neither confirmation nor a reported range.
     */
    public Resolves(ranged: boolean, time: number): boolean
    {
        if (this._existence.Status === eTrackStatus.Tentative)
            return this._lastLook === this._lastHit && time < this._lastHit + this._revisit;
        return this.Holds(ranged, time);
    }

    /** Whether it still looks at the source at all, confirmed or not. */
    public Looking(time: number): boolean
    {
        // The rotating beam crosses between ticks. On the coarsest clock two 82.77 s
        // sweeps can arrive 166 s apart. Round the whole window once, never each sweep.
        const window = 2 * this._revisit;
        const limit = this._existence instanceof RadarVisits ? Math.ceil(window) : window;
        return this._existence.Status !== eTrackStatus.Lost && time <= this._lastLook + limit;
    }
}
