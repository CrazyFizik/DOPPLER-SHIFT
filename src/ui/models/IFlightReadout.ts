import type { Vec2 } from '../../sim/vec';

/** The velocity that the autopilot takes the ship to. */
export interface ITargetVelocity
{
    readonly velocity: Vec2;
    readonly speedingUp: boolean;
    /** It lies beyond the preview, so its speed is a bound: at least, when speeding up. */
    readonly open: boolean;
}

/** Engineering numbers of our flight that the ship view does not carry. */
export interface IFlightReadout
{
    readonly Mass_t: number;
    readonly DeltaV_kms: number;
    readonly FullDeltaV_kms: number;
    /** Change of velocity over the last physics tick, km/s². */
    readonly Accel_kms2: number;
    /** What the main engine alone can give now, km/s². */
    readonly MainAccel_kms2: number;
    /** Jet power of the main drive, F·Ve/2, GW: now and at full thrust. */
    readonly Power_GW: number;
    readonly FullPower_GW: number;
    /** `null` while the ship drifts or the target is not known yet. */
    readonly Target: ITargetVelocity | null;
    /** Delivered RCS outputs as shares of the rated force and torque. `null` without vernier control. */
    readonly Verniers: { readonly Translation: number; readonly Torque: number } | null;
}
