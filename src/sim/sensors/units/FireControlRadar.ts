import { SubSystem, type UnitSpec } from '../../ship/subsystem';
import { eStreamPurpose } from '../../enums';
import { lockCell, stepLockDwell } from '../radar';
import { eObservationChannel } from '../enums';
import type { LookLog } from '../Look';
import type { ISensor } from './ISensor';
import type { SenseContext } from './SenseContext';

/**
 * The installed fire-control radar: a separate unit from the search radar, with its own range. It
 * owns the LOCK: whether the set is armed, the track it holds, the dwell's phase and the object
 * its beam lies on.
 */
export class FireControlRadar extends SubSystem<UnitSpec & { range_km: number }> implements ISensor
{
    private _armed = false;
    private _lockedTrack: number | null = null;
    private _lockPhase = 0;
    private _illuminated: number | null = null;

    /** The set is armed; it transmits only while holding a track. */
    public get Armed(): boolean
    {
        return this._armed;
    }

    /** The public row under the LOCK. Each subsequent dwell follows this row. */
    public get LockedTrack(): number | null
    {
        return this._lockedTrack;
    }

    /** Time since the last LOCK dwell, s. */
    public get LockPhase(): number
    {
        return this._lockPhase;
    }

    public set LockPhase(value: number)
    {
        this._lockPhase = value;
    }

    /**
     * The object the LOCK's beam lies on this tick, null with no LOCK or nothing in the beam. It is
     * physics, not knowledge: the object that hears the LOCK and answers it.
     */
    public get Illuminated(): number | null
    {
        return this._illuminated;
    }

    public set Illuminated(value: number | null)
    {
        this._illuminated = value;
    }

    /** Standing down releases the LOCK. */
    public Arm(on: boolean): void
    {
        this._armed = on;
        if (!on) this.Lock(null);
    }

    /** Hold a track, or none. A new track starts a new dwell cycle. */
    public Lock(track: number | null): void
    {
        if (this._lockedTrack === track) return;
        this._lockedTrack = track;
        this._lockPhase = 0;
        this._illuminated = null;
    }

    /**
     * The held echo now reads in another track: the held number follows it, and the dwell cycle
     * runs on. Nothing happens without a LOCK.
     */
    public Follow(track: number): void
    {
        if (this._lockedTrack === null) return;
        this._lockedTrack = track;
    }

    /** The set or the CMS has failed: the set stands down and forgets its dwell. */
    public Disarm(): void
    {
        this.Arm(false);
    }

    /**
     * This tick's LOCK dwell (STT), from the set's own stream: one plot of the held track every lock
     * interval, while the set and the CMS work (see `stepLockDwell`).
     */
    public Observe(context: SenseContext, _time: number, dt: number, log: LookLog): void
    {
        const radar = context.Ship.sensors.radar;
        log.Configure(eObservationChannel.FireControl, lockCell(radar));
        stepLockDwell(radar, context.Own, context.Others, dt, context.Random(eStreamPurpose.FireControl), radar.illuminated,
            context.AimLock() ?? undefined, context.FireControlEffectiveness, log, context.Environment, context.Bodies);
    }

    public override copy(): FireControlRadar
    {
        return this.copyStateTo(new FireControlRadar(this.spec));
    }
}
