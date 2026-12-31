import { GuidanceFactory } from '../guidance/GuidanceFactory';
import type { TorpedoGuidance } from '../guidance/TorpedoGuidance';
import { TorpedoComponent } from './TorpedoComponent';
import { eFixSource, eGuidanceMode, eGuidanceState, eNavigationPhase, ePastEstimate, eTorpedoComponent } from '../enums';
import type { RoundState } from './RoundState';
import type { DatedPoint } from '../guidance/AimPoint';
import { SeekerContact } from './SeekerContact';
import { FlightControl, type IFlightCommand } from './FlightControl';
import type { GuidanceUpdate } from '../guidance/GuidanceMessages';
import type { ReceiverObservation } from './Seeker';
import { ThrustProfile } from './ThrustProfile';
import { TargetEstimate } from '../guidance/TargetEstimate';
import { GuidanceFit } from '../catalog/GuidanceFit';
import type { TorpedoBlueprint } from '../catalog/TorpedoBlueprint';
import { WEAPON_TUNING } from '../tuning';
import { angleOf, dot, fromAngle, length, sub, type Vec2 } from '../../vec';

type Aim = RoundState['aim'];
type SavedFix = Readonly<Pick<RoundState, 'aim' | 'guidanceState' | 'held' | 'lastSource' | 'sourceTime'
    | 'terminalBearing_rad' | 'completedAt' | 'homing' | 'virtualHoming' | 'passed' | 'rangedAt' | 'rangeHeld' | 'mode'>>;
type Flight = Readonly<Pick<RoundState, 'pos' | 'vel' | 'launchVelocity' | 'deltaVLeft' | 'armed' | 'mode'
    | 'homing' | 'virtualHoming' | 'passed' | 'aim'>>;
type GuidanceModel = Pick<TorpedoBlueprint, 'law' | 'navigationConstant' | 'link' | 'midcourse' | 'motor' | 'fuse'>;

/** The computer steers from the last accepted fix. Receiving an update and using it are separate events. */
export class GuidanceComputer extends TorpedoComponent
{
    private readonly _model: GuidanceModel;
    private readonly _guidance: TorpedoGuidance;
    private _aim: Aim;
    private _state: eGuidanceState;
    private _passed: boolean;
    private _terminalBearing: number | undefined;
    private _lastSource: eFixSource;
    private _sourceTime: number;
    private _rangedAt: number | null;
    private _rangeHeld: boolean;

    public constructor(model: GuidanceModel, state: SavedFix)
    {
        super(eTorpedoComponent.Computer);
        this._model = model;
        this._terminalBearing = state.terminalBearing_rad;
        this._guidance = GuidanceFactory.Create(model);
        this._state = state.guidanceState ?? (state.held ? eGuidanceState.Memory : eGuidanceState.Search);
        this._lastSource = state.lastSource ?? eFixSource.Cue;
        const aim = state.aim;
        this._sourceTime = state.sourceTime ?? aim.time;
        if (aim.bearing)
        {
            if (this.NeedsCommandPoint) this._state = eGuidanceState.Waiting;
            const local = this._state === eGuidanceState.Track && this._lastSource === eFixSource.Receiver
                && SeekerContact.HasTarget(state) && this._sourceTime === aim.time
                && (state.completedAt === undefined || state.completedAt === aim.time);
            const { Angle_rad, Rate_rad_s } = aim.bearing;
            const bearing = state.mode === eGuidanceMode.Infrared ? { Angle_rad, Rate_rad_s } : aim.bearing;
            this._aim = local ? TargetEstimate.Local(bearing, aim.time, aim.close === true)
                : TargetEstimate.Direction(aim.bearing.Angle_rad, aim.time);
            this._rangedAt = null;
            this._rangeHeld = this._passed = false;
        }
        else
        {
            this._aim = GuidanceComputer.CopyPoint(aim);
            this._passed = state.passed === true;
            this._rangedAt = state.rangedAt !== undefined ? state.rangedAt : this._sourceTime;
            this._rangeHeld = state.rangeHeld ?? this._rangedAt === this._sourceTime;
        }
    }

    public get Guidance(): TorpedoGuidance { return this._guidance; }
    public get Aim(): Aim { return this._aim; }
    public get State(): eGuidanceState { return this._state; }
    public get Held(): boolean { return GuidanceComputer.HasHeld(this._state, this._lastSource); }
    public get Passed(): boolean { return this._passed; }
    public get LastSource(): eFixSource { return this._lastSource; }
    public get SourceTime(): number { return this._sourceTime; }
    public get RangedAt(): number | null { return this._rangedAt; }
    public get RangeHeld(): boolean { return this._state === eGuidanceState.Track && this._rangeHeld; }

    private get NeedsCommandPoint(): boolean
    {
        return GuidanceFit.CommandOnly(this._model) && GuidanceFit.ComputerNeedsPosition(this._model);
    }

    /** A launch datum can be exhausted without a single in-flight observation. */
    public static HasHeld(state: eGuidanceState, source = eFixSource.Cue): boolean
    {
        return state === eGuidanceState.Waiting ? source !== eFixSource.Cue : state !== eGuidanceState.Search;
    }

    public get TerminalBearing(): number | undefined { return this._terminalBearing; }

    public NavigationPhase(round: Flight): eNavigationPhase
    {
        if (!round.armed) return eNavigationPhase.Initial;
        return this._terminalBearing === undefined ? eNavigationPhase.Midcourse : eNavigationPhase.Terminal;
    }

    /** A ship cue or an unsupported projected point cannot start a burn or redirect it during a gap. */
    private get CanSteerSprint(): boolean
    {
        return this._state === eGuidanceState.Track
            && (this._aim.bearing ? this._lastSource === eFixSource.Receiver : this._rangeHeld);
    }

    /** Decide once at a completed observation boundary. A dry tank never clears the commitment. */
    public PlanBurn(round: Flight): void
    {
        if (!round.armed || this.Failed || round.deltaVLeft <= 0 || !this.CanSteerSprint) return;
        if (this._passed && this._terminalBearing === undefined) return;
        if (this._aim.bearing)
        {
            if (this._terminalBearing !== undefined || this._aim.close)
                this._terminalBearing = this._aim.bearing.Angle_rad;
            return;
        }
        const offset = sub(this._aim.pos, round.pos);
        const range = length(offset);
        if (range === 0) return;
        const closing = dot(offset, sub(round.vel, this._aim.vel)) / range;
        if (this._terminalBearing !== undefined || ThrustProfile.Close(this._model.motor, round.deltaVLeft,
            range, closing, this._model.fuse.proximity_km))
            this._terminalBearing = angleOf(offset);
    }

    public Command(round: Flight, time: number, dt: number): IFlightCommand
    {
        if (this.Failed || round.deltaVLeft <= 0) return FlightControl.Coast;
        const bearing = this._terminalBearing;
        if (bearing === undefined && (this._state === eGuidanceState.Waiting || this._passed && !SeekerContact.HasTarget(round)
            && WEAPON_TUNING.guidance.pastEstimate === ePastEstimate.Coast))
            return FlightControl.Coast;
        const aim = bearing !== undefined && !this.CanSteerSprint ? null : TargetEstimate.Project(round, time - dt);
        return FlightControl.Command(round, aim, dt, this._model.motor, bearing, this._guidance);
    }

    public override Fail(): void
    {
        super.Fail();
        this.LoseSupport();
    }

    /** Drop only the estimate owned by the unavailable channel. */
    public Disconnect(source: eFixSource): void
    {
        if (this._lastSource === source) this.LoseSupport();
    }

    /** A different ship track cannot inherit the old track's acceleration history. */
    public Reassign(): void
    {
        this.Disconnect(eFixSource.Ship);
    }

    /** Between sensor looks the ship may project a maintained track. A replay cannot restore a lost one. */
    public Accepts(packet: GuidanceUpdate): boolean
    {
        if (this._state === eGuidanceState.Waiting || (this._state === eGuidanceState.Memory && packet.angle !== undefined))
            return packet.observedAt > this._sourceTime;
        return !this.Held || packet.observedAt > this._sourceTime
            || packet.observedAt === this._sourceTime && this._lastSource === eFixSource.Ship;
    }

    /** Commit at most one fix per boundary. A local observation has priority over ship support. */
    public Update(local: ReceiverObservation | null, packet: GuidanceUpdate | null, time: number, dt: number): void
    {
        if (this.Failed) return;
        if (local)
        {
            this._aim = TargetEstimate.Local(local.Bearing, time, local.Close);
            this._state = eGuidanceState.Track;
            this._sourceTime = time;
            this._lastSource = eFixSource.Receiver;
            return;
        }
        if (!packet)
        {
            this.LoseSupport();
            return;
        }
        const elapsed = packet.observedAt - this._sourceTime;
        if (packet.angle !== undefined)
            this._aim = TargetEstimate.Direction(packet.angle, time);
        else
        {
            // Only the command link can supply a point between independent observations.
            const previous = this._state === eGuidanceState.Track && this._lastSource === eFixSource.Ship
                && !this._aim.bearing ? this._aim : null;
            this._aim = GuidanceComputer.CopyPoint(this._guidance.Observe(previous, packet, time, dt, elapsed));
            this._rangedAt = packet.rangedAt;
            this._rangeHeld = packet.rangeHeld;
        }
        if (!this.Held || elapsed > 0) this._state = eGuidanceState.Track;
        this._sourceTime = packet.observedAt;
        this._lastSource = eFixSource.Ship;
    }

    private LoseSupport(): void
    {
        if (this._state !== eGuidanceState.Track) return;
        this._state = eGuidanceState.Memory;
        if (this._aim.bearing)
            this._aim = TargetEstimate.Direction(this._aim.bearing.Angle_rad, this._aim.time);
        else if (this._aim.acceleration) this._aim = Object.freeze({ ...this._aim, acceleration: undefined });
    }

    /** An unconfirmed search point alone cannot prove a miss. CMD has no autonomous acquisition. */
    public Missed(round: Flight, start: Vec2, time: number, dt: number, armedAt: number): boolean
    {
        if (this.Failed) return false;
        if (this._aim.bearing)
        {
            if (!SeekerContact.HasTarget(round) || !round.armed || armedAt >= 1) return false;
            const own = sub(round.vel, round.launchVelocity);
            return dot(own, fromAngle(this._aim.bearing.Angle_rad)) < -round.deltaVLeft;
        }
        // An unsupported point can run out while the fuse is still safe. Only a supported pass can prove a miss.
        if (round.mode !== eGuidanceMode.Command || !this.RangeHeld)
        {
            // A restored link can still carry a projection of the last observation.
            const predicting = this._state === eGuidanceState.Search || this._state === eGuidanceState.Memory;
            if (this.NeedsCommandPoint && predicting && (this._passed || TargetEstimate.Passed(round, start, time, dt)))
            {
                this._state = eGuidanceState.Waiting;
                this._passed = false;
            }
            return false;
        }
        if (TargetEstimate.Passed(round, start, time, dt, armedAt)) this._passed = true;
        if (!this._passed || !round.armed) return false;

        // Give the fuse the full close pass. Even a perfect reversal needs the radial opening speed.
        const separation = sub(round.pos, this._aim.pos);
        const range = length(separation);
        if (range < WEAPON_TUNING.guidance.pastCheck_km) return false;
        return dot(separation, sub(round.vel, this._aim.vel)) > range * round.deltaVLeft;
    }

    private static CopyPoint(aim: DatedPoint): DatedPoint
    {
        return Object.freeze({
            pos: Object.freeze({ ...aim.pos }), vel: Object.freeze({ ...aim.vel }), time: aim.time,
            ...(aim.acceleration ? { acceleration: Object.freeze({ ...aim.acceleration }) } : {}),
        });
    }
}
