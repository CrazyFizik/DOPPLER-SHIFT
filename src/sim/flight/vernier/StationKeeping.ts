import { TICKS_PER_SECOND } from '../../clock';
import { add, length, scale, sub, type Vec2 } from '../../vec';
import type { HullState } from '../hull';
import type { VernierCommand } from './dynamics';

const Tuning = {
    Response_s: 155,
    Recovery_s: 360,
    Tolerance_km: 0.4,
    Trim_kms: 0.003,
    Drift_kms: 1e-10,
} as const;

/** One received motion sample. No live ship reference is needed in the flight phase or in forecasts. */
export class StationKeeping
{
    private readonly _accel: Vec2;

    public constructor(private readonly _leader: number, private readonly _position: Vec2, private readonly _velocity: Vec2,
        private readonly _speed_kms: number, private readonly _tick: number, private readonly _interval: number,
        previous: StationKeeping | null)
    {
        const elapsed = previous ? _tick - previous._tick : 0;
        this._accel = previous && previous._leader === _leader && elapsed > 0 && elapsed <= _interval
            ? scale(sub(_velocity, previous._velocity), TICKS_PER_SECOND / elapsed) : { x: 0, y: 0 };
    }

    public Expired(tick: number): boolean
    {
        return tick >= this._tick + this._interval;
    }

    /** Track the slot in the leader's frame. The installed drive still allocates every impulse. */
    public Steer(own: HullState, available: number, tick: number, dt: number): VernierCommand
    {
        const age = (tick - this._tick) / TICKS_PER_SECOND;
        const velocity = add(this._velocity, scale(this._accel, age));
        const position = add(this._position, add(scale(this._velocity, age), scale(this._accel, age * (age + dt) / 2)));
        const error = sub(position, own.pos);
        const slip = sub(velocity, own.vel);
        const range = length(error);
        if (length(this._accel) === 0 && range < Tuning.Tolerance_km && length(slip) < Tuning.Trim_kms)
        {
            // Cancel the residual velocity once, then let both ships drift without perpetual trim.
            const accel = length(slip) < Tuning.Drift_kms ? { x: 0, y: 0 } : scale(slip, 1 / dt);
            // Face the braking vector while coasting on station. Waiting for the first
            // measured deceleration costs a half turn against an already braking guide.
            const targetHeading = length(velocity) > Tuning.Trim_kms
                ? Math.atan2(-velocity.y, -velocity.x) : undefined;
            return { accel, targetHeading, dampRotation: true };
        }

        // Critical damping near station. Limit recovery speed by both transit and stopping distance.
        // A distant slot should not demand many times the installed acceleration just to change flank.
        const recovery = available > 0 ? Math.sqrt(range / available) : Tuning.Recovery_s;
        const tau = Math.max(Tuning.Response_s, Math.min(Tuning.Recovery_s, recovery));
        const gain = range > 0 ? Math.min(1 / (2 * tau), this._speed_kms / range, Math.sqrt(available / range)) : 0;
        const correction = scale(add(scale(error, gain), slip), 2 / tau);
        return { accel: add(this._accel, correction), dampRotation: true };
    }
}
