import { createRng } from '../../../src/sim/rng';
import { ContactPicture } from '../../../src/sim/sensors/contact/ContactPicture';

/** A contact picture fed by hand. Its widest cell is that of an eight-antenna direction finder. */
export function createPicture(seed: number, capacity = 32): ContactPicture
{
    return new ContactPicture(createRng(seed), capacity);
}
