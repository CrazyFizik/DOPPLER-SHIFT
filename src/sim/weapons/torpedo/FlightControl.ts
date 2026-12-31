import { add, dot, fromAngle, length, scale, sub, type Vec2 } from '../../vec';
import { eThrustPhase } from '../enums';
import type { Aim } from '../guidance/AimPoint';
import { TargetEstimate } from '../guidance/TargetEstimate';
import type { TorpedoGuidance } from '../guidance/TorpedoGuidance';
import type { TorpedoBlueprint } from '../catalog/TorpedoBlueprint';
import type { RoundState } from './RoundState';
import { ThrustProfile } from './ThrustProfile';

type Motor = TorpedoBlueprint['motor'];
type Flight = Readonly<Pick<RoundState, 'pos' | 'vel' | 'launchVelocity' | 'deltaVLeft' | 'armed'>>;

export interface IFlightCommand
{
    readonly Acceleration: Vec2;
    readonly Phase: eThrustPhase;
}

/** One fitted law supplies the turn. One motor budget covers the turn and any additional forward thrust. */
export class FlightControl
{
    public static readonly Coast: IFlightCommand = Object.freeze({
        Acceleration: Object.freeze({ x: 0, y: 0 }), Phase: eThrustPhase.Coast,
    });

    private constructor() {}

    /** A committed round without a new fix spends the tank without any steering correction. */
    private static Unguided(bearing: number | undefined, motor: Motor): IFlightCommand
    {
        if (bearing === undefined) return FlightControl.Coast;
        return { Acceleration: scale(fromAngle(bearing), motor.accel_kms2), Phase: eThrustPhase.Sprint };
    }

    public static Command(round: Flight, aim: Aim | null, dt: number,
        motor: Motor, terminalBearing: number | undefined, guidance: TorpedoGuidance): IFlightCommand
    {
        if (round.deltaVLeft <= 0) return FlightControl.Coast;
        if (!aim) return FlightControl.Unguided(terminalBearing, motor);
        const own = sub(round.vel, round.launchVelocity);
        let los: Vec2;
        let closing: number;
        let rate: number;
        let target: Vec2 | null = null;
        let normalAcceleration = 0;
        if (aim.bearing)
        {
            los = fromAngle(aim.bearing.Angle_rad);
            closing = TargetEstimate.Closing(aim.bearing, own, los);
            rate = aim.bearing.Rate_rad_s ?? 0;
        }
        else
        {
            const relative = sub(aim.pos, round.pos);
            const distance = length(relative);
            if (distance === 0) return FlightControl.Unguided(terminalBearing, motor);
            los = scale(relative, 1 / distance);
            const across = { x: -los.y, y: los.x };
            const velocity = sub(aim.vel, round.vel);
            closing = -dot(los, velocity);
            rate = dot(velocity, across) / distance;
            target = { x: dot(own, los) - closing, y: dot(own, across) + dot(velocity, across) };
            normalAcceleration = aim.acceleration ? dot(aim.acceleration, across) : 0;
        }
        const across = { x: -los.y, y: los.x };
        const ownLos = { x: dot(own, los), y: dot(own, across) };
        const turn = guidance.Request({
            Own: ownLos, Target: target, Closure: closing, BearingRate: rate,
            Cruise: motor.cruise_kms, DeltaVLeft: round.deltaVLeft, TargetAcceleration: normalAcceleration,
        });
        if (!turn) return FlightControl.Unguided(terminalBearing, motor);
        const command = FlightControl.Allocate(round, dt, motor, ownLos, turn, terminalBearing !== undefined, closing);
        const { x, y } = command.Acceleration;
        return { Acceleration: add(scale(across, y), scale(los, x)), Phase: command.Phase };
    }

    /** Both input and output use the line of sight as the local X axis. */
    private static Allocate(round: Flight, dt: number, motor: Motor, own: Vec2,
        turn: Vec2, terminal: boolean, closing: number): IFlightCommand
    {
        // PPN can use both axes. Preserve the direction of a saturated turn.
        const magnitude = length(turn);
        const budget = Math.min(motor.accel_kms2, round.deltaVLeft / dt);
        if (magnitude >= budget)
        {
            const acceleration = magnitude > budget ? scale(turn, budget / magnitude) : turn;
            return { Acceleration: acceleration, Phase: terminal ? eThrustPhase.Sprint : eThrustPhase.Coast };
        }

        // A fast inbound target can supply all closure while the round still coasts beside the launcher.
        const departureDeficit = round.armed ? 0 : motor.cruise_kms - length(add(own, scale(turn, dt)));
        const closureDeficit = motor.cruise_kms - (closing + turn.x * dt);
        // Adding impulse to a large shared drift can lose more precision than debiting the tank.
        const precision = Number.EPSILON * Math.max(motor.deltaV_kms, Math.abs(round.vel.x), Math.abs(round.vel.y));
        const phase = ThrustProfile.Phase(terminal, departureDeficit > precision, closureDeficit > precision);
        if (phase === eThrustPhase.Coast) return { Acceleration: turn, Phase: phase };

        // Exact Euclidean thrust-disk projection with steering priority: keep turn.y, solve ||(along, turn.y)|| <= budget.
        const ceiling = Math.sqrt(Math.max(0, budget * budget - turn.y * turn.y));
        let along = ceiling;
        if (phase === eThrustPhase.Boost)
            along = Math.min(ceiling, turn.x + Math.max(departureDeficit, closureDeficit) / dt);
        return { Acceleration: { x: along, y: turn.y }, Phase: phase };
    }
}
