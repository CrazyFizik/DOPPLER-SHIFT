import { eGuidanceMode, eTorpedoComponent } from '../enums';
import { GuidanceFit } from '../catalog/GuidanceFit';
import type { TorpedoBlueprint } from '../catalog/TorpedoBlueprint';
import { TorpedoCatalogue } from '../catalog/TorpedoCatalogue';
import type { RoundState } from './RoundState';

/** The receiver association, the object under illumination and the need for ship support are separate questions. */
export class SeekerContact
{
    private constructor() {}

    /** An echo can guide a round without naming a physical target. */
    public static HasTarget(round: Readonly<Pick<RoundState, 'homing' | 'virtualHoming'>>): boolean
    {
        return round.homing !== null || round.virtualHoming != null;
    }

    /** A deceptive echo still illuminates the real repeater. */
    public static IlluminatedSource(round: Readonly<RoundState>): number | null
    {
        if (round.mode !== eGuidanceMode.Active) return null;
        return round.homing ?? (round.virtualHoming != null ? round.virtualSourceId ?? null : null);
    }

    /** Opening a receiver leaves the configured channel priority intact. */
    public static RequiresIllumination(round: Readonly<RoundState>, spec: TorpedoBlueprint = TorpedoCatalogue.ForRound(round)): boolean
    {
        const failed = round.FailedComponents;
        if (!round.seekerOn || failed?.includes(eTorpedoComponent.Seeker) || failed?.includes(eTorpedoComponent.Computer))
            return false;
        const modes = GuidanceFit.Modes(spec);
        const semi = modes.indexOf(eGuidanceMode.SemiActive);
        if (round.mode === null || (!SeekerContact.HasTarget(round) && round.mode !== eGuidanceMode.Command))
            return semi >= 0;
        return semi >= 0 && semi <= modes.indexOf(round.mode);
    }
}
