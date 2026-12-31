import type { RoundState } from '../torpedo/RoundState';
import { SeekerContact } from '../torpedo/SeekerContact';
import type { Torpedo } from '../torpedo/Torpedo';
import type { eFixSource, eGuidanceLaw, eGuidanceState, eNavigationPhase, eThrustPhase } from '../enums';
import type { Vec2 } from '../../vec';

/** A launcher's estimate of its own weapon, without target or repeater identity. */
export type RoundTelemetry = Readonly<Pick<RoundState,
    'ownerId' | 'launchNumber' | 'trackNumber' | 'trackReference' | 'type' | 'size' | 'mode' | 'seekerOn' | 'burning' | 'deltaVLeft' | 'launched'> &
{
    pos: Readonly<Vec2>;
    vel: Readonly<Vec2>;
    law: eGuidanceLaw;
    navigationPhase: eNavigationPhase;
    thrustPhase: eThrustPhase;
    guidanceState: eGuidanceState;
    seekerState: eGuidanceState | null;
    armed: boolean;
    tracking: boolean;
    needsIllumination: boolean;
    hasSeeker: boolean;
    linked: boolean;
    lastShipUpdate: number | null;
    lastSource: eFixSource;
    sourceTime: number;
    rangedAt: number | null;
    rangeHeld: boolean;
}>;

export class RoundReadout
{
    private constructor() {}

    public static Capture(round: Torpedo): RoundTelemetry
    {
        return Object.freeze({
            ownerId: round.ownerId, launchNumber: round.launchNumber, trackNumber: round.trackNumber,
            trackReference: round.trackReference,
            type: round.type, size: round.size, mode: round.mode, law: round.Guidance.Law, launched: round.launched,
            pos: Object.freeze({ ...round.pos }), vel: Object.freeze({ ...round.vel }),
            navigationPhase: round.NavigationPhase, thrustPhase: round.ThrustPhase,
            guidanceState: round.GuidanceState, seekerState: round.SeekerState,
            deltaVLeft: round.deltaVLeft, burning: round.burning, armed: round.armed,
            seekerOn: round.seekerOn, tracking: SeekerContact.HasTarget(round), needsIllumination: SeekerContact.RequiresIllumination(round),
            hasSeeker: round.HasSeeker, linked: round.Linked, lastShipUpdate: round.LastShipUpdate,
            lastSource: round.LastSource, sourceTime: round.SourceTime, rangedAt: round.RangedAt, rangeHeld: round.RangeHeld,
        });
    }
}
