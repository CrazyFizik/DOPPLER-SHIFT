import { eTrackStatus } from '../../enums';
import { ExistenceLaw } from './ExistenceLaw';
import type { IExistence } from './IExistence';

/**
 * Option C: at one revisit the event probability for hazard −ln(1 − Pd) is Pd. The receiver
 * already sampled that event. Count its hits toward Wald's expected number of stages and drop
 * after a consecutive run of misses. A hit resets the run. No second roll can contradict it.
 */
export class HazardExistence implements IExistence
{
    private _status = eTrackStatus.Tentative;
    private _peak: number;
    private readonly _stages: number;
    private _hits = 1;
    private _misses = 0;
    private _pfa: number;

    /** Born on its first detection. */
    public constructor(pd: number, pfa: number, signal = 0)
    {
        this._pfa = pfa;
        this._peak = ExistenceLaw.Expected(pd);
        this._stages = ExistenceLaw.ConfirmLooks(this._peak, pfa, signal);
        if (this._hits >= this._stages) this._status = eTrackStatus.Confirmed;
    }

    public get Status(): eTrackStatus
    {
        return this._status;
    }

    /** Wald's units for the bridge: the hits toward confirmation, then the cap less the misses run. */
    public get Score(): number
    {
        if (this._status === eTrackStatus.Lost) return ExistenceLaw.DropBound;
        const from = this.From();
        return from - (from - ExistenceLaw.DropBound) * this._misses / this.Run(from);
    }

    public Look(pd: number, pfa: number, detected: boolean): void
    {
        if (this._status === eTrackStatus.Lost) return;
        this._pfa = pfa;
        this._peak = Math.max(this._peak, pd);
        if (detected)
        {
            this._misses = 0;
            if (this._status === eTrackStatus.Tentative && ++this._hits >= this._stages) this._status = eTrackStatus.Confirmed;
        }
        else if (++this._misses >= this.Run(this.From())) this._status = eTrackStatus.Lost;
    }

    /** Where a run of misses starts: the cap once confirmed, else the share of the bound the hits reached. */
    private From(): number
    {
        return this._status === eTrackStatus.Confirmed ? ExistenceLaw.Cap : ExistenceLaw.ConfirmBound * this._hits / this._stages;
    }

    private Run(from: number): number
    {
        return ExistenceLaw.MissRun(from, this._peak, this._pfa);
    }
}
