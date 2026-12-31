import { eTrackMode } from '../../sensors/enums';
import type { TacticalPicture, PublishedTrack } from '../../sensors/picture/TacticalPicture';
import type { IEchoTransfer } from '../../sensors/units/Cms';
import type { eTubeSize } from '../../ship/enums';
import { angleOf, sub, type Vec2 } from '../../vec';
import type { VesselMotion } from '../../IVessel';
import type { GuidanceUpdate, LaunchRecord, RoundRequest } from '../guidance/GuidanceMessages';
import { SameTime } from '../../clock';
import { TargetEstimate } from '../guidance/TargetEstimate';
import type { MissionBay } from '../bay/MissionBay';
import { eGuidanceMode, eLaunchLock } from '../enums';
import { LaunchChannel } from './LaunchChannel';
import { GuidanceFit } from '../catalog/GuidanceFit';
import { TorpedoCatalogue } from '../catalog/TorpedoCatalogue';
import { WEAPON_TUNING } from '../tuning';

export type FireOrder =
    | { kind: 'launch'; track: number; reference?: number; tube?: number }
    | { kind: 'salvo'; track: number | null; reference?: number; ready?: readonly boolean[] };

export type WeaponControlView = Readonly<Pick<WeaponControlSystem, 'Launches' | 'Salvo' | 'TotalLaunches' | 'LastLaunch'>>;

type ReleasePort = Pick<MissionBay, 'Tubes' | 'TryRelease' | 'effectiveness'>;
type Target = Readonly<{ track: number; reference: number }>;
type Shot = Target & { readonly tube: number | null };
type Salvo = Target & { readonly nextAt: number; readonly pending: readonly number[] };

/** The ship's release and support service. No private tracks and no radar authority. */
export class WeaponControlSystem
{
    private readonly _owner: number;
    private readonly _size: eTubeSize;
    private _singles: readonly Shot[] = Object.freeze([]);
    private _salvo: Salvo | null = null;
    private _totalLaunches = 0;
    private _lastLaunch = -Infinity;

    public constructor(owner: number, size: eTubeSize)
    {
        this._owner = owner;
        this._size = size;
    }

    public get Launches(): readonly Shot[] { return this._singles; }
    public get Salvo(): Salvo | null { return this._salvo; }
    public get TotalLaunches(): number { return this._totalLaunches; }
    public get LastLaunch(): number { return this._lastLaunch; }
    public get Pending(): boolean { return this._singles.length > 0 || this._salvo !== null; }

    public ReserveNumbers(numbers: Set<number>): void
    {
        if (this._salvo) numbers.add(this._salvo.track);
        for (const request of this._singles) numbers.add(request.track);
    }

    public Submit(order: FireOrder, picture: TacticalPicture, bay: Pick<ReleasePort, 'Tubes'>): void
    {
        if (picture.Owner !== this._owner) throw new Error('Foreign tactical picture');
        if (!picture.Available)
        {
            this.CancelAll();
            return;
        }
        if (order.kind === 'salvo') this.CancelSalvo();
        if (order.track === null) return;
        const row = picture.Resolve(order.track, order.reference);
        if (!row || !LaunchChannel.CanDesignate(row)) return;
        const binding = { track: row.number, reference: order.reference ?? row.reference };
        if (order.kind === 'launch')
        {
            this._singles = Object.freeze([...this._singles, Object.freeze({ ...binding, tube: order.tube ?? null })]);
            return;
        }
        const pending = bay.Tubes.flatMap((tube, index) =>
            (!order.ready || order.ready[index]) && tube.loaded && tube.readyAt <= picture.Time ? [index] : []);
        if (pending.length > 0) this._salvo = Object.freeze({ ...binding, nextAt: Math.max(picture.Time, this.NextRelease), pending: Object.freeze(pending) });
    }

    public CancelAll(): void
    {
        this._singles = Object.freeze([]);
        this.CancelSalvo();
    }

    public CancelSalvo(): void { this._salvo = null; }

    /** Only a CMS transfer may move an existing order, even when the number stays the same. */
    public FollowEcho({ From: from, To: to }: IEchoTransfer): void
    {
        const follow = <T extends Target>(request: T): T =>
            request.track === from.number && request.reference === from.reference
                ? Object.freeze({ ...request, track: to.number, reference: to.reference }) : request;
        if (this._singles.length) this._singles = Object.freeze(this._singles.map(follow));
        if (this._salvo) this._salvo = follow(this._salvo);
    }

    /** One release clock for bridge keys, AI orders and a scheduled salvo. Reserve only ready loads. */
    public Update(own: VesselMotion, picture: TacticalPicture, bay: ReleasePort): readonly LaunchRecord[]
    {
        if (picture.Owner !== this._owner) throw new Error('Foreign tactical picture');
        if (!picture.Available || bay.effectiveness() <= 0)
        {
            this.CancelAll();
            return [];
        }
        const released: LaunchRecord[] = [];
        const waiting: Shot[] = [];
        const reserved = new Set<number>();
        for (const shot of this._singles)
        {
            const row = picture.Resolve(shot.track, shot.reference);
            if (!row) continue;
            const eligible = this.Eligible(picture, row, bay, reserved, shot.tube === null ? null : [shot.tube]);
            const tube = eligible[0];
            if (tube === undefined) continue;
            reserved.add(tube);
            if (this.CanRelease(picture.Time)) this.Release(own, picture, row, tube, bay, released);
            else waiting.push(shot.tube === null ? Object.freeze({ ...shot, tube }) : shot);
        }
        this._singles = Object.freeze(waiting);
        const salvo = this._salvo;
        if (salvo)
        {
            const row = picture.Resolve(salvo.track, salvo.reference);
            if (!row || !LaunchChannel.CanDesignate(row)) this.CancelSalvo();
            else
            {
                const pending = this.Eligible(picture, row, bay, reserved, salvo.pending);
                if (pending.length && this.CanRelease(picture.Time))
                {
                    this.Release(own, picture, row, pending[0], bay, released);
                    pending.shift();
                }
                this._salvo = pending.length ? Object.freeze({ ...salvo, pending: Object.freeze(pending),
                    nextAt: this.NextRelease }) : null;
            }
        }
        return Object.freeze(released);
    }

    private get NextRelease(): number { return this._lastLaunch + WEAPON_TUNING.tubes.salvoInterval_s; }

    private CanRelease(time: number): boolean
    {
        return time >= this.NextRelease || SameTime(time, this.NextRelease);
    }

    /** Command support can never carry a physical target ID. */
    public SupportFor(picture: TacticalPicture, request: RoundRequest, observer: Readonly<Vec2>): GuidanceUpdate | null
    {
        if (picture.Owner !== this._owner || request.ownerId !== this._owner || !picture.Available) return null;
        const spec = TorpedoCatalogue.ForRound(request);
        const mode = spec.link?.mode;
        if (request.trackReference === undefined) return null;
        const target = picture.Resolve(request.trackNumber, request.trackReference);
        if (!target) return null;
        const semiActive = mode === eGuidanceMode.SemiActive;
        if (semiActive ? picture.SupportedTarget !== target : mode !== eGuidanceMode.Command) return null;
        // The command stays with the designation even if the beam is following a stronger echo.
        const row = semiActive && picture.Echo !== null ? picture.Resolve(picture.Echo) : target;
        if (!row?.pos || !LaunchChannel.Confirmed(row)) return null;
        const address = { ownerId: this._owner, roundId: request.id, trackNumber: request.trackNumber,
            trackReference: request.trackReference, observedAt: row.observedAt, time: picture.Time };
        if (!GuidanceFit.CommandOnly(spec))
            return Object.freeze({ ...address, angle: angleOf(sub(row.pos, observer)) });
        const rangedAt = this.RangeTime(row);
        const rangeHeld = rangedAt !== null && (row.rangeHeld ?? (row.mode === eTrackMode.Tracking || row.mode === eTrackMode.Acquiring));
        return Object.freeze({ ...address, pos: row.pos, vel: row.vel, rangedAt, rangeHeld });
    }

    private RangeTime(row: PublishedTrack): number | null
    {
        return row.pos && Number.isFinite(row.rangedAt) ? row.rangedAt : null;
    }

    private Aim(row: PublishedTrack, observer: Readonly<Vec2>, time: number, command: boolean): LaunchRecord['aim']
    {
        if (!command || !row.pos)
            return TargetEstimate.Direction(row.pos ? angleOf(sub(row.pos, observer)) : row.bearing, time);
        return Object.freeze({ pos: row.pos, vel: row.vel, time });
    }

    private Eligible(picture: TacticalPicture, row: PublishedTrack, bay: ReleasePort,
        reserved: ReadonlySet<number>, requested: readonly number[] | null): number[]
    {
        const lock = picture.SupportedTarget === row ? eLaunchLock.Held : eLaunchLock.None;
        const eligible: number[] = [];
        const tubes = bay.Tubes;
        for (const [index, tube] of tubes.entries())
        {
            if (reserved.has(index) || (requested && !requested.includes(index))) continue;
            if (!tube.loaded || tube.readyAt > picture.Time) continue;
            const model = TorpedoCatalogue.Get(tube.loaded, this._size);
            if (LaunchChannel.Evaluate(model, row, lock, picture.Available).canRelease) eligible.push(index);
        }
        return eligible;
    }

    private Release(own: VesselMotion, picture: TacticalPicture, row: PublishedTrack, index: number,
        bay: ReleasePort, released: LaunchRecord[]): void
    {
        const expected = bay.Tubes[index]?.loaded;
        if (!expected) return;

        const pos = Object.freeze({ ...own.pos });
        const vel = Object.freeze({ ...own.vel });
        const model = TorpedoCatalogue.Get(expected, this._size);
        const aim = this.Aim(row, pos, picture.Time, GuidanceFit.CommandOnly(model));
        const finite = aim.bearing ? Number.isFinite(aim.bearing.Angle_rad)
            : [aim.pos.x, aim.pos.y, aim.vel.x, aim.vel.y].every(Number.isFinite);
        if (!finite || ![picture.Time, pos.x, pos.y, vel.x, vel.y].every(Number.isFinite)) return;
        const type = bay.TryRelease(index, expected, picture.Time);
        if (!type) return;
        this._lastLaunch = picture.Time;
        released.push(Object.freeze({ ownerId: this._owner, trackNumber: row.number, trackReference: row.reference,
            launchNumber: ++this._totalLaunches,
            type, size: this._size, pos, vel, aim, launched: picture.Time,
            sourceTime: row.observedAt, ...(!aim.bearing && { rangedAt: this.RangeTime(row) }) }));
    }

    /** Requests and pending masks are immutable. Replacing either queue affects only this owner. */
    public Clone(): WeaponControlSystem
    {
        const copy = new WeaponControlSystem(this._owner, this._size);
        copy._singles = this._singles;
        copy._salvo = this._salvo;
        copy._totalLaunches = this._totalLaunches;
        copy._lastLaunch = this._lastLaunch;
        return copy;
    }

    public CreateView(): WeaponControlView
    {
        return Object.freeze({ Launches: this._singles, Salvo: this._salvo, TotalLaunches: this._totalLaunches,
            LastLaunch: this._lastLaunch });
    }
}
