import type { eTubeSize } from '../../ship/enums';
import type { Vec2 } from '../../vec';
import type { eFixSource, eGuidanceMode, eGuidanceState, eRoundFormat, eThrustPhase, eTorpedoComponent } from '../enums';
import type { DatedAim } from '../guidance/AimPoint';
import type { TorpedoType } from '../catalog/TorpedoBlueprint';

/** A detached description of one flight for restoration, forecasts and control calculations. */
export interface RoundState
{
    readonly format?: eRoundFormat;
    id: number;
    ownerId: number;
    /** Stable serial from the owner's successful launches, starting at one. */
    launchNumber: number;
    /** The owner's assigned contact number, stable even after that track is lost. */
    trackNumber: number;
    /** Observer-local contact lifetime, absent for standalone flights without ship support. */
    trackReference?: number;
    type: TorpedoType;
    /** Captured at launch. The model survives the departure of its owner. */
    readonly size: eTubeSize;
    /** Optional on launch. Surviving hardware retains damage across forecast and replay. */
    readonly frameIntegrity?: number;
    readonly FailedComponents?: readonly eTorpedoComponent[];
    /** Current command or local receiver mode. Physical and virtual acquisitions are separate below. */
    mode: eGuidanceMode | null;
    /** Live vessels still approached after arming at the last step's end, for a boundary near miss. */
    closest: readonly { readonly vesselId: number; readonly distance: number }[] | null;
    pos: Vec2;
    vel: Vec2;
    /** Inertial frame at tube release. Later manoeuvres of the launcher cannot change it. */
    readonly launchVelocity: Vec2;
    deltaVLeft: number;
    /** Receiver association with a physical return. */
    homing: number | null;
    /** Receiver-local DRFM echo key, never a physical signature/fuse/RWR target. */
    virtualHoming?: number | null;
    /** Physical repeater behind that echo: RF illumination only, never a guidance/fuse target. */
    virtualSourceId?: number | null;
    /** Receiver is listening. A command-only round has no seeker. */
    seekerOn: boolean;
    /** A previous local return distinguishes memory from an unconfirmed search. */
    seekerAcquired?: boolean;
    /** Measured release direction. Later observations cannot rotate the mounting sector. */
    readonly seekerAxis_rad?: number;
    burning: boolean;
    /** Last interval's forward task, preserved for the bridge only. */
    thrustPhase?: eThrustPhase;
    /** The presence of a last steering bearing latches the terminal burn, even across signal loss. */
    terminalBearing_rad?: number;
    /** Delivered fraction of full thrust over the last interval. Legacy states only carry burning. */
    throttle?: number;
    /** Last observation and the time it reached the round. */
    aim: DatedAim;
    launched: number;
    /** Whether the torpedo ever held a target, by its seeker or its ship's datalink track. */
    held?: boolean;
    /** Restorable evidence state. Older fixtures only record whether a contact was ever held. */
    guidanceState?: eGuidanceState;
    /** The command round passed its projected point. */
    passed?: boolean;
    /** The fuse has latched after clearing the launcher by its arming distance. */
    armed?: boolean;
    /** When its Δv ran out, s (unset while it has Δv left). */
    dryAt?: number;
    completedAt?: number;
    lastUpdate?: number;
    lastSource?: eFixSource;
    /** Latest observation and last measured position. Neither is the projection epoch aim.time. */
    sourceTime?: number;
    rangedAt?: number | null;
    /** The source still holds a range track, even between scheduled looks. */
    rangeHeld?: boolean;
}
