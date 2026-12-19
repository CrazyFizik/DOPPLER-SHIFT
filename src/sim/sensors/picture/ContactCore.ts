import { eExistenceModel } from '../enums';
import type { ICmsPicture } from './ICmsPicture';
import { SightingPicture } from './SightingPicture';

/** Active receivers count visits. Passive channels retain sequential evidence. */
export const CONTACT_CORE: { Existence: eExistenceModel } = {
    Existence: eExistenceModel.RadarVisits,
};

/** Builds one observer's contact picture under the selected existence option. */
export class ContactCore
{
    public static Create(random: () => number, capacity?: number, existenceRandom?: () => number): ICmsPicture
    {
        return new SightingPicture(random, CONTACT_CORE.Existence, capacity, existenceRandom);
    }
}
