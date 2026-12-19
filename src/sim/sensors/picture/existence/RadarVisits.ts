import { eTrackStatus } from '../../enums';
import { SENSOR_TUNING } from '../../tuning';
import { ExistenceLaw } from './ExistenceLaw';
import type { IExistence } from './IExistence';

/**
 * RadarSim's M-of-N initiation, specialised to M = N. Positive runs are hits,
 * negative runs are misses. Only scheduled receiver decisions advance a run.
 */
export class RadarVisits implements IExistence
{
    private _run: number;
    private _status: eTrackStatus;

    public constructor(hits = 0)
    {
        this._run = hits;
        this._status = hits >= SENSOR_TUNING.tracker.radarVisits ? eTrackStatus.Confirmed : eTrackStatus.Tentative;
    }

    /** A continuous directed gate can carry its hold onto a different echo. */
    public get HitCredit(): number
    {
        return this._status === eTrackStatus.Confirmed ? SENSOR_TUNING.tracker.radarVisits : Math.max(0, this._run);
    }

    public get Status(): eTrackStatus
    {
        return this._status;
    }

    /** Map progress into the same confidence scale as the passive channels. */
    public get Score(): number
    {
        if (this._status === eTrackStatus.Lost) return ExistenceLaw.DropBound;
        const visits = SENSOR_TUNING.tracker.radarVisits;
        if (this._status === eTrackStatus.Tentative) return ExistenceLaw.ConfirmBound * Math.max(0, this._run) / visits;
        return ExistenceLaw.Cap + (ExistenceLaw.Cap - ExistenceLaw.ConfirmBound) * Math.min(0, this._run) / visits;
    }

    public Look(_pd: number, _pfa: number, detected: boolean): void
    {
        this.Visit(detected);
    }

    public Visit(detected: boolean): void
    {
        const visits = SENSOR_TUNING.tracker.radarVisits;
        if (detected)
        {
            if (this._status === eTrackStatus.Lost) this._status = eTrackStatus.Tentative;
            this._run = Math.min(visits, Math.max(0, this._run) + 1);
            if (this._run === visits) this._status = eTrackStatus.Confirmed;
        }
        else
        {
            this._run = Math.max(-visits, Math.min(0, this._run) - 1);
            if (this._run === -visits) this._status = eTrackStatus.Lost;
        }
    }
}
