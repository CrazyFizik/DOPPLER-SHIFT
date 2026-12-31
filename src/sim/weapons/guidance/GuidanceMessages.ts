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

/** Only a CMD receiver accepts a dated point. Illumination belongs to the physical scene. */
export interface GuidanceUpdate extends VesselMotion
{
    readonly ownerId: number;
    readonly roundId: number;
    readonly trackNumber: number;
    readonly trackReference?: number;
    readonly observedAt: number;
    readonly time: number;
    readonly rangedAt: number | null;
    readonly rangeHeld: boolean;
}
