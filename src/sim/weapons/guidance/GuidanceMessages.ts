import type { VesselMotion } from '../../IVessel';
import type { eTubeSize } from '../../ship/enums';
import type { DatedAim } from './AimPoint';
import type { TorpedoType } from '../catalog/TorpedoBlueprint';

/** Values captured at release. The encounter assigns the global ID at adoption. */
export interface LaunchRecord extends VesselMotion
{
    readonly ownerId: number;
    readonly trackNumber: number;
    readonly trackReference?: number;
    readonly launchNumber: number;
    readonly type: TorpedoType;
    readonly size: eTubeSize;
    readonly launched: number;
    /** Date the observation independently of release. Only a command point has a range epoch. */
    readonly sourceTime?: number;
    readonly rangedAt?: number | null;
    readonly aim: DatedAim;
}

/** Identify the round and the original assignment without publishing a homing identity. */
export interface RoundRequest
{
    readonly ownerId: number;
    readonly id: number;
    readonly trackNumber: number;
    readonly trackReference?: number;
    readonly type: TorpedoType;
    readonly size: eTubeSize;
}

/** Address and observation epoch are independent of the evidence being relayed. */
interface Envelope
{
    readonly ownerId: number;
    readonly roundId: number;
    readonly trackNumber: number;
    readonly trackReference?: number;
    readonly observedAt: number;
    readonly time: number;
}

/** The beam direction is measured at the ship. It cannot supply local rate or closure. */
export interface DirectionUpdate extends Envelope
{
    readonly angle: number;
    readonly rangedAt?: never;
    readonly rangeHeld?: never;
    readonly pos?: never;
    readonly vel?: never;
}

export interface PointUpdate extends Envelope, VesselMotion
{
    readonly angle?: never;
    readonly rangedAt: number | null;
    readonly rangeHeld: boolean;
}

export type GuidanceUpdate = PointUpdate | DirectionUpdate;
