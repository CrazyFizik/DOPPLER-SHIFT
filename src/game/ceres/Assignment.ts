import type { Vec2 } from '../../sim/vec';
import type { eSide } from '../../sim/ship/enums';
import { eMissionKind } from '../enums';
import { eDuty } from './enums';
import { CERES } from './tuning';

export interface DutyOffer
{
    readonly Duty: eDuty;
    readonly Port: number;
    readonly Point: Vec2;
    readonly Label: string;
    readonly Reason: string;
    readonly Voyage: number | null;
    readonly Weight: number;
    readonly Radius: number;
    readonly Cause: number | null;
    /** A local watch has its own evidence interval. Timed approaches can meet after mid-passage. */
    readonly Watch?: number;
    readonly MeetAt?: number;
    /** A survey may accept a fix along a named stretch of the supply road. */
    readonly From?: Vec2;
    /** Charted lane position for the group to contest on an alert. */
    readonly Road?: Vec2;
    /** Permanent posts have no timed watch to complete. */
    readonly Standing?: boolean;
    /** A tactical group returns to its assigned post after answering a local alarm. */
    readonly Resume?: DutyOffer;
    /** Checkpoints on the way to a deep destination, flown through in order. */
    readonly Via?: readonly Vec2[];
}

/** Snapshot at dispatch. The board does not poll live ship positions or casualties. */
export interface OrderUnit
{
    readonly Call: string;
    readonly Roster: string;
}

/** One current order per commissioned group or private captain. */
export class Assignment
{
    private _attended = 0;
    private _last: number;
    private _fix = false;
    private _met = false;
    private _departed = false;
    private _checkpoint = 0;

    public constructor(public readonly Id: number, public readonly Side: eSide, public readonly Group: number,
        public readonly Issued: number, public readonly Offer: DutyOffer, public readonly RangeAtIssue = 0,
        public readonly Unit?: OrderUnit)
    {
        this._last = Issued;
    }

    public Range(pos: Vec2): number
    {
        return Math.hypot(pos.x - this.Offer.Point.x, pos.y - this.Offer.Point.y);
    }

    /** Distance made good to the edge of the assigned circle. It can fall on a detour. */
    public Approach(pos: Vec2): number
    {
        const leg = this.RangeAtIssue - this.Offer.Radius;
        if (leg <= 0) return this.Range(pos) <= this.Offer.Radius ? 1 : 0;
        return Math.min(1, Math.max(0, (this.RangeAtIssue - this.Range(pos)) / leg));
    }

    public get Duty(): eDuty { return this.Offer.Duty; }
    public get Checkpoints(): number { return this.Offer.Via?.length ?? 0; }
    public get Passed(): number { return this._checkpoint; }

    /** The furthest checkpoint reached in this tick, counted from 1, or 0. A later one passes the earlier. */
    public Pass(pos: Vec2): number
    {
        const via = this.Offer.Via ?? [];
        for (let i = via.length - 1; i >= this._checkpoint; i--)
        {
            if (Math.hypot(pos.x - via[i].x, pos.y - via[i].y) > CERES.checkpointRadius) continue;
            this._checkpoint = i + 1;
            return this._checkpoint;
        }
        return 0;
    }
    public get Seconds(): number { return this._attended; }
    public get Watch(): number { return this.Offer.Watch ?? CERES.watch; }
    public get Covered(): boolean { return !this.Offer.Standing && this.Duty !== eDuty.Depart && this._attended >= this.Watch; }
    public get Met(): boolean { return this._met; }
    public get CanComplete(): boolean
    {
        if (this.Duty === eDuty.Depart) return this._departed;
        if (this.Duty === eDuty.Escort) return this.Covered && this._met;
        return this.Duty !== eDuty.Interdict && this.Duty !== eDuty.Return && (this.Covered || this._fix);
    }

    /** The ship must cross the gate heading out. Remember a passage through a radio outage. */
    public Depart(pos: Vec2, velocity: Vec2): void
    {
        if (this.Duty !== eDuty.Depart || !this.Offer.From) return;
        const { From: start, Point: gate, Radius: radius } = this.Offer;
        if (Math.hypot(pos.x - gate.x, pos.y - gate.y) > radius) return;
        const dx = gate.x - start.x;
        const dy = gate.y - start.y;
        if (velocity.x * dx + velocity.y * dy > 0) this._departed = true;
    }

    /** Record the named passage at the crossing. The ship's movement stays private. */
    public Meet(voyage: number, observer: Vec2, carrier: Vec2): void
    {
        if (this.Duty !== eDuty.Escort || this.Offer.Voyage !== voyage) return;
        const point = this.Offer.Point;
        if (Math.hypot(point.x - observer.x, point.y - observer.y) <= this.Offer.Radius
            && Math.hypot(point.x - carrier.x, point.y - carrier.y) <= this.Offer.Radius
            && Math.hypot(carrier.x - observer.x, carrier.y - observer.y) <= CERES.rendezvous) this._met = true;
    }

    /** The assigned circle includes any marked survey segment. The harbour is outside it. */
    public Covers(point: Vec2): boolean
    {
        const { Point: end, From: start, Radius: radius } = this.Offer;
        if (Math.hypot(point.x - end.x, point.y - end.y) <= radius) return true;
        if (!start || this.Duty !== eDuty.Survey) return false;
        const dx = end.x - start.x;
        const dy = end.y - start.y;
        const projection = ((point.x - start.x) * dx + (point.y - start.y) * dy) / Math.max(1, dx * dx + dy * dy);
        const along = Math.min(1, Math.max(0, projection));
        return Math.hypot(point.x - start.x - along * dx, point.y - start.y - along * dy) <= CERES.approachRadius;
    }

    public Fix(observer: Vec2, contact: Vec2): void
    {
        if (this.Duty !== eDuty.Search && this.Duty !== eDuty.Survey) return;
        if (this.Covers(observer) && this.Covers(contact)) this._fix = true;
    }

    /** Accumulate only evidenced seconds of actual coverage. A long observation gap earns one sample. */
    public Attend(time: number, present: boolean): void
    {
        if (this.Duty !== eDuty.Depart && present && time > this._last) this._attended += Math.min(1, time - this._last);
        this._last = time;
    }

    public get Title(): string { return this.Duty.toUpperCase() + ' / ' + this.Offer.Label; }

    public get MissionKind(): eMissionKind
    {
        switch (this.Duty)
        {
            case eDuty.Depart: return eMissionKind.Recon;
            case eDuty.Return: return eMissionKind.Rtb;
            case eDuty.Escort: return eMissionKind.Convoy;
            case eDuty.Interdict: return eMissionKind.Strike;
            case eDuty.Search:
            case eDuty.Survey: return eMissionKind.Recon;
            default: return eMissionKind.Patrol;
        }
    }

    public get Detail(): string
    {
        if (this.Offer.Standing) return this.Duty === eDuty.Guard
            ? 'Remain at the station and report opposing traffic.'
            : 'Keep a concealed watch at the assigned post. Answer local alarms.';
        const watch = this.Watch === CERES.watch ? 'two hours' : (this.Watch / 60) + ' minutes';
        switch (this.Duty)
        {
            case eDuty.Depart:
                return 'Fly through the marked gate. The ship reports departure automatically.';
            case eDuty.Return:
                return 'Hold within 1,000 km of the berth for 30 minutes at up to 0.32 km/s relative speed.';
            case eDuty.Escort:
                return 'Cover the marked passage for ' + watch + '. Meet this carrier within 9,000 km inside the circle, then send COMPLETE.';
            case eDuty.Interdict:
                return 'Identify the carrier locally and call DIVERT on COMM. Your group must divert or stop this load. The return leg is civil.';
            case eDuty.Ambush:
                return 'Hold the approach for ' + watch + '. Engage identified opposing fleet traffic.';
            case eDuty.Guard:
            case eDuty.Patrol:
                return 'Maintain ' + watch + ' of coverage inside the assigned area. Send COMPLETE to report your watch.';
            default:
                if (this.Offer.From) return 'Report a contact on the marked road or watch the circle for ' + watch + '. Then send COMPLETE.';
                return 'Observe from inside the circle. Report a fresh contact or spend ' + watch + ' on watch, then send COMPLETE.';
        }
    }
}
