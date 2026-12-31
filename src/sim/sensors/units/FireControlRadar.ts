import { SubSystem, type UnitSpec } from '../../ship/subsystem';
import { eStreamPurpose } from '../../enums';
import { wrapAngle } from '../../vec';
import type { IRadarPlot } from '../radar/RadarEcho';
import { FireControlBeam } from '../radar/FireControlBeam';
import { CmsTuning } from './CmsTuning';
import { eObservationChannel } from '../enums';
import type { ObservationBuffer } from '../ObservationBuffer';
import type { ISensor } from './ISensor';
import type { ISenseContext } from './ISenseContext';
import type { Environment, SpaceObject } from '../../environment';
import { RadiansPerDegree, type ISignature } from '../signals/Signature';
import { type IRadarState, RadarControls, type ILockAim } from './RadarControls';

/**
 * The installed fire-control radar: a separate unit from the search radar, with its own range. It
 * owns the LOCK: whether the set is armed, the track it holds, the dwell's phase and the object
 * its beam lies on.
 */
export class FireControlRadar extends SubSystem<UnitSpec & { range_km: number }> implements ISensor
{
    /** Treat sub-nanosecond drift in a due dwell as rounding. */
    private static readonly ClockTolerance_s = 1e-9;
    private _armed = false;
    private _boresight: number | null = null;
    /** Current hull-relative dish azimuth, radians; null before the first designation. */
    private _dish: number | null = null;
    /** Whether the dish currently lies on the designated bearing (false while slewing). */
    private _onTarget = true;
    /** Portion of the current step available for dwell accumulation once slewing completes, s. */
    private _dwellDt: number | null = null;
    private _lockedTrack: number | null = null;
    /** The contact the captain designated, whatever number shows it now. */
    private _designated: number | null = null;
    /** The contact whose echo the beam rides instead of the designated one. */
    private _echo: number | null = null;
    private _lockPhase = 0;
    private _illuminated: number | null = null;
    private _held = false;
    /** A dwell acquired a return and the gate has not gone empty since. */
    private _acquired = false;
    private _dwells = 0;
    private _lastEcho: number | null = null;

    /**
     * A designation steers STT. It supports a weapon while the error ellipse of the mark fits the beam. Good dwells
     * shrink the ellipse. Noise lets it grow. Leaving the gate requires a new acquisition.
     */
    public get HasSolution(): boolean
    {
        return this._held;
    }

    /** The captain has seen a full acquisition window without a usable solution. */
    public get AcquisitionFailed(): boolean
    {
        return this._dwells >= CmsTuning.Run && !this.HasSolution;
    }

    /** The set is armed; it transmits only while holding a track. */
    public get Armed(): boolean
    {
        return this._armed;
    }

    /** The public row under the LOCK: the one the bridge believes the beam is on. */
    public get LockedTrack(): number | null
    {
        return this._lockedTrack;
    }

    /** The row whose echo the beam rides. A stronger return can draw it off the designated contact, and the bridge is not told. */
    public get EchoTrack(): number | null
    {
        return this._echo ?? this._lockedTrack;
    }

    /** Permanent reference of the designated contact, bound at the order. */
    public get Designated(): number | null
    {
        return this._designated;
    }

    public set Designated(reference: number | null)
    {
        this._designated = reference;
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

    /** True once the dish has finished slewing onto the designated bearing. */
    public get OnTarget(): boolean
    {
        return this._onTarget;
    }

    /** Current hull-relative dish azimuth, radians, or null before first designation. */
    public get DishAngle(): number | null
    {
        return this._dish;
    }

    /** Standing down releases the LOCK. */
    public Arm(on: boolean): void
    {
        this._armed = on;
        if (!on)
        {
            this.Lock(null);
            this._boresight = null;
        }
    }

    /** Hold a track, or none. A new track starts a new dwell cycle and slews from the current dish angle. */
    public Lock(track: number | null, reference: number | null = null): void
    {
        if (this._lockedTrack === track && (reference === null || reference === this._designated)) return;
        this._boresight = null;
        this._lockedTrack = track;
        this._designated = reference;
        this._echo = null;
        this._lockPhase = 0;
        this._illuminated = null;
        this._onTarget = track === null || this._dish === null;
        this._dwellDt = null;
        this.ResetAcquisition();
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

    /** A received echo can move back onto the designated row without a break. A lost diversion needs a new dwell. */
    public Ride(track: number | null): void
    {
        const echo = track === this._lockedTrack ? null : track;
        if (echo === this._echo) return;
        this._echo = echo;
        if (track === null) this.ResetAcquisition();
    }

    private ResetAcquisition(): void
    {
        this._held = false;
        this._acquired = false;
        this._dwells = 0;
        this._lastEcho = null;
    }

    /** Losing the receiver cancels all tracking and dwell memory. An active aerial keeps its last physical direction. */
    public LoseTracking(): void
    {
        if (!this._armed) return;
        const bearing = this._boresight;
        this.Lock(null);
        this._illuminated = null;
        this._boresight = bearing;
    }

    public get HoldingBeam(): boolean
    {
        return this._armed && this._lockedTrack === null && this._boresight !== null;
    }

    /** Advance the physical dish toward the designated bearing at `slewRate_deg_s`. Returns true when on target. */
    public Slew(heading: number, bearing: number | null, dt: number, slewRate_deg_s: number): boolean
    {
        if (bearing === null)
        {
            this._onTarget = true;
            this._dwellDt = dt;
            return false;
        }
        const desired = wrapAngle(bearing - heading);
        if (this._dish === null || !(slewRate_deg_s > 0) || !(dt > 0))
        {
            this._dish = desired;
            this._onTarget = true;
            this._dwellDt = dt;
            return true;
        }
        const wasOnTarget = this._onTarget;
        const delta = wrapAngle(desired - this._dish);
        const rate = slewRate_deg_s * RadiansPerDegree;
        const step = rate * dt;
        if (Math.abs(delta) <= step + FireControlRadar.ClockTolerance_s)
        {
            this._dish = desired;
            this._onTarget = true;
            this._dwellDt = wasOnTarget ? dt : Math.max(0, dt - Math.abs(delta) / rate);
            return true;
        }
        this._dish = wrapAngle(this._dish + Math.sign(delta) * step);
        this._onTarget = false;
        this._dwellDt = 0;
        return false;
    }

    /** Resolve the physical bearing once per scene. Recovered electronics return to standby. */
    public Point(heading: number, bearing: number | null, available: boolean): number | null
    {
        if (available) this._boresight = bearing === null ? null : wrapAngle(bearing - heading);
        else this.LoseTracking();
        return !available && this.HoldingBeam ? wrapAngle(heading + this._boresight!) : null;
    }

    /** A silent set has neither a live dwell nor a retained beam. */
    public Disarm(): void
    {
        this.Arm(false);
    }

    /**
     * This tick's LOCK dwell (STT), from the set's own stream: one plot of the held track every lock
     * interval, while the set and the CMS work (see `FireControlRadar.Visit`).
     */
    public Observe(context: ISenseContext, _time: number, dt: number, log: ObservationBuffer): void
    {
        const radar = context.Radar;
        log.Configure(eObservationChannel.FireControl, FireControlBeam.Cell(radar));
        if (!this._onTarget)
        {
            this._acquired = false;
            this._held = false;
            return;
        }
        const dwellDt = this._dwellDt ?? dt;
        this._dwellDt = null;
        const aim = context.AimLock() ?? undefined;
        if (!aim || radar.illuminated === null) this._acquired = false;
        // A stronger return inside the same gate can take over without interrupting illumination.
        this._held = this._acquired && (this.Fits(context, aim) || this._echo !== null && this.Fits(context, context.AimLock(this._lockedTrack ?? undefined)));
        if (dwellDt <= 0) return;
        const plot = FireControlRadar.Visit(radar, context.Own, context.Others, dwellDt, context.Random(eStreamPurpose.FireControl), radar.illuminated,
            aim, context.FireControlEffectiveness, log, context.Environment, context.Bodies);
        if (plot === undefined) return;
        this._dwells++;
        // The beam can keep following a split while the former echo stops contributing fixes.
        if (this._lastEcho !== null && this._lastEcho !== plot?.objectId)
            log.Miss(eObservationChannel.FireControl, this._lastEcho, 0, 0);
        if (!plot)
        {
            // An empty beam that has also lost its mark comes back to the designated contact.
            if (this._held) return;
            this._lastEcho = null;
            this.Ride(null);
            return;
        }
        this._acquired = radar.illuminated !== null;
        plot.confirmed = this._held;
        this._lastEcho = plot.objectId;
    }

    private Fits(context: ISenseContext, aim: ILockAim | null | undefined): boolean
    {
        return !!aim && FireControlBeam.Holds(context.Radar.spec, context.Own.pos, aim);
    }

    public override copy(): FireControlRadar
    {
        return this.copyStateTo(new FireControlRadar(this.spec));
    }

    public CopyFrom(other: FireControlRadar): void
    {
        this._armed = other._armed;
        this._boresight = other._boresight;
        this._dish = other._dish;
        this._onTarget = other._onTarget;
        this._dwellDt = other._dwellDt;
        this._lockedTrack = other._lockedTrack;
        this._designated = other._designated;
        this._echo = other._echo;
        this._lockPhase = other._lockPhase;
        this._illuminated = other._illuminated;
        this._dwells = other._dwells;
        this._lastEcho = other._lastEcho;
        this._held = other._held;
        this._acquired = other._acquired;
    }

    /** A due visit reports a plot or a miss (null). Time between visits supplies no evidence. */
    public static Visit(radar: IRadarState, own: ISignature, others: readonly ISignature[], dt: number, random: () => number,
        lockKey: number | null, lockAim?: ILockAim, fireControlEffectiveness = 1, log?: ObservationBuffer,
        environment?: Environment, bodies: readonly SpaceObject[] = []): IRadarPlot | null | undefined
    {
        const fc = radar.spec.fireControl;
        if (!radar.fireControlOn || fireControlEffectiveness <= 0 || (!lockAim && lockKey === null) || fc.lockInterval_s <= 0) return;
        radar.lockPhase += dt;
        const interval = Math.max(dt, RadarControls.LockInterval_s(radar));
        if (radar.lockPhase + FireControlRadar.ClockTolerance_s < interval) return;
        radar.lockPhase = Math.max(0, Math.min(radar.lockPhase - interval, interval));
        return FireControlBeam.Receive(radar, own, others, random, lockKey, lockAim, fireControlEffectiveness, log, environment, bodies);
    }

    /** Standalone receiver callers collect only the resulting plots. */
    public static Dwell(...args: Parameters<typeof FireControlRadar.Visit>): IRadarPlot[]
    {
        const plot = FireControlRadar.Visit(...args);
        return plot ? [plot] : [];
    }
}
