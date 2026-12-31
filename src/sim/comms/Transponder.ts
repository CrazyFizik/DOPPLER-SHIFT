import type { IffReply } from '../ship/registry';
import { SensorTuning } from '../sensors/SensorTuning';
import type { Vec2 } from '../vec';

/**
 * A transponder's reply: the ship's position and velocity from its own navigation, which is
 * exact (a report's only error is its age), and its identity, all in the clear.
 */
export interface TransponderReply
{
    /** When it was sent, s. */
    readonly Time: number;
    readonly Pos: Vec2;
    readonly Vel: Vec2;
    readonly Identity: IffReply;
}

/**
 * The open transponder. Switched on, it answers every
 * interrogation with a reply burst every receiver that hears it decodes; off, it is silent, and the
 * ship answers only its own navy's secure IFF through its fleet-net terminal.
 */
export class Transponder
{
    private _on = true;
    private _reply: TransponderReply | null = null;

    public get On(): boolean
    {
        return this._on;
    }

    public Switch(on: boolean): void
    {
        this._on = on;
        if (!on) this._reply = null;
    }

    /** Answer an interrogation at `time`: the reply goes out if the transponder is on. */
    public Answer(time: number, pos: Vec2, vel: Vec2, identity: IffReply): void
    {
        if (!this._on) return;
        this._reply = Object.freeze({ Time: time, Pos: Object.freeze({ ...pos }), Vel: Object.freeze({ ...vel }), Identity: identity });
    }

    public static IsCurrent(sent: number, time: number): boolean
    {
        return time >= sent && time - sent <= SensorTuning.iff.burst_s;
    }

    /** The reply on the air at `time`: the last one, for the burst's length; otherwise none. */
    public Reply(time: number): TransponderReply | null
    {
        const reply = this._reply;
        return reply !== null && this._on && Transponder.IsCurrent(reply.Time, time) ? reply : null;
    }

    public Clone(): Transponder
    {
        const copy = new Transponder();
        copy._on = this._on;
        if (this._reply) copy.Answer(this._reply.Time, this._reply.Pos, this._reply.Vel, { ...this._reply.Identity });
        return copy;
    }
}
