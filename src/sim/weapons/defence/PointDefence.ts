import { eDefenceReason } from '../../sensors/enums';
import { DefencePicture, type IDefenceContact } from '../../sensors/picture/DefencePicture';
import { SubSystem, type UnitSpec } from '../../ship/subsystem';
import type { Vec2 } from '../../vec';
import type { PdsBlueprint } from '../catalog/pdsBlueprints';
import { DefenceMount, type MountState } from './DefenceMount';

type DefenceSpec = UnitSpec & { readonly set: PdsBlueprint };

export interface DefenceReadout
{
    readonly range_km: number;
    readonly mounts: number;
    readonly ready: number;
    readonly reloading: number;
    readonly loaded_s: number;
    readonly reserve_s: number;
    readonly effectiveness: number;
    readonly firing: boolean;
    readonly engagement: IEngagement | null;
}

export interface DefenceState
{
    readonly mounts: readonly MountState[];
    readonly reserve_s: number;
}

/** The mount has tested permission and reach against the observer's estimate. */
export type DefenceTarget = IDefenceContact & { readonly centre: Readonly<Vec2>; readonly range: number };

/** Summary of the last uninterrupted paid engagement, including shots with no visible result. */
export interface IEngagement
{
    readonly Started: number;
    readonly Last: number;
    readonly Mounts: number;
    readonly Paid_s: number;
    readonly Nearest: DefenceTarget;
}

/** A paid shot and its single draw. Only the encounter can apply an interception. */
export interface DefenceAttempt
{
    readonly mount: number;
    readonly target: DefenceTarget;
    readonly paid: number;
    readonly success: boolean;
}

const NONE: readonly DefenceAttempt[] = Object.freeze([]);

/** Installed group. All ready magazines compete for one reserve in stable mount order. */
export class PointDefence extends SubSystem<DefenceSpec>
{
    private _mounts: DefenceMount[] = [];
    private _reserve = 0;
    private _state: DefenceState | null = null;
    private _firing = false;
    private _engagement: IEngagement | null = null;

    public get Firing(): boolean { return this._firing; }
    public get Engagement(): IEngagement | null { return this._engagement; }

    public constructor(spec: DefenceSpec)
    {
        super(spec);
        this.Issue(this.Capacity);
    }

    public get Capacity(): number
    {
        const set = this.spec.set;
        return set.mounts * set.magazine_s + set.reserve_s;
    }

    public get Loaded(): number { return this._mounts.reduce((sum, mount) => sum + mount.Loaded, 0); }
    public get Total(): number { return this.Loaded + this._reserve; }
    public get Reserve(): number { return this._reserve; }
    public get Range(): number { return this.spec.set.range_km; }

    public get State(): DefenceState
    {
        return this._state ??= Object.freeze({
            mounts: Object.freeze(this._mounts.map(mount => mount.State)), reserve_s: this._reserve,
        });
    }

    /** Commission a load or replenish at a berth. Mounts are filled first, clearing their deadlines. */
    public Issue(seconds: number): void
    {
        if (!Number.isFinite(seconds) || seconds < 0 || seconds > this.Capacity) throw new RangeError('Invalid PDS load');
        const set = this.spec.set;
        let left = seconds;
        this._mounts = Array.from({ length: set.mounts }, () =>
        {
            const loaded = Math.min(set.magazine_s, left);
            left -= loaded;
            return new DefenceMount({ ammo_s: loaded, reloadUntil: 0 });
        });
        this._firing = false;
        this._engagement = null;
        this._reserve = left;
        this._state = null;
    }

    public Supply(seconds: number): number
    {
        if (!Number.isFinite(seconds) || seconds < 0) throw new RangeError('Invalid PDS delivery');
        const before = this.Total;
        const after = Math.min(this.Capacity, before + seconds);
        if (after > before)
        {
            const summary = this._engagement;
            this.Issue(after);
            this._engagement = summary;
        }
        return after - before;
    }

    /** Load an exact boundary state for a scenario or a copy, including competing reloads. */
    public RestoreLoad(state: DefenceState): void
    {
        const { mounts, reserve_s: reserve } = state;
        const set = this.spec.set;
        if (mounts.length !== set.mounts || !Number.isFinite(reserve) || reserve < 0 || reserve > set.reserve_s
            || mounts.some(m => !Number.isFinite(m.ammo_s) || m.ammo_s < 0 || m.ammo_s > set.magazine_s
                || !Number.isFinite(m.reloadUntil) || m.reloadUntil < 0 || m.ammo_s > 0 && m.reloadUntil !== 0))
            throw new RangeError('Invalid PDS boundary state');
        this._mounts = mounts.map(m => new DefenceMount(m));
        this._firing = false;
        this._engagement = null;
        this._reserve = reserve;
        this._state = null;
    }

    public Update(time: number, dt: number, targets: readonly IDefenceContact[], draw: () => number): readonly DefenceAttempt[]
    {
        if (!Number.isFinite(dt) || dt <= 0 || !Number.isFinite(time) || time < 0)
            throw new RangeError('Invalid defence interval');
        const previous = this._firing ? this._engagement : null;
        this._firing = false;
        const effectiveness = this.effectiveness();
        if (effectiveness <= 0 || !this._mounts.length) return NONE;
        this.Service(time, effectiveness);
        if (!targets.length) return NONE;

        const tti = (t: DefenceTarget): number =>
        {
            if (t.range === 0) return 0;
            const closing = t.radial !== null && t.radial < 0 ? -t.radial : 0;
            return closing > 0 ? t.range / closing : Infinity;
        };
        const ordered = targets.filter((t): t is DefenceTarget => t.reason === eDefenceReason.Inbound && t.reference !== 0
            && DefencePicture.Current(t.measuredAt, t.validUntil, time)
            && t.range !== null && t.range >= 0 && t.range <= this.Range && t.centre !== null
            && Number.isFinite(t.centre.x) && Number.isFinite(t.centre.y))
            .sort((a, b) => tti(a) - tti(b) || a.range - b.range || a.reference - b.reference);
        const eligible: DefenceTarget[] = [];
        const seen = new Set<number>();
        for (const candidate of ordered)
        {
            if (seen.has(candidate.reference)) continue;
            seen.add(candidate.reference);
            eligible.push(candidate);
        }
        if (!eligible.length) return NONE;
        const attempts: DefenceAttempt[] = [];
        let assigned = 0;
        for (const [index, mount] of this._mounts.entries())
        {
            if (!mount.Ready) continue;
            const target = eligible[assigned++ % eligible.length];
            const paid = mount.Fire(dt);
            this._state = null;
            const success = draw() < -Math.expm1(-this.spec.set.killRate_s * effectiveness * paid);
            attempts.push({ mount: index, target, paid, success });
        }
        if (attempts.length)
        {
            this._firing = true;
            this._engagement = Object.freeze({
                Started: previous?.Started ?? time - dt, Last: time, Mounts: attempts.length,
                Paid_s: (previous?.Paid_s ?? 0) + attempts.reduce((sum, attempt) => sum + attempt.paid, 0),
                Nearest: attempts[0].target,
            });
        }
        return attempts;
    }

    public CreateView(lost: boolean): DefenceReadout
    {
        return {
            range_km: this.Range,
            mounts: this._mounts.length,
            ready: this._mounts.filter(mount => mount.Ready).length,
            reloading: this._mounts.filter(mount => mount.Reloading).length,
            loaded_s: this.Loaded, reserve_s: this._reserve,
            effectiveness: lost ? 0 : this.effectiveness(),
            firing: !lost && this._firing, engagement: this._engagement,
        };
    }

    public override copy(): PointDefence
    {
        const copy = this.copyStateTo(new PointDefence(this.spec));
        copy.RestoreLoad(this.State);
        copy._firing = this._firing;
        copy._engagement = this._engagement;
        return copy;
    }

    private Service(time: number, effectiveness: number): void
    {
        const set = this.spec.set;
        for (const mount of this._mounts)
        {
            if (mount.Ready) continue;
            const available = Math.min(set.magazine_s, this._reserve);
            this._reserve -= mount.Service(time, set.reload_s / effectiveness, available);
            this._state = null;
        }
    }
}
