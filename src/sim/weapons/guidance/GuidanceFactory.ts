import { eGuidanceLaw } from '../enums';
import type { TorpedoBlueprint } from '../catalog/TorpedoBlueprint';
import { AugmentedProportionalNavigation } from './AugmentedProportionalNavigation';
import { LeadPursuit } from './LeadPursuit';
import { PureProportionalNavigation } from './PureProportionalNavigation';
import { PurePursuit } from './PurePursuit';
import type { TorpedoGuidance } from './TorpedoGuidance';
import { TrueProportionalNavigation } from './TrueProportionalNavigation';

/** Resolve a catalogue key at assembly or restore. Changing receivers never replaces the law. */
export class GuidanceFactory
{
    private constructor() {}

    public static Create(fit: Pick<TorpedoBlueprint, 'law' | 'navigationConstant'>): TorpedoGuidance
    {
        switch (fit.law)
        {
            case eGuidanceLaw.Pursuit: return new PurePursuit();
            case eGuidanceLaw.LeadPursuit: return new LeadPursuit();
            case eGuidanceLaw.PureProportional: return new PureProportionalNavigation(fit.navigationConstant);
            case eGuidanceLaw.TrueProportional: return new TrueProportionalNavigation(fit.navigationConstant);
            case eGuidanceLaw.Augmented: return new AugmentedProportionalNavigation(fit.navigationConstant);
        }
    }
}
