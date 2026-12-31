import { eGuidanceLaw, eGuidanceMode } from '../enums';
import type { TorpedoBlueprint } from './TorpedoBlueprint';

/** Capabilities of a fitted model. Launch and flight decide which channels are available now. */
export class GuidanceFit
{
    private constructor() {}

    /** Only fitted receivers participate, in the order specified by the model. */
    public static Modes(spec: TorpedoBlueprint): eGuidanceMode[]
    {
        return Object.keys(spec.seeker) as eGuidanceMode[];
    }

    public static CommandOnly(spec: Pick<TorpedoBlueprint, 'link' | 'midcourse'>): boolean
    {
        return spec.link?.mode === eGuidanceMode.Command && !spec.midcourse;
    }

    /** An autonomous passive head can start searching on the launch direction alone. */
    public static PassiveSearch(spec: TorpedoBlueprint): boolean
    {
        return !spec.link && !!(spec.seeker.antiRadiation || spec.seeker.infrared);
    }

    /** A directional cue alone cannot supply this computer's target motion input. */
    public static ComputerNeedsPosition(spec: Pick<TorpedoBlueprint, 'law'>): boolean
    {
        return spec.law === eGuidanceLaw.LeadPursuit;
    }

    /** A semi-active-only fit has no independent channel if its captain moves the beam. */
    public static DependsOnIllumination(spec: TorpedoBlueprint): boolean
    {
        return !!spec.seeker.semiActive && GuidanceFit.Modes(spec).length === 1;
    }

    public static RequiresIllumination(spec: TorpedoBlueprint): boolean
    {
        if (spec.link) return spec.link.mode === eGuidanceMode.SemiActive;
        return GuidanceFit.Modes(spec).every(mode => mode === eGuidanceMode.SemiActive);
    }
}
