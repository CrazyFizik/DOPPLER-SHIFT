import type { ISectionIntegrity, IVessel, VesselMotion } from '../../IVessel';
import type { ISectionHit } from '../../VesselSection';
import { TorpedoBattery } from './TorpedoBattery';
import { TorpedoHull } from './TorpedoHull';
import { add, scale, type Vec2 } from '../../vec';
import { eDisarmReason, eFixSource, eTorpedoComponent, eGuidanceMode, eGuidanceState, type eNavigationPhase, eRoundEnd, eRoundFormat, type eThrustPhase } from '../enums';
import { positionAt } from '../physics/stepGeometry';
import type { RoundState } from './RoundState';
import { GuidanceFit } from '../catalog/GuidanceFit';
import type { TorpedoBlueprint, TorpedoType } from '../catalog/TorpedoBlueprint';
import type { eTubeSize } from '../../ship/enums';
import { TorpedoCatalogue } from '../catalog/TorpedoCatalogue';
import { WEAPON_TUNING } from '../tuning';
import { SameTime } from '../../clock';
import type { GuidanceUpdate, LaunchRecord, RoundRequest } from '../guidance/GuidanceMessages';
import { FragmentWarhead } from './FragmentWarhead';
import type { TorpedoGuidance } from '../guidance/TorpedoGuidance';
import { GuidanceComputer } from './GuidanceComputer';
import { PropellantTank } from './PropellantTank';
import { ProximityFuse, type BodyPath, type FuseScene } from './ProximityFuse';
import { Seeker, type ReceiverScene } from './Seeker';
import { TorpedoMotor } from './TorpedoMotor';
import { GuidanceLink } from './GuidanceLink';

export interface RoundInputs extends ReceiverScene
{
    readonly update: GuidanceUpdate | null;
}

interface FlightSegment
{
    readonly time: number;
    readonly dt: number;
    readonly start: Readonly<Vec2>;
    readonly startVelocity: Readonly<Vec2>;
}

/** The full travelled chord remains available until every possible earlier event is known. */
export interface IRoundPass
{
    readonly Start: Readonly<Vec2>;
    readonly End: Readonly<Vec2>;
    readonly StartVelocity: Readonly<Vec2>;
    readonly EndVelocity: Readonly<Vec2>;
    readonly ArmedAt: number;
    readonly BurstAt: number;
}

export interface RoundOutcome
{
    readonly kind: eRoundEnd;
    readonly time: number;
    readonly pos: Readonly<Vec2>;
    readonly vel: Readonly<Vec2>;
    readonly fraction: number;
    readonly reason: eDisarmReason | null;
}

/** A single autonomous flight. The round has no reference to its ship, target or encounter. */
export class Torpedo implements IVessel
{
    private readonly _id: number;
    private readonly _owner: number;
    private readonly _serial: number;
    private readonly _launched: number;
    private readonly _launchVelocity: Readonly<Vec2>;
    private readonly _type: TorpedoType;
    private readonly _size: eTubeSize;
    private readonly _model: TorpedoBlueprint;
    private readonly _hull: TorpedoHull;
    private readonly _battery: TorpedoBattery;
    private readonly _motor: TorpedoMotor;
    private readonly _tank: PropellantTank;
    private readonly _computer: GuidanceComputer;
    private readonly _seeker: Seeker | null;
    private readonly _link: GuidanceLink | null;
    private _commanded: boolean;
    private readonly _fuse: ProximityFuse;
    private readonly _warhead: FragmentWarhead;
    private readonly _number: number;
    private readonly _reference?: number;
    private _pos: Readonly<Vec2>;
    private _vel: Readonly<Vec2>;
    private _segment: FlightSegment | null = null;
    private _completed: number | null;
    private _outcome: RoundOutcome | null = null;
    private _burstClaimed = false;

    private constructor(state: Readonly<RoundState>)
    {
        const model = TorpedoCatalogue.ForRound(state);
        Torpedo.Validate(state, model);
        this._model = model;
        this._id = state.id;
        this._owner = state.ownerId;
        this._serial = state.launchNumber;
        this._launched = state.launched;
        this._launchVelocity = Object.freeze({ ...state.launchVelocity });
        this._type = state.type;
        this._size = state.size;
        this._number = state.trackNumber;
        this._reference = state.trackReference;
        this._pos = Object.freeze({ ...state.pos });
        this._vel = Object.freeze({ ...state.vel });
        this._completed = state.completedAt ?? null;

        const { throttle = state.burning ? 1 : 0 } = state;
        this._motor = new TorpedoMotor(model.motor, throttle, state.thrustPhase);
        if (this._motor.Burning !== state.burning) throw new RangeError('Inconsistent torpedo burn state');
        this._tank = new PropellantTank({
            deltaV_kms: model.motor.deltaV_kms, propellant_kg: model.tank.propellant_kg, exhaust_kms: model.motor.exhaust_kms,
        }, state.deltaVLeft, state.dryAt ?? null);
        this._computer = new GuidanceComputer(model, state);
        const command = GuidanceFit.CommandOnly(model);
        this._seeker = command ? null : new Seeker(model, state);
        this._link = command ? new GuidanceLink(state.lastUpdate ?? null) : null;
        this._commanded = command && state.mode === eGuidanceMode.Command;
        if (!this._seeker && (state.homing !== null || state.virtualHoming != null))
            throw new RangeError('Command guidance has no physical acquisition');
        this._fuse = new ProximityFuse(model.fuse, state);
        this._warhead = new FragmentWarhead(model);
        this._battery = new TorpedoBattery(model.battery_kg);
        // Stable fitting order for seeded damage. Optional channels are installed only once.
        this._hull = new TorpedoHull(model.structure_kg, [
            this._motor, this._tank, this._computer, this._link, this._seeker, this._battery, this._fuse, this._warhead,
        ], state);
        if (this.Disabled || this._tank.Failed && (this.deltaVLeft !== 0 || this.dryAt === undefined))
            throw new RangeError('Invalid live torpedo equipment');
        if (state.FailedComponents?.length) this.ApplyFaults(this._completed ?? this._launched);
        if (state.terminalBearing_rad !== undefined && (!this.armed || !Number.isFinite(state.terminalBearing_rad)))
            throw new RangeError('Invalid terminal bearing');
        // A completed snapshot already records its decision. Only a staged flight starts between observations.
        if (this._completed === null && !this._motor.Failed) this._computer.PlanBurn(this);
    }

    public static Launch(id: number, launch: LaunchRecord): Torpedo
    {
        if (launch.aim.time !== launch.launched) throw new RangeError('Launch cue must match the release time');
        const model = TorpedoCatalogue.ForRound(launch);
        if (launch.aim.bearing && GuidanceFit.ComputerNeedsPosition(model))
            throw new RangeError('The fitted computer requires a target position');
        return new Torpedo({ ...launch, id, launchVelocity: launch.vel, deltaVLeft: model.motor.deltaV_kms,
            mode: model.seeker.semiActive ? eGuidanceMode.SemiActive : null, seekerOn: !GuidanceFit.CommandOnly(model),
            burning: false, homing: null, closest: null });
    }

    /** Restore a completed live state, including a deliberately arranged encounter. */
    public static Restore(state: Readonly<RoundState>): Torpedo
    {
        const type = TorpedoCatalogue.SavedFamily(state.type, state.format);
        // Older radar saves have no release axis. Keep the last direction as a cue, never a live ship fix.
        if (state.seekerAxis_rad === undefined && (type === 'sarh' || type === 'dual'))
        {
            const memory = state.seekerAcquired === true;
            return new Torpedo({ ...state, type, lastUpdate: undefined,
                FailedComponents: state.FailedComponents?.filter(part => part !== eTorpedoComponent.Link),
                ...(state.lastSource === eFixSource.Ship && {
                    lastSource: eFixSource.Cue, held: memory,
                    guidanceState: memory ? eGuidanceState.Memory : eGuidanceState.Search,
                }) });
        }
        return new Torpedo(type === state.type ? state : { ...state, type });
    }

    /* eslint-disable @typescript-eslint/naming-convention -- Preserve the existing read-only round and signature contracts. */
    public get id(): number { return this._id; }
    public get ownerId(): number { return this._owner; }
    public get launchNumber(): number { return this._serial; }
    public get launched(): number { return this._launched; }
    public get completedAt(): number | undefined { return this._completed ?? undefined; }
    public get launchVelocity(): Readonly<Vec2> { return this._launchVelocity; }
    public get type(): TorpedoType { return this._type; }
    public get size(): eTubeSize { return this._size; }
    public get trackNumber(): number { return this._number; }
    public get trackReference(): number | undefined { return this._reference; }
    public get pos(): Readonly<Vec2> { return this._pos; }
    public get vel(): Readonly<Vec2> { return this._vel; }
    public get deltaVLeft(): number { return this._tank.Remaining; }
    public get burning(): boolean { return this._motor.Burning; }
    public get dryAt(): number | undefined { return this._tank.DryAt ?? undefined; }
    public get armed(): boolean { return !this.Disabled && this._fuse.Armed; }
    public get closest(): RoundState['closest'] { return this._fuse.Closest; }
    public get mode(): eGuidanceMode | null
    {
        if (this._seeker && !this._seeker.Failed) return this._seeker.Mode;
        return this._commanded ? eGuidanceMode.Command : null;
    }
    public get seekerOn(): boolean { return this._seeker?.Enabled ?? false; }
    public get homing(): number | null { return this._seeker?.Target ?? null; }
    public get virtualHoming(): number | null { return this._seeker?.Echo ?? null; }
    public get virtualSourceId(): number | null { return this._seeker?.Repeater ?? null; }
    public get aim(): RoundState['aim'] { return this._computer.Aim; }
    public get held(): boolean { return this._computer.Held; }
    public get passed(): boolean { return this._computer.Passed; }
    /* eslint-enable @typescript-eslint/naming-convention */

    public get Sections(): readonly ISectionIntegrity[] { return this._hull.Sections; }
    public get InstalledComponents(): readonly eTorpedoComponent[] { return this._hull.Installed; }
    public get FailedComponents(): readonly eTorpedoComponent[] { return this._hull.Failed; }
    private get Disabled(): boolean
    {
        return this._hull.Broken || !this._battery.Powered || this._fuse.Failed || this._warhead.Failed;
    }

    public get PropellantKg(): number { return this._tank.PropellantKg; }
    public get NavigationPhase(): eNavigationPhase { return this._computer.NavigationPhase(this); }
    public get ThrustPhase(): eThrustPhase { return this._motor.Phase; }
    public get Throttle(): number { return this._motor.Throttle; }
    public get Warhead(): FragmentWarhead { return this._warhead; }
    /** Distances in km. The fuse and warhead own the fitted values. */
    public get ProximityRadius(): number { return this._fuse.ProximityRadius; }
    public get ClosestApproachRadius(): number { return this._fuse.ClosestApproachRadius; }
    public get FragmentationRadius(): number { return this._warhead.FragmentationRadius; }
    public get ArmingDistance(): number { return ProximityFuse.ArmingRange(this.FragmentationRadius); }
    public get Outcome(): RoundOutcome | null { return this._outcome; }
    public get HasSeeker(): boolean { return this._seeker !== null; }
    public get NeedsBeam(): boolean { return !!this._model.seeker.semiActive && !this._seeker?.Failed; }
    public get Linked(): boolean { return this._link !== null && !this._link.Failed; }
    public get LastShipUpdate(): number | null { return this._link?.ReceivedAt ?? null; }
    public get Guidance(): TorpedoGuidance { return this._computer.Guidance; }
    public get GuidanceState(): eGuidanceState { return this._computer.State; }
    public get SeekerState(): eGuidanceState | null { return this._seeker?.Enabled ? this._seeker.State : null; }
    public get LastSource(): eFixSource { return this._computer.LastSource; }
    public get SourceTime(): number { return this._computer.SourceTime; }
    public get RangedAt(): number | null { return this._computer.RangedAt; }
    public get RangeHeld(): boolean { return this._computer.RangeHeld; }

    public CaptureMotion(): VesselMotion
    {
        return { pos: { ...this._pos }, vel: { ...this._vel } };
    }

    public Request(): RoundRequest
    {
        return Object.freeze({ id: this._id, ownerId: this._owner, trackNumber: this._number,
            trackReference: this._reference, type: this._type, size: this._size });
    }

    /** A live charge may still coast and burst after losing the entire guidance chain. */
    public ApplyDamage(points: number, draw: () => number, time = this._completed ?? this._launched):
        (ISectionHit & { readonly lost: boolean }) | null
    {
        if (this._outcome || this.Disabled || !(points > 0)) return null;
        const hit = this._hull.TakeHit(points, draw);
        if (hit.failureProbability > 0) this.ApplyFaults(time);
        return { ...hit, lost: this.Disabled };
    }

    private ApplyFaults(time: number): void
    {
        if (this._tank.Failed) this._tank.Drain(time);
        if (this._link?.Failed)
        {
            this._commanded = false;
            this._computer.Disconnect(eFixSource.Ship);
        }
        if (this._seeker?.Failed) this._computer.Disconnect(eFixSource.Receiver);
    }

    /** Apply one semi-implicit flight step from the last completed estimate. */
    public AdvanceFlight(time: number, dt: number): boolean
    {
        this.CheckTime(time, dt);
        if (this._segment) throw new Error('Flight segment not consumed');
        if (time === this._launched) return false;
        const command = this._computer.Command(this, time, dt);
        const applied = this._motor.Burn(command, this._tank, time, dt);
        this._segment = { time, dt, start: this._pos, startVelocity: this._vel };
        this._vel = Object.freeze(add(this._vel, scale(applied, dt)));
        this._pos = Object.freeze(add(this._pos, scale(this._vel, dt)));
        return true;
    }

    /** Standalone flight uses the same two phases when no other round can intervene. */
    public Update(time: number, dt: number, inputs: RoundInputs, scene: FuseScene, draw: () => number): RoundOutcome | null
    {
        const pass = this.Prepare(time, dt, inputs, scene, draw);
        if (!pass) return null;
        return pass.BurstAt <= 1 ? this.Finish(eRoundEnd.Burst, pass.BurstAt) : this.Finish();
    }

    /** Consume the receiver sample once. A new release has no travelled interval. */
    public Prepare(time: number, dt: number, inputs: RoundInputs, scene: FuseScene, draw: () => number): IRoundPass | null
    {
        this.CheckTime(time, dt);
        const segment = this._segment;
        if (segment ? segment.time !== time || segment.dt !== dt : time !== this._launched)
            throw new Error('Update requires the matching flight interval');

        const delivered = this._link?.Receive(this, inputs.update, time) ?? null;
        const support = delivered && this._computer.Accepts(delivered) ? delivered : null;
        const local = this._seeker?.Sample(this, inputs, time, dt) ?? null;
        this._commanded = support !== null;
        this._computer.Update(local, support, time, dt);
        this._completed = time;
        if (!segment)
        {
            if (!this._motor.Failed) this._computer.PlanBurn(this);
            return null;
        }
        const at = this._fuse.Sample(segment.start, this._pos, this, time, dt, scene, draw);
        return Object.freeze({
            Start: segment.start, End: this._pos, StartVelocity: segment.startVelocity, EndVelocity: this._vel,
            ArmedAt: this._fuse.ArmedAt, BurstAt: at,
        });
    }

    /** Test a moving neighbour after the encounter has prepared all paths for this interval. */
    public CheckPass(other: BodyPath, presentFrom: number): number
    {
        if (!this._segment || this._completed !== this._segment.time) throw new Error('No prepared flight interval');
        return this._fuse.Vessel(this._segment.start, this._pos, other, presentFrom);
    }

    /** Resolve exactly one prepared interval. Only survivors can miss or expire at its end. */
    public Finish(kind: eRoundEnd.Burst | eRoundEnd.Intercepted | null = null, at = 1): RoundOutcome | null
    {
        const segment = this._segment;
        if (!segment || this._completed !== segment.time) throw new Error('No prepared flight interval');
        if (!(at >= 0 && at <= 1) || (kind === null && at !== 1) || (kind === eRoundEnd.Burst && at < this._fuse.ArmedAt))
            throw new RangeError('Invalid physical event');
        this._segment = null;
        const { time, dt } = segment;
        if (kind !== null)
        {
            if (at < 1)
            {
                this._pos = Object.freeze(positionAt(segment.start, this._pos, at));
                this._vel = Object.freeze(positionAt(segment.startVelocity, this._vel, at));
                this._tank.TruncateDraw(at);
                this._fuse.Truncate(at);
            }
            return this.End(kind, time - dt + at * dt, at, null);
        }
        if (this._computer.Missed(this, segment.start, time, dt, this._fuse.ArmedAt))
            return this.End(eRoundEnd.Miss, time, 1, null);
        // Finish the last swept interval before safing. The first deadline owns the report.
        const { TTL_max_s, TTL_s } = WEAPON_TUNING.lifetime;
        const limit = this._launched + TTL_max_s;
        const fuel = this._tank.DryAt === null ? Infinity : this._tank.DryAt + TTL_s;
        const deadline = Math.min(limit, fuel);
        if (time >= deadline || SameTime(time, deadline))
            return this.End(eRoundEnd.Expired, time, 1, fuel <= limit ? eDisarmReason.Fuel : eDisarmReason.Lifetime);
        if (!this._motor.Failed) this._computer.PlanBurn(this);
        return null;
    }

    /** The encounter may apply a physical burst only once, even if the same result is queued twice. */
    public ClaimBurst(): RoundOutcome | null
    {
        if (this._outcome?.kind !== eRoundEnd.Burst || this._burstClaimed) return null;
        this._burstClaimed = true;
        return this._outcome;
    }

    public Intercept(id: number, time: number): RoundOutcome | null
    {
        if (id !== this._id || this._outcome || this._segment || this._completed !== time) return null;
        return this.End(eRoundEnd.Intercepted, time, 1, null);
    }

    public Snapshot(): Readonly<RoundState>
    {
        if (this._segment || this._outcome || this.Disabled) throw new Error('Only a live round at an interval boundary can be restored');
        return Object.freeze({
            format: eRoundFormat.Split, frameIntegrity: this._hull.Integrity, FailedComponents: this.FailedComponents,
            ...this.Request(), launchNumber: this._serial, launched: this._launched, launchVelocity: this._launchVelocity,
            pos: this._pos, vel: this._vel, deltaVLeft: this.deltaVLeft, burning: this.burning, throttle: this.Throttle, dryAt: this.dryAt,
            terminalBearing_rad: this._computer.TerminalBearing,
            thrustPhase: this.ThrustPhase, armed: this.armed, closest: this.closest, mode: this.mode, seekerOn: this.seekerOn, homing: this.homing,
            virtualHoming: this.virtualHoming, virtualSourceId: this.virtualSourceId,
            seekerAcquired: this._seeker?.Acquired,
            ...(this._seeker && { seekerAxis_rad: this._seeker.Axis_rad }),
            aim: this.aim, held: this.held, guidanceState: this.GuidanceState, completedAt: this.completedAt,
            lastUpdate: this.LastShipUpdate ?? undefined, lastSource: this.LastSource, sourceTime: this.SourceTime,
            ...(!this.aim.bearing && { passed: this.passed, rangedAt: this.RangedAt, rangeHeld: this.RangeHeld }),
        });
    }

    private End(kind: eRoundEnd, time: number, fraction: number, reason: eDisarmReason | null): RoundOutcome
    {
        this._outcome = Object.freeze({ kind, time, pos: this._pos, vel: this._vel, fraction, reason });
        return this._outcome;
    }

    private CheckTime(time: number, dt: number): void
    {
        if (this._outcome || this.Disabled || !Number.isFinite(time) || !Number.isFinite(dt) || dt <= 0 || time < this._launched
            || (this._completed !== null && time <= this._completed))
            throw new Error('Invalid or repeated flight interval');
    }

    private static Validate(state: Readonly<RoundState>, model: TorpedoBlueprint): void
    {
        if (![state.id, state.launchNumber].every(value => Number.isSafeInteger(value) && value > 0)
            || !Number.isSafeInteger(state.ownerId) || !Number.isSafeInteger(state.trackNumber)
            || state.trackReference !== undefined && !Number.isSafeInteger(state.trackReference))
            throw new RangeError('Invalid launch identity');
        if (state.mode !== null && state.mode !== model.link?.mode && !GuidanceFit.Modes(model).includes(state.mode))
            throw new RangeError('Guidance channel absent from fitted torpedo');
        if (!GuidanceFit.CommandOnly(model) && (state.lastSource === eFixSource.Ship || state.lastUpdate !== undefined))
            throw new RangeError('Only a command receiver can hold a ship update');
        const vectors = [state.pos, state.vel, state.launchVelocity];
        const aim = state.aim;
        if (aim.bearing)
        {
            const signal = aim.bearing;
            if (!Number.isFinite(signal.Angle_rad) || signal.Rate_rad_s !== null && !Number.isFinite(signal.Rate_rad_s)
                || signal.Radial_kms !== undefined && !Number.isFinite(signal.Radial_kms)
                || aim.close !== undefined && typeof aim.close !== 'boolean') throw new RangeError('Invalid sight line');
        }
        else
        {
            if (!GuidanceFit.CommandOnly(model)) throw new RangeError('A directional round requires a bearing');
            vectors.push(aim.pos, aim.vel);
            if (aim.acceleration) vectors.push(aim.acceleration);
        }
        if (vectors.some(v => !v || !Number.isFinite(v.x) || !Number.isFinite(v.y))
            || !Number.isFinite(state.launched) || !Number.isFinite(state.aim.time) || state.aim.time < state.launched)
            throw new RangeError('Invalid motion or launch cue');
        if (state.homing !== null && state.virtualHoming != null || (state.virtualSourceId != null) !== (state.virtualHoming != null))
            throw new RangeError('Inconsistent seeker acquisition');
        if (state.completedAt !== undefined && (!Number.isFinite(state.completedAt) || state.completedAt < state.launched))
            throw new RangeError('Invalid completed interval');
        if (state.sourceTime !== undefined && (!Number.isFinite(state.sourceTime) || state.sourceTime > state.aim.time))
            throw new RangeError('Invalid source time');
        if (!aim.bearing && state.rangedAt != null && (!Number.isFinite(state.rangedAt) || state.rangedAt > (state.sourceTime ?? state.aim.time)))
            throw new RangeError('Invalid range observation time');
        if (!aim.bearing && state.rangeHeld && state.rangedAt === null) throw new RangeError('Missing range observation time');
        if (state.guidanceState !== undefined && (!Object.values(eGuidanceState).includes(state.guidanceState)
            || state.held !== undefined && state.held !== GuidanceComputer.HasHeld(state.guidanceState, state.lastSource)))
            throw new RangeError('Inconsistent guidance state');
    }
}
