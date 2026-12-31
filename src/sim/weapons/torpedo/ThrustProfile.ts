import { eThrustPhase } from '../enums';
import type { TorpedoBlueprint } from '../catalog/TorpedoBlueprint';

type Motor = TorpedoBlueprint['motor'];

export class ThrustProfile
{
    private constructor() {}

    /** Straight-line travel at mean closure over one full-tank burn, to the edge of the fuse core. */
    public static Close(motor: Motor, left: number, range: number, closing: number, proximity: number): boolean
    {
        const acceleration = motor.accel_kms2;
        return acceleration > 0 && left > 0 && closing > 0
            && range <= proximity + (closing + left / 2) * (left / acceleration);
    }

    public static Phase(terminal: boolean, needsDeparture: boolean, needsClosure: boolean): eThrustPhase
    {
        if (terminal) return eThrustPhase.Sprint;
        return needsDeparture || needsClosure ? eThrustPhase.Boost : eThrustPhase.Coast;
    }
}
