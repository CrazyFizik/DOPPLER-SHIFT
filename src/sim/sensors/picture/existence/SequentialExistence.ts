import { eTrackStatus } from '../../enums';
import { ExistenceLaw } from './ExistenceLaw';
import type { IExistence } from './IExistence';

/**
 * Wald's sequential probability ratio test on observed events. Option A uses the fixed upper
 * bound. Option D draws a threshold once while retaining the same likelihood of each event.
 */
export class SequentialExistence implements IExistence
{
    private _status = eTrackStatus.Tentative;
    private _score = 0;
    private _peak = 0;
    private readonly _threshold: number;

    /** Born on its first detection. */
    public constructor(pd: number, pfa: number, signal = 0, threshold = ExistenceLaw.ConfirmBound)
    {
        this._threshold = threshold;
        this.Look(pd, pfa, true, signal);
    }

    public get Status(): eTrackStatus
    {
        return this._status;
    }

    public get Score(): number
    {
        return this._score;
    }

    public Look(pd: number, pfa: number, detected: boolean, signal = 0): void
    {
        if (this._status === eTrackStatus.Lost) return;
        this._peak = Math.max(this._peak, ExistenceLaw.Expected(pd));
        const gain = detected ? ExistenceLaw.HitEvidence(this._peak, pfa, signal) : ExistenceLaw.MissEvidence(this._peak, pfa);
        this._score = Math.min(ExistenceLaw.Cap, this._score + gain);
        if (this._status === eTrackStatus.Tentative && this._score >= this._threshold) this._status = eTrackStatus.Confirmed;
        if (this._score <= ExistenceLaw.DropBound) this._status = eTrackStatus.Lost;
    }
}
