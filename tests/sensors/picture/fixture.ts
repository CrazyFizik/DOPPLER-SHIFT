import { createRng, mix } from '../../../src/sim/rng';
import { eExistenceModel } from '../../../src/sim/sensors/enums';
import { SightingPicture } from '../../../src/sim/sensors/picture/SightingPicture';

/** The estimate keeps its original seed while the confirmation threshold uses a separate stream. */
export function sightingPicture(seed: number, model = eExistenceModel.Sequential, capacity?: number): SightingPicture
{
    return new SightingPicture(createRng(seed), model, capacity, createRng(mix(seed, 1)));
}
