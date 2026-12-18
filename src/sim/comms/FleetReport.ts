import type { Vec2 } from '../vec';
import type { eFleetReport } from './enums';

/**
 * One report on a net. Every report carries its sender's position and
 * velocity at the time it was sent, from the sender's own navigation, which is exact: a report's
 * only error is its age. An illumination report also carries the locked contact's position.
 */
export class FleetReport
{
    public readonly Kind: eFleetReport;
    public readonly From: number;
    /** When it was sent, s. */
    public readonly Time: number;
    public readonly Pos: Vec2;
    public readonly Vel: Vec2;
    /** The locked contact's estimated position, for an illumination report; otherwise none. */
    public readonly Subject: Vec2 | null;
    /** The caller's type and pennant, which a distress call gives in the clear; otherwise none. */
    public readonly Caller: string | null;

    public constructor(kind: eFleetReport, from: number, time: number, pos: Vec2, vel: Vec2, subject: Vec2 | null, caller: string | null = null)
    {
        this.Kind = kind;
        this.From = from;
        this.Time = time;
        this.Pos = Object.freeze({ x: pos.x, y: pos.y });
        this.Vel = Object.freeze({ x: vel.x, y: vel.y });
        this.Subject = subject === null ? null : Object.freeze({ x: subject.x, y: subject.y });
        this.Caller = caller;
    }

    /** How old the report is at `time`, s. */
    public Age(time: number): number
    {
        return time - this.Time;
    }

    /** Where the sender is at `time` if it has held its reported velocity (dead reckoning). */
    public Extrapolated(time: number): Vec2
    {
        const age = this.Age(time);
        return { x: this.Pos.x + this.Vel.x * age, y: this.Pos.y + this.Vel.y * age };
    }
}
